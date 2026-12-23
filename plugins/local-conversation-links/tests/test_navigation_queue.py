import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'link'))
from common import atomic, data, queue, read
from navigate import navigation_result
from navigation_queue import claim_next, finish, prune_receipts, recover_claims, RECEIPT_RETENTION_SECONDS


class NavigationQueue(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix='.test-inbox-', dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, {'AGY_LINK_DATA': temp.name})
        env.start()
        self.addCleanup(env.stop)

    def result(self, rid):
        return read(data() / 'results' / (rid + '.json'), None)

    def test_protocol_and_legacy_request_ids_are_kept_verbatim(self):
        cid = str(uuid.uuid4())
        rid = queue('agy-local://conversation/' + cid)
        claimed, target = claim_next()
        self.assertEqual(target, cid)
        finish(claimed, target, navigation_result('confirmed', 'navigation-confirmed'))
        self.assertEqual(self.result(rid)['request'], rid)
        self.assertTrue(self.result(rid)['ok'])
        dashed = str(uuid.uuid4())
        atomic(data() / 'inbox' / (dashed + '.json'), {'id': dashed, 'kind': 'new', 'at': time.time()})
        claim, target = claim_next()
        self.assertIsNone(target)
        finish(claim, target, navigation_result('confirmed', 'navigation-confirmed'))
        self.assertEqual(self.result(dashed)['request'], dashed)

    def test_interrupted_claim_becomes_unknown_without_replay(self):
        rid = queue('agy-local://new')
        claim, _ = claim_next()
        self.assertTrue(claim.is_file())
        recover_claims()
        self.assertEqual(self.result(rid)['status'], 'unknown')
        self.assertEqual(self.result(rid)['code'], 'broker-interrupted')
        self.assertFalse(claim.exists())
        self.assertIsNone(claim_next())

    def test_receipt_retention_preserves_active_requests(self):
        old = time.time() - RECEIPT_RETENTION_SECONDS - 1
        completed = queue('agy-local://new')
        claim, _ = claim_next()
        finish(claim, None, navigation_result('confirmed', 'navigation-confirmed'))
        path = data() / 'results' / (completed + '.json')
        os.utime(path, (old, old))
        active = queue('agy-local://new')
        claim, _ = claim_next()
        active_receipt = data() / 'results' / claim.name
        atomic(active_receipt, {'request': active, 'status': 'confirmed'})
        os.utime(active_receipt, (old, old))
        prune_receipts()
        self.assertFalse(path.exists())
        self.assertTrue(active_receipt.exists())
        self.assertTrue(claim.exists())

    def test_expired_and_invalid_requests_get_receipts_without_dispatch(self):
        rid = queue('agy-local://new')
        self.assertIsNone(claim_next(now=time.time() + 121))
        self.assertEqual(self.result(rid)['code'], 'request-expired')
        mismatched = str(uuid.uuid4())
        atomic(data() / 'inbox' / (mismatched + '.json'), {'id': 'invalid', 'kind': 'new', 'at': time.time()})
        self.assertIsNone(claim_next())
        self.assertEqual(self.result(mismatched)['code'], 'invalid-request')

    def temp_files(self):
        return [file.name for file in data().rglob('*.tmp')]

    def test_failed_receipt_write_leaves_no_temp_files(self):
        rid = queue('agy-local://new')
        claim, cid = claim_next()
        with patch('os.replace', side_effect=PermissionError(13, 'in use')):
            for _ in range(5):
                with self.assertRaises(PermissionError):
                    finish(claim, cid, navigation_result('confirmed', 'navigation-confirmed'))
        self.assertEqual(self.temp_files(), [])
        self.assertTrue(claim.exists())
        self.assertIsNone(self.result(rid))
        finish(claim, cid, navigation_result('confirmed', 'navigation-confirmed'))
        self.assertTrue(self.result(rid)['ok'])
        self.assertFalse(claim.exists())

    def test_torn_write_keeps_the_previous_file_and_leaves_no_temp_file(self):
        target = data() / 'runtime.json'
        atomic(target, {'pid': 1})

        def torn(path, text, **_):
            path.write_bytes(text.encode('utf-8')[:3])
            raise OSError(28, 'No space left on device')

        with patch.object(Path, 'write_text', torn):
            with self.assertRaises(OSError):
                atomic(target, {'pid': 2})
        self.assertEqual(self.temp_files(), [])
        self.assertEqual(read(target, None), {'pid': 1})

    def test_unsaved_rejection_is_handed_back_and_recorded_later(self):
        expired = queue('agy-local://new')
        late = time.time() + 121
        with patch('os.replace', side_effect=PermissionError(13, 'in use')):
            self.assertIsNone(claim_next(now=late))
            self.assertIsNone(claim_next(now=late))
        self.assertEqual(list((data() / 'in-flight').glob('*.json')), [])
        self.assertEqual(self.temp_files(), [])
        self.assertIsNone(self.result(expired))
        self.assertIsNone(claim_next(now=late))
        self.assertEqual(self.result(expired)['code'], 'request-expired')
        self.assertEqual(list((data() / 'inbox').glob('*.json')), [])
        mismatched = str(uuid.uuid4())
        atomic(data() / 'inbox' / (mismatched + '.json'), {'id': 'invalid', 'kind': 'new', 'at': time.time()})
        with patch('os.replace', side_effect=PermissionError(13, 'in use')):
            self.assertIsNone(claim_next())
        self.assertEqual(list((data() / 'in-flight').glob('*.json')), [])
        self.assertIsNone(claim_next())
        self.assertEqual(self.result(mismatched)['code'], 'invalid-request')

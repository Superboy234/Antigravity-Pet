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

    def queue_in_order(self, *uris):
        # Requests are taken in file time order. Space the times out so that
        # the order does not depend on the resolution of the file system clock.
        oldest = time.time() - len(uris)
        rids = []
        for position, uri in enumerate(uris):
            rid = queue(uri)
            os.utime(data() / 'inbox' / (rid + '.json'), (oldest + position, oldest + position))
            rids.append(rid)
        return rids

    def pending(self, folder):
        return sorted(file.stem for file in (data() / folder).glob('*.json'))

    def dispatch_all(self):
        # Poll like the broker does: a poll without an entry is not the end.
        dispatched = []
        for _ in range(500):
            entry = claim_next()
            if entry:
                claim, target = entry
                dispatched.append((claim.stem, target))
                finish(claim, target, navigation_result('confirmed', 'navigation-confirmed'))
            elif not self.pending('inbox'):
                return dispatched
        self.fail('the queue did not drain')

    def test_identical_pending_links_are_coalesced_into_the_newest(self):
        cid = str(uuid.uuid4())
        rids = self.queue_in_order(*['agy-local://conversation/' + cid] * 50)
        self.assertEqual(len(self.pending('inbox')), 50)
        self.assertEqual(self.dispatch_all(), [(rids[-1], cid)])
        for rid in rids[:-1]:
            receipt = self.result(rid)
            self.assertEqual((receipt['status'], receipt['code'], receipt['cid']), ('failed', 'superseded', cid))
        self.assertTrue(self.result(rids[-1])['ok'])
        self.assertEqual(self.pending('inbox') + self.pending('in-flight'), [])

    def test_one_poll_answers_a_bounded_number_of_superseded_requests(self):
        cid = str(uuid.uuid4())
        rids = self.queue_in_order(*['agy-local://conversation/' + cid] * 6)
        with patch('navigation_queue.COALESCE_BATCH', 3):
            self.assertIsNone(claim_next())
            self.assertEqual(self.pending('inbox'), sorted(rids[3:]))
            claim, target = claim_next()
        self.assertEqual((claim.stem, target), (rids[5], cid))
        self.assertEqual([self.result(rid)['code'] for rid in rids[:5]], ['superseded'] * 5)
        self.assertEqual(self.pending('in-flight'), [rids[5]])

    def test_duplicates_beyond_the_lookahead_are_dispatched_separately(self):
        link = 'agy-local://conversation/'
        first, second, third = (str(uuid.uuid4()) for _ in range(3))
        rids = self.queue_in_order(link + first, link + second, link + third, link + first)
        with patch('navigation_queue.COALESCE_LOOKAHEAD', 2):
            self.assertEqual(self.dispatch_all(), list(zip(rids, (first, second, third, first))))
        rids = self.queue_in_order(link + first, link + second, link + first)
        with patch('navigation_queue.COALESCE_LOOKAHEAD', 2):
            self.assertEqual(self.dispatch_all(), [(rids[1], second), (rids[2], first)])
        self.assertEqual(self.result(rids[0])['code'], 'superseded')

    def test_coalescing_keeps_the_queue_order_of_the_newest_requests(self):
        first, second = str(uuid.uuid4()), str(uuid.uuid4())
        link = 'agy-local://conversation/'
        rids = self.queue_in_order(link + first, 'agy-local://new', link + second, link + first, 'agy-local://new')
        self.assertEqual(self.dispatch_all(), [(rids[2], second), (rids[3], first), (rids[4], None)])
        self.assertEqual((self.result(rids[0])['code'], self.result(rids[0])['cid']), ('superseded', first))
        self.assertEqual((self.result(rids[1])['code'], self.result(rids[1])['cid']), ('superseded', None))

    def test_only_a_request_that_will_be_dispatched_supersedes_an_older_one(self):
        cid = str(uuid.uuid4())
        link = 'agy-local://conversation/' + cid
        kept, expired, unstamped, answered = self.queue_in_order(link, link, link, link)
        inbox = data() / 'inbox'
        for rid, request in ((expired, {'at': time.time() - 500}), (unstamped, {})):
            file = inbox / (rid + '.json')
            times = (file.stat().st_atime, file.stat().st_mtime)
            atomic(file, {'id': rid, 'cid': cid, 'kind': 'conversation', **request})
            os.utime(file, times)
        atomic(data() / 'results' / (answered + '.json'), {'request': answered, 'status': 'confirmed'})
        claim, target = claim_next()
        self.assertEqual((claim.stem, target), (kept, cid))
        finish(claim, target, navigation_result('confirmed', 'navigation-confirmed'))
        self.assertIsNone(claim_next())
        self.assertEqual(self.result(expired)['code'], 'request-expired')
        self.assertIsNone(claim_next())
        self.assertEqual(self.result(unstamped)['code'], 'invalid-request')
        self.assertIsNone(claim_next())
        self.assertEqual(self.result(answered)['status'], 'confirmed')
        self.assertEqual(self.pending('inbox') + self.pending('in-flight'), [])

    def test_unsaved_superseded_receipt_holds_the_queue_in_order(self):
        cid = str(uuid.uuid4())
        older, newer = self.queue_in_order(*['agy-local://conversation/' + cid] * 2)
        with patch('os.replace', side_effect=PermissionError(13, 'in use')):
            self.assertIsNone(claim_next())
        self.assertEqual(self.pending('inbox'), sorted((older, newer)))
        self.assertEqual(self.pending('in-flight'), [])
        self.assertEqual(self.dispatch_all(), [(newer, cid)])
        self.assertEqual(self.result(older)['code'], 'superseded')

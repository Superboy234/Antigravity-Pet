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
from navigation_queue import ReceiptPending, claim_next, finish, prune_receipts, recover_claims, RECEIPT_RETENTION_SECONDS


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

    def test_partial_receipt_write_recovers_on_retry_or_restart(self):
        last = data() / 'last-result.json'
        for restart in (False, True):
            with self.subTest(restart=restart):
                rid = queue('agy-local://new')
                claim, cid = claim_next()
                result = navigation_result('confirmed', 'navigation-confirmed')

                def interrupt(path, value):
                    if path == last:
                        raise OSError('interrupted before updating last result')
                    atomic(path, value)

                with patch('navigation_queue.atomic', side_effect=interrupt), self.assertRaises(OSError):
                    finish(claim, cid, result)
                saved = self.result(rid)
                self.assertEqual(saved['status'], 'confirmed')
                if restart:
                    recover_claims()
                else:
                    with patch('navigation_queue.time.time', return_value=saved['at'] + 5):
                        finish(claim, cid, result)
                self.assertEqual(read(last, None), saved)
                self.assertEqual(self.result(rid), saved)
                self.assertFalse(claim.exists())
                self.assertIsNone(claim_next())

    def test_failed_atomic_replace_cleans_its_temp_file(self):
        report = data() / 'last-result.json'
        atomic(report, {'ok': True})
        with patch('common.os.replace', side_effect=PermissionError()), self.assertRaises(PermissionError):
            atomic(report, {'ok': False})
        self.assertEqual(read(report, None), {'ok': True})
        self.assertEqual(list(report.parent.glob('*.tmp')), [])

    def test_recovering_old_claim_keeps_latest_summary(self):
        rid = queue('agy-local://new')
        claim, cid = claim_next()
        record = read(claim, None)
        finish(claim, cid, navigation_result('confirmed', 'navigation-confirmed'))
        saved = self.result(rid)
        for timestamp in (saved['at'], saved['at'] + 5):
            with self.subTest(timestamp=timestamp):
                atomic(claim, record)
                latest = {**saved, 'request': uuid.uuid4().hex, 'at': timestamp}
                atomic(data() / 'last-result.json', latest)
                recover_claims()
                self.assertEqual(read(data() / 'last-result.json', None), latest)
                self.assertEqual(self.result(rid), saved)
                self.assertFalse(claim.exists())

    def test_summary_read_failure_can_be_retried(self):
        rid = queue('agy-local://new')
        claim, cid = claim_next()
        record = read(claim, None)
        finish(claim, cid, navigation_result('confirmed', 'navigation-confirmed'))
        saved = self.result(rid)
        atomic(claim, record)
        last = data() / 'last-result.json'
        read_text = Path.read_text

        def busy(path, *args, **kwargs):
            if path == last:
                raise PermissionError('summary is busy')
            return read_text(path, *args, **kwargs)

        with patch.object(Path, 'read_text', busy), self.assertRaises(PermissionError):
            recover_claims()
        self.assertTrue(claim.exists())
        recover_claims()
        self.assertFalse(claim.exists())
        self.assertEqual(read(last, None), saved)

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

    def test_recovery_continues_past_a_locked_claim(self):
        claims = [queue('agy-local://new'), queue('agy-local://new')]
        for _ in claims:
            claim_next()
        attempted = []

        def busy(claim, cid, result):
            attempted.append(claim.stem)
            if len(attempted) == 1:
                raise PermissionError('claim is busy')
            finish(claim, cid, result)

        with patch('navigation_queue.finish', side_effect=busy), self.assertRaises(PermissionError):
            recover_claims()
        self.assertCountEqual(attempted, claims)
        self.assertIsNone(self.result(attempted[0]))
        self.assertEqual(self.result(attempted[1])['code'], 'broker-interrupted')
        recover_claims()
        self.assertEqual(self.result(attempted[0])['code'], 'broker-interrupted')

    def test_recovery_reports_only_recent_interruptions(self):
        report = []
        rid = queue('agy-local://new')
        claim, _ = claim_next()
        recover_claims(report.append)
        self.assertEqual([r['code'] for r in report], ['broker-interrupted'])
        atomic(claim, {'id': rid, 'cid': None, 'kind': 'new', 'at': time.time()})
        recover_claims(report.append)
        old = uuid.uuid4().hex
        atomic(claim.with_name(old + '.json'), {'id': old, 'cid': None, 'kind': 'new', 'at': time.time() - 600})
        recover_claims(report.append)
        self.assertEqual(len(report), 1)
        self.assertEqual(self.result(old)['status'], 'unknown')

    def claim_read_errors(self, count):
        remaining = [PermissionError('claim is busy')] * count
        read_text = Path.read_text

        def busy(path, *args, **kwargs):
            if path.parent.name == 'in-flight' and remaining:
                raise remaining.pop()
            return read_text(path, *args, **kwargs)

        return patch.object(Path, 'read_text', busy)

    def test_transient_claim_read_error_keeps_the_request(self):
        cid = str(uuid.uuid4())
        rid = queue('agy-local://conversation/' + cid)
        with self.claim_read_errors(1):
            claim, target = claim_next()
        self.assertEqual((claim.stem, target), (rid, cid))

    def test_unreadable_claim_has_its_own_failure(self):
        rid = queue('agy-local://new')
        with self.claim_read_errors(5):
            self.assertIsNone(claim_next())
        self.assertEqual((self.result(rid)['status'], self.result(rid)['code']), ('failed', 'request-unreadable'))

    def test_rejected_receipt_can_be_retried(self):
        rid = queue('agy-local://new')
        report = []
        with patch('navigation_queue.atomic', side_effect=PermissionError()), self.assertRaises(ReceiptPending) as caught:
            claim_next(now=time.time() + 121, report=report.append)
        finish(*caught.exception.settlement)
        self.assertEqual(self.result(rid)['code'], 'request-expired')
        self.assertEqual(len(report), 1)
        self.assertEqual(list((data() / 'in-flight').iterdir()), [])

    def test_interruption_is_reported_once_when_recovery_is_retried(self):
        rid = queue('agy-local://new')
        claim_next()
        reports = []
        write = atomic

        def locked(path, value):
            if path.name == 'last-result.json':
                raise PermissionError()
            write(path, value)

        with patch('navigation_queue.atomic', side_effect=locked):
            with self.assertRaises(OSError):
                recover_claims(reports.append)
        recover_claims(reports.append)
        self.assertEqual([entry['code'] for entry in reports], ['broker-interrupted'])
        self.assertEqual(self.result(rid)['code'], 'broker-interrupted')

    def test_a_briefly_locked_claim_still_reports_its_interruption(self):
        cid = 'a1b2c3d4-1111-4222-8333-444455556666'
        rid = queue('agy-local://conversation/' + cid)
        claim_next()
        original = Path.read_text
        failed = []

        def locked_once(path, *args, **kwargs):
            if path.parent.name == 'in-flight' and not failed:
                failed.append(path)
                raise PermissionError()
            return original(path, *args, **kwargs)

        reports = []
        with patch.object(Path, 'read_text', locked_once):
            recover_claims(reports.append)
        self.assertEqual(len(failed), 1)
        self.assertEqual([entry['code'] for entry in reports], ['broker-interrupted'])
        self.assertEqual(self.result(rid)['cid'], cid)

    def test_a_failing_report_does_not_strand_a_rejected_request(self):
        rid = queue('agy-local://new')
        path = data() / 'inbox' / (rid + '.json')
        atomic(path, {**read(path, None), 'at': time.time() - 121})

        def report(_):
            raise RuntimeError('no screen')

        with self.assertRaises(RuntimeError):
            claim_next(report=report)
        self.assertEqual(self.result(rid)['code'], 'request-expired')
        self.assertEqual(list((data() / 'in-flight').iterdir()), [])

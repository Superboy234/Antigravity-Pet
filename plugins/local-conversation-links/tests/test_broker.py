import os
from concurrent.futures import Future
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

os.environ['QT_QPA_PLATFORM'] = 'offscreen'
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'link'))
try:
    from PySide6.QtCore import QLockFile, QTimer
    from PySide6.QtWidgets import QApplication
except ModuleNotFoundError as error:
    raise unittest.SkipTest('the broker window needs PySide6 from requirements.lock') from error
import broker
from common import atomic, data, queue, read
from lifecycle import Parent
from navigate import navigation_result
from navigation_queue import claim_next

app = QApplication.instance() or QApplication([])
app.setQuitOnLastWindowClosed(False)
CONFIRMED = navigation_result('confirmed', 'navigation-confirmed')


class BrokerLoop(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix='.test-broker-', dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, {'AGY_LINK_DATA': temp.name})
        env.start()
        self.addCleanup(env.stop)
        self.calls = []
        self.answer = CONFIRMED

        def call(target, started):
            self.calls.append(target)
            return self.answer

        fake = patch('broker.bridge_call', side_effect=call)
        fake.start()
        self.addCleanup(fake.stop)

    def broker(self):
        widget = broker.Broker()
        widget.notice.report = MagicMock()

        self.addCleanup(widget.deleteLater)
        self.addCleanup(self.stop, widget)
        return widget

    def stop(self, widget):
        widget.timer.stop()
        widget.watcher.blockSignals(True)
        if widget.watcher.directories():
            widget.watcher.removePaths(widget.watcher.directories())
        widget.pool.shutdown()

    def spin(self, done, seconds=5):
        end = time.monotonic() + seconds
        while not done():
            self.assertLess(time.monotonic(), end, 'timed out')
            app.processEvents()
            time.sleep(0.005)

    def result(self, rid):
        return read(data() / 'results' / (rid + '.json'), None)

    def idle(self, widget):
        self.spin(lambda: widget.timer.interval() == broker.IDLE_MS)

    def test_idle_broker_slows_down_but_a_new_request_wakes_it(self):
        widget = self.broker()
        self.idle(widget)
        # Only a directory notification can wake the broker within the time limit.
        widget.timer.start(60000)
        rid = queue('agy-local://new')
        self.spin(lambda: self.result(rid))
        self.idle(widget)
        self.assertEqual(len(self.calls), 1)
        self.assertFalse(widget.isVisible())

    def test_fallback_timer_claims_without_a_notification(self):
        widget = self.broker()
        self.idle(widget)
        widget.watcher.blockSignals(True)
        rid = queue('agy-local://new')
        self.spin(lambda: self.result(rid), 2.5)

    def test_failures_are_reported_once_and_never_sent_again(self):
        for status in ('failed', 'unknown'):
            with self.subTest(status=status):
                self.calls.clear()
                self.answer = navigation_result(status, 'some-code')
                widget = self.broker()
                rid = queue('agy-local://new')
                with patch('broker.finish', side_effect=PermissionError()):
                    self.spin(lambda: widget.settling)
                    widget.tick()
                    self.assertFalse(widget.isVisible())
                self.assertIsNone(self.result(rid))
                self.spin(lambda: self.result(rid) and not widget.settling)
                widget.notice.report.assert_called_once_with(self.answer['error'])
                self.assertEqual(self.result(rid)['status'], status)
                self.assertEqual(len(self.calls), 1)
                self.assertTrue(widget.isVisible())
                widget.hide()
                self.stop(widget)

    def test_expired_request_is_reported_and_its_receipt_retried(self):
        rid = queue('agy-local://new')
        path = data() / 'inbox' / (rid + '.json')
        atomic(path, {**read(path, None), 'at': time.time() - 121})
        widget = self.broker()
        with patch('navigation_queue.atomic', side_effect=PermissionError()):
            widget.tick()
        self.assertIsNone(self.result(rid))
        widget.tick()
        self.assertEqual(self.result(rid)['code'], 'request-expired')
        self.assertEqual(list((data() / 'in-flight').iterdir()), [])
        widget.notice.report.assert_called_once()
        self.assertEqual(self.calls, [])

    def test_failed_recovery_blocks_dispatch_but_not_quit(self):
        interrupted = queue('agy-local://new')
        claim_next()
        waiting = queue('agy-local://new')
        widget = self.broker()
        with patch('navigation_queue.finish', side_effect=PermissionError()):
            self.assertFalse(widget.recover())
            widget.tick()
            self.assertEqual(self.calls, [])
            widget.recovery_alert = 0
            widget.tick()
            widget.tick()
            widget.notice.report.assert_called_once()
            atomic(data() / 'control.json', {'action': 'quit'})
            with patch('broker.QApplication.exit') as leave:
                widget.tick()
            leave.assert_called_once_with(0)
        widget.quit_requested = False
        self.spin(lambda: self.result(waiting))
        self.assertEqual(self.result(interrupted)['code'], 'broker-interrupted')
        self.assertEqual(len(self.calls), 1)

    def test_quit_does_not_wait_for_a_locked_receipt(self):
        rid = queue('agy-local://new')
        path = data() / 'inbox' / (rid + '.json')
        atomic(path, {**read(path, None), 'at': time.time() - 121})
        widget = self.broker()
        widget.timer.stop()
        with patch('navigation_queue.atomic', side_effect=PermissionError()), patch('broker.QApplication.exit') as leave:
            widget.tick()
            widget.tick()
            leave.assert_not_called()
            atomic(data() / 'control.json', {'action': 'quit'})
            widget.tick()
            leave.assert_called_once_with(0)
            self.assertTrue(widget.shutdown())
        # The unsaved rejection was handed back, so the next broker records it.
        self.assertTrue((data() / 'inbox' / (rid + '.json')).exists())
        self.assertEqual(self.calls, [])

    def test_shutdown_leaves_a_stuck_navigation_for_recovery(self):
        rid = queue('agy-local://new')
        widget = self.broker()
        widget.timer.stop()
        widget.recovered = True
        future = Future()
        with patch.object(widget.pool, 'submit', return_value=future):
            widget.step()
        clock = iter(range(1000))
        with patch('broker.time') as fake:
            fake.monotonic.side_effect = lambda: next(clock)
            self.assertFalse(widget.shutdown())
        self.assertTrue((data() / 'in-flight' / (rid + '.json')).exists())
        self.assertIsNone(self.result(rid))

    def test_notice_without_a_screen_is_skipped(self):
        notice = broker.Notice()
        self.addCleanup(notice.deleteLater)
        with patch('broker.QApplication.primaryScreen', return_value=None):
            notice.report('訊息')
        self.assertFalse(notice.isVisible())

    def test_shutdown_stops_the_helper_and_records_unknown(self):
        rid = queue('agy-local://new')
        widget = self.broker()
        widget.timer.stop()
        widget.recovered = True
        future = Future()
        with patch.object(widget.pool, 'submit', return_value=future):
            widget.step()
        helper = MagicMock()
        helper.kill.side_effect = lambda: future.done() or future.set_result(navigation_result('unknown', 'bridge-result-unconfirmed'))
        widget.started(helper)
        self.assertTrue(widget.shutdown())
        helper.kill.assert_called()
        self.assertEqual(self.result(rid)['status'], 'unknown')

    def test_lock_handover(self):
        path = str(data() / 'broker.lock')
        first, second = QLockFile(path), QLockFile(path)
        self.assertTrue(first.tryLock(0))
        self.assertFalse(broker.acquire(second, lambda: False, 0.4))
        started = time.monotonic()
        self.assertFalse(broker.acquire(second, lambda: True))
        self.assertLess(time.monotonic() - started, 2)
        timer = threading.Timer(1, first.unlock)
        timer.start()
        self.assertTrue(broker.acquire(second, lambda: False))
        timer.join()
        second.unlock()

    def test_notice_does_not_take_focus(self):
        notice = broker.Notice()
        self.addCleanup(notice.deleteLater)
        notice.report('訊息')
        self.assertTrue(notice.isVisible())
        self.assertIn('訊息', notice.text())
        self.assertFalse(notice.isActiveWindow())
        notice.hide()

    @unittest.skipUnless(os.name == 'nt', 'Windows process handles')
    def test_exits_when_the_launcher_ends(self):
        child = subprocess.Popen([sys._base_executable, '-c', 'import sys;sys.stdin.read()'], stdin=subprocess.PIPE)
        self.addCleanup(child.wait)
        parent = Parent(app, child.pid)
        self.assertFalse(parent.gone())
        parent.watch()
        QTimer.singleShot(100, child.stdin.close)
        guard = QTimer()
        guard.setSingleShot(True)
        guard.timeout.connect(lambda: app.exit(9))
        guard.start(8000)
        self.assertEqual(app.exec(), 0)
        guard.stop()
        self.assertTrue(parent.gone())
        # A launcher that is already gone at startup ends the event loop as well.
        with patch('ctypes.get_last_error', return_value=87):
            absent = Parent(app, 0xFFFFFFFC)
        self.assertTrue(absent.gone())
        absent.watch()
        guard.start(8000)
        self.assertEqual(app.exec(), 0)
        guard.stop()


if __name__ == '__main__':
    unittest.main()

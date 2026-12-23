import importlib
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'link'))

SYNCHRONIZE = 0x100000
ERROR_ACCESS_DENIED = 5
ERROR_INVALID_PARAMETER = 87
WAIT_OBJECT_0 = 0
WAIT_TIMEOUT = 0x102


@unittest.skipUnless(os.name == 'nt', 'the parent watch is Windows only')
class WatchParent(unittest.TestCase):
    def setUp(self):
        # lifecycle imports QTimer when it is loaded. A stand-in keeps the
        # test away from any Qt application, event loop or real timer.
        qtcore = types.ModuleType('PySide6.QtCore')
        qtcore.QTimer = MagicMock(name='QTimer')
        pyside = types.ModuleType('PySide6')
        pyside.QtCore = qtcore
        modules = patch.dict(sys.modules, {'PySide6': pyside, 'PySide6.QtCore': qtcore})
        modules.start()
        self.addCleanup(modules.stop)
        sys.modules.pop('lifecycle', None)
        self.lifecycle = importlib.import_module('lifecycle')
        self.timer = qtcore.QTimer.return_value
        self.kernel = MagicMock(name='kernel32')
        self.app = MagicMock(name='app')

    def watch(self, handle, error=0):
        self.kernel.OpenProcess.return_value = handle
        with patch('ctypes.WinDLL', return_value=self.kernel), \
                patch('ctypes.get_last_error', return_value=error), \
                patch('os.getppid', return_value=4242):
            watching = self.lifecycle.watch_parent(self.app)
        self.kernel.OpenProcess.assert_called_once_with(SYNCHRONIZE, False, 4242)
        return watching

    def poll(self):
        (callback,), _ = self.timer.timeout.connect.call_args
        callback()

    def test_parent_already_gone_ends_the_broker_from_the_event_loop(self):
        watching = self.watch(None, ERROR_INVALID_PARAMETER)
        self.assertIs(watching, self.timer)
        self.timer.start.assert_called_once_with(500)
        # QApplication.exit() does nothing before exec() runs the event loop,
        # so the exit has to come from the timer and not from watch_parent.
        self.app.exit.assert_not_called()
        self.poll()
        self.app.exit.assert_called_once_with(0)
        self.kernel.WaitForSingleObject.assert_not_called()
        self.app.aboutToQuit.connect.assert_not_called()

    def test_parent_that_cannot_be_opened_for_another_reason_is_not_treated_as_gone(self):
        self.assertIsNone(self.watch(None, ERROR_ACCESS_DENIED))
        self.timer.start.assert_not_called()
        self.app.exit.assert_not_called()

    def test_live_parent_is_polled_until_it_exits(self):
        self.kernel.WaitForSingleObject.return_value = WAIT_TIMEOUT
        self.assertIs(self.watch(0x1234), self.timer)
        self.timer.start.assert_called_once_with(500)
        self.poll()
        self.app.exit.assert_not_called()
        self.kernel.WaitForSingleObject.return_value = WAIT_OBJECT_0
        self.poll()
        self.app.exit.assert_called_once_with(0)
        self.kernel.WaitForSingleObject.assert_called_with(0x1234, 0)
        (release,), _ = self.app.aboutToQuit.connect.call_args
        release()
        self.kernel.CloseHandle.assert_called_once_with(0x1234)


if __name__ == '__main__':
    unittest.main()

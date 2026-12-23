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
        # Stand-ins keep the test away from any Qt application or event loop.
        qtcore = types.ModuleType('PySide6.QtCore')
        qtcore.QObject = type('QObject', (), {'__init__': lambda self, parent=None: None})
        self.died = MagicMock(name='died')
        qtcore.Signal = lambda: self.died
        qtcore.Qt = MagicMock(name='Qt')
        pyside = types.ModuleType('PySide6')
        pyside.QtCore = qtcore
        modules = patch.dict(sys.modules, {'PySide6': pyside, 'PySide6.QtCore': qtcore})
        modules.start()
        self.addCleanup(modules.stop)
        sys.modules.pop('lifecycle', None)
        self.lifecycle = importlib.import_module('lifecycle')
        self.queued = qtcore.Qt.ConnectionType.QueuedConnection
        self.kernel = MagicMock(name='kernel32')
        self.app = MagicMock(name='app')

    def parent(self, handle, error=0):
        self.kernel.OpenProcess.return_value = handle
        with patch('ctypes.WinDLL', return_value=self.kernel), \
                patch('ctypes.get_last_error', return_value=error), \
                patch('os.getppid', return_value=4242):
            parent = self.lifecycle.Parent(self.app)
        self.kernel.OpenProcess.assert_called_once_with(SYNCHRONIZE, False, 4242)
        return parent

    def test_parent_already_gone_ends_the_broker_from_the_event_loop(self):
        parent = self.parent(None, ERROR_INVALID_PARAMETER)
        self.assertTrue(parent.gone())
        parent.watch()
        # QApplication.exit() does nothing before exec() runs the event loop,
        # so the exit has to come from a queued signal and not from watch().
        self.died.connect.assert_called_once_with(parent.stop, self.queued)
        self.died.emit.assert_called_once_with()
        self.app.exit.assert_not_called()
        parent.stop()
        self.app.exit.assert_called_once_with(0)
        self.kernel.WaitForSingleObject.assert_not_called()

    def test_parent_that_cannot_be_opened_for_another_reason_is_not_treated_as_gone(self):
        parent = self.parent(None, ERROR_ACCESS_DENIED)
        self.assertFalse(parent.gone())
        parent.watch()
        self.died.connect.assert_not_called()
        self.died.emit.assert_not_called()
        self.app.exit.assert_not_called()

    def test_live_parent_is_watched_until_it_exits(self):
        self.kernel.WaitForSingleObject.return_value = WAIT_TIMEOUT
        parent = self.parent(0x1234)
        self.assertFalse(parent.gone())
        with patch('threading.Thread') as thread:
            parent.watch()
        self.died.connect.assert_called_once_with(parent.stop, self.queued)
        thread.assert_called_once_with(target=parent.wait, daemon=True)
        thread.return_value.start.assert_called_once_with()
        self.died.emit.assert_not_called()
        self.kernel.WaitForSingleObject.return_value = WAIT_OBJECT_0
        self.assertTrue(parent.gone())
        self.kernel.WaitForSingleObject.assert_called_with(0x1234, 0)
        parent.wait()
        self.kernel.WaitForSingleObject.assert_called_with(0x1234, 0xFFFFFFFF)
        self.died.emit.assert_called_once_with()


if __name__ == '__main__':
    unittest.main()

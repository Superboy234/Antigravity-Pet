import importlib
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import types
import unittest
from unittest.mock import MagicMock, patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'link'))
from common import data, queue, read
from navigate import navigation_result


def qt_modules():
    """Stand-ins that keep the test away from Qt, its event loop and windows."""
    class Label:
        def __init__(self, *args):
            pass

        def __getattr__(self, name):
            value = MagicMock(name=name)
            setattr(self, name, value)
            return value

    widget = type('QWidget', (), {name: lambda self, *args: None for name in
                                 ('setWindowTitle', 'resize', 'setStyleSheet', 'hide')})
    core, gui, widgets = (types.ModuleType('PySide6.' + name) for name in ('QtCore', 'QtGui', 'QtWidgets'))
    core.QTimer = core.QLockFile = core.QFileSystemWatcher = MagicMock()
    core.Qt = MagicMock()
    gui.QFont = gui.QFontDatabase = MagicMock()
    widgets.QWidget = widget
    for name in ('QApplication', 'QVBoxLayout', 'QLineEdit', 'QPushButton'):
        setattr(widgets, name, MagicMock(name=name))
    widgets.QLabel = Label
    return {'PySide6': types.ModuleType('PySide6'), core.__name__: core, gui.__name__: gui, widgets.__name__: widgets}


class LinkResult(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix='.test-broker-', dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        # patch.dict also restores a broker module that uses the real Qt.
        for change in (patch.dict(os.environ, {'AGY_LINK_DATA': temp.name}), patch.dict(sys.modules, qt_modules())):
            change.start()
            self.addCleanup(change.stop)
        sys.modules.pop('broker', None)
        self.module = importlib.import_module('broker')

    def open_link(self, result):
        """The broker after it dispatched one queued link that ended with result."""
        broker = self.module.Broker()
        broker.show, broker.raise_, broker.notice.report = MagicMock(), MagicMock(), MagicMock()
        self.addCleanup(broker.pool.shutdown)
        queue('agy-local://conversation/' + str(uuid.uuid4()))
        with patch.object(self.module, 'bridge_call', return_value=result):
            broker.tick()
            broker.future.exception()
        broker.show.assert_not_called()
        return broker

    def test_link_that_was_not_opened_shows_its_message(self):
        for status, code in (('failed', 'navigation-target-unavailable'), ('unknown', 'navigation-result-unknown')):
            with self.subTest(status=status):
                result = navigation_result(status, code)
                broker = self.open_link(result)
                broker.tick()
                broker.status.setText.assert_called_with(result['error'])
                broker.show.assert_called_once_with()
                broker.raise_.assert_called_once_with()
                broker.tick()
                broker.show.assert_called_once_with()

    def test_opened_link_stays_silent(self):
        broker = self.open_link(navigation_result('confirmed', 'navigation-confirmed'))
        broker.tick()
        self.assertTrue(read(data() / 'last-result.json', {})['ok'])
        broker.show.assert_not_called()

    def test_message_waits_for_the_receipt(self):
        broker = self.open_link(navigation_result('failed', 'navigation-target-unavailable'))
        with patch.object(self.module, 'finish', side_effect=OSError):
            broker.tick()
            broker.tick()
        broker.show.assert_not_called()
        broker.tick()
        broker.show.assert_called_once_with()


if __name__ == '__main__':
    unittest.main()

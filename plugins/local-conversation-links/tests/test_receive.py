import os
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

LINK = Path(__file__).resolve().parents[1] / 'link'
sys.path.insert(0, str(LINK))
from common import NAME, data


class Receive(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix='.test-receive-', dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name, 'home')
        (self.home / '.gemini' / 'config').mkdir(parents=True)
        env = patch.dict(os.environ, {
            'AGY_LINK_DATA': str(Path(temp.name, 'data')),
            'USERPROFILE': str(self.home),
            'HOME': str(self.home),
        })
        env.start()
        self.addCleanup(env.stop)
        # The receiver launches Antigravity.exe when it exists below the home
        # directory. The temporary home has none; never start a program anyway.
        launch = patch('subprocess.Popen')
        self.launch = launch.start()
        self.addCleanup(launch.stop)

    def receive(self, config, uri='agy-local://new'):
        self.assertEqual(Path.home(), self.home)
        (self.home / '.gemini' / 'config' / 'config.json').write_text(config, encoding='utf-8')
        with patch.object(sys, 'argv', ['receive.py', uri]):
            runpy.run_path(str(LINK / 'receive.py'), run_name='__main__')

    def queued(self):
        return list((data() / 'inbox').glob('*.json'))

    def test_unexpected_config_shape_does_not_drop_the_link(self):
        shapes = ('{"plugins": []}', '{"plugins": null}', '{"plugins": {"%s": true}}' % NAME,
                  '{"plugins": {"%s": []}}' % NAME, '[]', 'null', '"plugins"')
        for expected, config in enumerate(shapes, 1):
            with self.subTest(config=config):
                self.receive(config)
                self.assertEqual(len(self.queued()), expected)
        self.launch.assert_not_called()

    def test_enabled_plugin_queues_the_link(self):
        self.receive('{"plugins": {"%s": {"enabled": true}}}' % NAME)
        self.receive('{}')
        self.assertEqual(len(self.queued()), 2)
        self.launch.assert_not_called()

    def test_explicitly_disabled_plugin_still_refuses_the_link(self):
        with self.assertRaises(SystemExit) as stopped:
            self.receive('{"plugins": {"%s": {"enabled": false}}}' % NAME)
        self.assertEqual(stopped.exception.code, 3)
        self.assertEqual(self.queued(), [])
        self.launch.assert_not_called()


if __name__ == '__main__':
    unittest.main()

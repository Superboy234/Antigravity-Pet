import os,sys,unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import manage
class Manage(unittest.TestCase):
    def setUp(self):
        temp=TemporaryDirectory(prefix='.test-manage-',dir=Path(__file__).resolve().parent);self.addCleanup(temp.cleanup)
        env=patch.dict(os.environ,{'AGY_LINK_DATA':temp.name});env.start();self.addCleanup(env.stop)
    def main(self,action):
        with patch.object(sys,'argv',['manage.py',action]):manage.main()
    def test_show_only_writes_the_control_request(self):
        self.main('show');self.assertEqual([p.name for p in manage.data().iterdir()],['control.json'])
        self.assertEqual(manage.read(manage.data()/'control.json',{}),{'action':'show'})
    def test_changes_to_the_installation_stay_blocked(self):
        with patch.object(manage,'stop') as stop,patch.object(manage,'run') as run,patch.object(manage,'unregister') as remove,patch.object(manage,'check_owner') as check:
            for action in ('install','update','disable','uninstall'):
                with self.subTest(action=action),self.assertRaises(RuntimeError):self.main(action)
            for call in (stop,run,remove,check):call.assert_not_called()
if __name__=='__main__':unittest.main()

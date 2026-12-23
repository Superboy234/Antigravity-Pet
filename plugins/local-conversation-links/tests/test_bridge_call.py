import json,os,subprocess,sys,unittest
from pathlib import Path
from unittest.mock import MagicMock,patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'link'))
from navigate import bridge_call
class BridgeCall(unittest.TestCase):
    def setUp(self):
        env=patch.dict(os.environ,{'AGY_LINK_NODE':sys.executable});env.start();self.addCleanup(env.stop)
    def call(self,stdout='',code=0,error=None):
        helper=MagicMock(returncode=code);helper.communicate.side_effect=[error,('',None)] if error else [(stdout,None)]
        with patch('navigate.subprocess.Popen',return_value=helper) as popen:result=bridge_call('--new')
        self.assertEqual(popen.call_count,1)
        return result,helper
    def output(self,status,ok=None,code='some-code'):return json.dumps({'ok':status=='confirmed' if ok is None else ok,'status':status,'code':code})
    def test_reported_statuses(self):
        for status,code in (('confirmed',0),('failed',1),('unknown',1)):
            with self.subTest(status=status):
                result,_=self.call(self.output(status),code)
                self.assertEqual((result['ok'],result['status'],result['code']),(status=='confirmed',status,'some-code'))
    def test_unproven_output_is_unknown(self):
        for stdout,code in (('',1),('{',0),('[]',0),(self.output('confirmed'),1),(self.output('failed'),0),(self.output('failed',ok=True),1),(self.output('sent'),0),(self.output('confirmed',code='Bad code'),0)):
            with self.subTest(stdout=stdout,code=code):self.assertEqual(self.call(stdout,code)[0]['status'],'unknown')
    def test_timeout_is_unknown_and_stops_the_helper(self):
        result,helper=self.call(error=subprocess.TimeoutExpired('node',50))
        self.assertEqual((result['status'],result['code']),('unknown','bridge-helper-timeout'));helper.kill.assert_called_once()
    def test_helper_that_never_started_is_failed(self):
        with patch('navigate.subprocess.Popen',side_effect=OSError()):self.assertEqual(bridge_call('--new')['code'],'bridge-helper-unavailable')
        with patch.dict(os.environ,{'AGY_LINK_NODE':'missing-node'}):self.assertEqual(bridge_call('--new')['code'],'bridge-runtime-unavailable')
if __name__=='__main__':unittest.main()

import sys,unittest,uuid
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'link'))
from common import parse
from navigate import exact_url
class Links(unittest.TestCase):
    def setUp(self):self.cid=str(uuid.uuid4())
    def test_valid(self):self.assertEqual(parse('agy-local://conversation/'+self.cid),self.cid)
    def test_reject_commands_and_ambiguous_links(self):
        for s in ['https://example.com','agy-local://conversation/'+self.cid+'?prompt=delete','agy-local://conversation/'+self.cid+'#x','agy-local://conversation/'+self.cid+'?','agy-local://new#','agy-local://conversation/'+self.cid+'/','agy-local://conversation/../file','agy-local://user@conversation/'+self.cid,'agy-local://conversation:80/'+self.cid,'agy-local://conversation/'+self.cid+' & calc.exe','agy-local://conversation/%22abc','agy-local://conversation/'+self.cid+'\n']:
            with self.subTest(s=s),self.assertRaises(ValueError):parse(s)
    def test_exact_local_conversation(self):
        self.assertTrue(exact_url('https://127.0.0.1:1234/c/'+self.cid+'?project=x',self.cid))
        for u in ['https://example.com/c/'+self.cid,'file:///c/'+self.cid,'https://127.0.0.1:1234/c/'+str(uuid.uuid4()),'https://127.0.0.1:1234/c/'+self.cid+'/']:
            self.assertFalse(exact_url(u,self.cid))
if __name__=='__main__':unittest.main()

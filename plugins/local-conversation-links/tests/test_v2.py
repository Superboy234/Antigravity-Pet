import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'link'))
from common import parse
class NewLinks(unittest.TestCase):
    def test_new(self):self.assertIsNone(parse('agy-local://new'))
    def test_new_no_payload(self):
        for x in ('agy-local://new?prompt=secret','agy-local://new/command','agy-local://new#run','agy-local://new:80'):
            with self.assertRaises(ValueError):parse(x)
    def test_legacy(self):self.assertEqual(parse('agy-local://conversation/57e2d580-df43-4eda-b90f-a05b06594033'),'57e2d580-df43-4eda-b90f-a05b06594033')
if __name__=='__main__':unittest.main()

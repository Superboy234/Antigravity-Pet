import sys,json,subprocess,os
from pathlib import Path
from common import data,read
if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        node=os.environ.get('AGY_LINK_NODE') or read(data()/'install.json',{}).get('node')
        if not node:raise RuntimeError()
        r=subprocess.run([node,str(Path(__file__).with_name('bridge-client.cjs')),'--observe'],capture_output=True,text=True,encoding='utf-8',timeout=20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        print(r.stdout.strip())
    except Exception:print(json.dumps({'ok':False,'code':'bridge-unavailable'}));sys.exit(1)

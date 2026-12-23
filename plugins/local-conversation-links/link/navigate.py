"""agy-local compatibility only. The shared bridge owns all App interaction."""
import json,sys,subprocess,os,re
from pathlib import Path
from urllib.parse import urlsplit
from common import data,read

def exact_url(value,cid):
    try:
        u=urlsplit(value)
        return u.scheme=='https' and u.hostname in ('127.0.0.1','localhost') and u.path=='/c/'+cid
    except (TypeError,ValueError):return False

def navigation_result(status,code):
    result={'ok':status=='confirmed','status':status,'code':code}
    if status=='unknown':
        result['error']='尚未確認導航結果，未重試。請在 Antigravity 查看。'
    elif status=='failed':
        result['error']='共用底層無法確認導航目的地。'
    return result

def bridge_call(target,started=None):
    config=read(data()/'install.json',{})
    node=os.environ.get('AGY_LINK_NODE') or (config.get('node') if isinstance(config,dict) else None)
    if not isinstance(node,str) or not Path(node).is_file():
        return navigation_result('failed','bridge-runtime-unavailable')
    try:
        helper=subprocess.Popen([node,str(Path(__file__).with_name('bridge-client.cjs')),target],
                                stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf-8',
                                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    except OSError:
        return navigation_result('failed','bridge-helper-unavailable')
    if started:started(helper)
    try:
        stdout,_=helper.communicate(timeout=50)
    except subprocess.TimeoutExpired:
        helper.kill();helper.communicate()
        return navigation_result('unknown','bridge-helper-timeout')
    try:
        output=json.loads(stdout)
        status=output['status'];code=output['code']
        if status not in ('confirmed','failed','unknown') or not re.fullmatch(r'[a-z0-9-]{1,100}',code):
            raise ValueError()
        if output.get('ok') is not (status=='confirmed') or (helper.returncode==0)!=(status=='confirmed'):
            raise ValueError()
        return navigation_result(status,code)
    except (KeyError,TypeError,ValueError):
        return navigation_result('unknown','bridge-result-unconfirmed')

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    from common import parse
    try:
        target=sys.argv[1]
        result=bridge_call('--new' if target=='--new' else parse('agy-local://conversation/'+target))
    except (IndexError,ValueError):
        result=navigation_result('failed','invalid-target')
    print(json.dumps(result,ensure_ascii=False))
    sys.exit(0 if result['ok'] else 1)

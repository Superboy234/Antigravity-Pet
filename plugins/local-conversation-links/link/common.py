import json,os,time,uuid
from pathlib import Path
from urllib.parse import urlsplit
NAME="local-conversation-links"
SCHEME="agy-local"
def data():
    return Path(os.environ.get("AGY_LINK_DATA",str(Path.home()/".gemini/antigravity/sidecar_data/local-conversation-links/broker/data")))
def parse(uri):
    if not isinstance(uri,str) or len(uri)>256 or uri!=uri.strip() or any(ord(c)<32 for c in uri):
        raise ValueError("連結長度或字元不合法")
    if '?' in uri or '#' in uri:
        raise ValueError("不接受連結參數")
    u=urlsplit(uri)
    if u.scheme==SCHEME and u.netloc=='new' and u.path in ('','/') and not u.query and not u.fragment:return None
    if u.scheme!=SCHEME or u.netloc!="conversation" or u.query or u.fragment:
        raise ValueError("僅接受 agy-local://conversation/<UUID>，不接受提示、指令或額外參數")
    cid=str(uuid.UUID(u.path.removeprefix('/')))
    if u.path!="/"+cid:
        raise ValueError("請使用小寫標準 UUID")
    return cid
def atomic(path,value):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        tmp.write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')
        os.replace(tmp,path)
    except BaseException:
        # Nothing else removes *.tmp. Keep the original write or replace error.
        try:tmp.unlink(missing_ok=True)
        except OSError:pass
        raise
def read(path,default):
    try:return json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except (OSError,ValueError):return default
def queue(uri):
    cid=parse(uri);rid=uuid.uuid4().hex
    atomic(data()/"inbox"/(rid+'.json'),{"id":rid,"cid":cid,"kind":"conversation" if cid else "new","at":time.time()})
    return rid

r"""Only owns HKCU Software\Classes\agy-local; never touches other protocols."""
import argparse,base64,json,shutil,sys
from pathlib import Path
import winreg
KEY=r'Software\Classes\agy-local'
OWNER='local-conversation-links'
def owner(hive=winreg.HKEY_CURRENT_USER):
    try:
        with winreg.OpenKey(hive,KEY) as key:
            try:return winreg.QueryValueEx(key,'Owner')[0]
            except FileNotFoundError:return 'foreign'
    except FileNotFoundError:return None
def check(restoring_owned=False):
    current=owner()
    if current not in (None,OWNER):raise RuntimeError('foreign-agy-local-owner')
    if current is None and not restoring_owned and owner(winreg.HKEY_LOCAL_MACHINE) not in (None,OWNER):raise RuntimeError('foreign-machine-agy-local-owner')
def snapshot(key_path=KEY):
    try:key=winreg.OpenKey(winreg.HKEY_CURRENT_USER,key_path)
    except FileNotFoundError:return None
    with key:
        values=[];index=0
        while True:
            try:name,value,kind=winreg.EnumValue(key,index)
            except OSError as error:
                if error.winerror==259:break
                raise
            values.append({'name':name,'type':kind,'value':base64.b64encode(value).decode() if isinstance(value,bytes) else value,'binary':isinstance(value,bytes)});index+=1
        children={};index=0
        while True:
            try:name=winreg.EnumKey(key,index)
            except OSError as error:
                if error.winerror==259:break
                raise
            children[name]=snapshot(key_path+'\\'+name);index+=1
        return {'values':values,'children':children}
def remove(key_path=KEY):
    # Only a fixed owned key is deleted; child names originate from EnumKey.
    if key_path!=KEY and not key_path.startswith(KEY+'\\'):raise RuntimeError('unsafe-registry-path')
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,key_path) as key:
            names=[];index=0
            while True:
                try:names.append(winreg.EnumKey(key,index));index+=1
                except OSError as error:
                    if error.winerror==259:break
                    raise
        for name in names:remove(key_path+'\\'+name)
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER,key_path)
    except FileNotFoundError:pass
def restore_tree(tree,key_path=KEY):
    if tree is None:return
    before=snapshot(key_path)
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER,key_path,0,winreg.KEY_READ|winreg.KEY_WRITE) as key:
        for item in sorted(tree['values'],key=lambda item:item['name']!='Owner'):
            value=base64.b64decode(item['value']) if item.get('binary') else item['value']
            winreg.SetValueEx(key,item['name'],0,item['type'],value)
        names={item['name'].casefold() for item in tree['values']}
        for item in (before or {}).get('values',[]):
            if item['name'].casefold() not in names:winreg.DeleteValue(key,item['name'])
    expected={name.casefold() for name in tree['children']}
    for name in (before or {}).get('children',{}):
        if name.casefold() not in expected:remove(key_path+'\\'+name)
    for name,child in tree['children'].items():
        if '\\' in name or '/' in name:raise RuntimeError('unsafe-registry-child')
        restore_tree(child,key_path+'\\'+name)
def main():
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['check','backup','install','restore']);parser.add_argument('--file');parser.add_argument('--plugin');parser.add_argument('--python');parser.add_argument('--data');args=parser.parse_args()
    if args.action=='restore':
        record=json.loads(Path(args.file).read_text(encoding='utf-8'))
        if record['owner'] not in (None,OWNER):raise RuntimeError('foreign-snapshot-owner')
        check(restoring_owned=record['owner']==OWNER)
        if record['tree'] is None:remove()
        else:
            if record['owner']!=OWNER or not any(item['name']=='Owner' and item['value']==OWNER for item in record['tree']['values']):raise RuntimeError('invalid-snapshot-owner')
            restore_tree(record['tree'])
        return
    check()
    if args.action=='check':print(json.dumps({'owner':owner(),'safe':True}));return
    if args.action=='backup':
        with Path(args.file).open('x',encoding='utf-8') as f:json.dump({'owner':owner(),'tree':snapshot()},f,ensure_ascii=False)
        return
    plugin=Path(args.plugin).resolve();data=Path(args.data).resolve();python=Path(args.python).resolve()
    if json.loads((plugin/'plugin.json').read_text(encoding='utf-8'))['name']!=OWNER:raise RuntimeError('wrong-plugin')
    if not python.with_name('pythonw.exe').is_file():raise RuntimeError('pythonw-missing')
    data.mkdir(parents=True,exist_ok=True)
    for name in ['receive.py','common.py']:shutil.copy2(plugin/'link'/name,data/name)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,KEY) as key:
        for name,value in [('Owner',OWNER),('', 'URL:Local Conversation Links'),('URL Protocol','')]:winreg.SetValueEx(key,name,0,winreg.REG_SZ,value)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,KEY+r'\shell\open\command') as key:winreg.SetValueEx(key,'',0,winreg.REG_SZ,f'"{python.with_name("pythonw.exe")}" "{data/"receive.py"}" "%1"')
if __name__=='__main__':
    try:main()
    except Exception as error:print(str(error),file=sys.stderr);sys.exit(1)

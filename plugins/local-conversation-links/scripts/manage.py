import argparse,ctypes,datetime,json,os,shutil,subprocess,sys,time
sys.stdout.reconfigure(encoding='utf-8');sys.stderr.reconfigure(encoding='utf-8')
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'link'))
from common import NAME,SCHEME,data,read,atomic
CONFIG=Path.home()/'.gemini/config'
TARGET=CONFIG/'plugins'/NAME
REG='Software\\Classes\\'+SCHEME

def agy():
    for p in (shutil.which('agy'),Path.home()/'AppData/Local/agy/bin/agy.exe',Path.home()/'Documents/Codex/tools/antigravity-cli/agy.exe'):
        if p and Path(p).is_file():return str(p)
    raise RuntimeError('找不到官方 agy，請先安裝。')
def run(args):subprocess.run([str(x) for x in args],check=True)
def owner():
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,REG) as k:return winreg.QueryValueEx(k,'Owner')[0]
    except FileNotFoundError:return None
    except OSError:return 'foreign'
def check_owner():
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,REG):exists=True
    except FileNotFoundError:exists=False
    if exists and owner()!=NAME:raise RuntimeError('agy-local 已由其他程式使用，拒絕覆寫。')
def register(python):
    import winreg
    check_owner()
    persistent=data();persistent.mkdir(parents=True,exist_ok=True)
    for name in ('receive.py','common.py'):shutil.copy2(ROOT/'link'/name,persistent/name)
    command=f'"{python.with_name("pythonw.exe")}" "{persistent/"receive.py"}" "%1"'
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,REG) as k:
        winreg.SetValueEx(k,'',0,winreg.REG_SZ,'URL:Local Conversation Links')
        winreg.SetValueEx(k,'URL Protocol',0,winreg.REG_SZ,'')
        winreg.SetValueEx(k,'Owner',0,winreg.REG_SZ,NAME)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER,REG+r'\shell\open\command') as k:winreg.SetValueEx(k,'',0,winreg.REG_SZ,command)
def unregister():
    import winreg
    if owner()!=NAME:return
    for part in (r'\shell\open\command',r'\shell\open',r'\shell',''):
        try:winreg.DeleteKey(winreg.HKEY_CURRENT_USER,REG+part)
        except FileNotFoundError:pass
def enabled(value):
    config=read(CONFIG/'config.json',{})
    config.setdefault('sidecars',{}).setdefault(NAME+'/broker',{})['enabled']=value
    atomic(CONFIG/'config.json',config)
def stop():
    enabled(False);atomic(data()/'control.json',{'action':'quit'})
    pid=read(data()/'runtime.json',{}).get('pid')
    if pid:
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        kernel.OpenProcess.argtypes=[ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong];kernel.OpenProcess.restype=ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_ulong];kernel.CloseHandle.argtypes=[ctypes.c_void_p]
        h=kernel.OpenProcess(0x100000,False,int(pid))
        if h:
            try:
                if kernel.WaitForSingleObject(h,15000)==0x102:raise RuntimeError('連結服務尚未停止；保留既有插件，請稍後重試。')
            finally:kernel.CloseHandle(h)
    time.sleep(1.5)
    (data()/'control.json').unlink(missing_ok=True)
def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['install','update','validate','show','diagnose','disable','uninstall']);p.add_argument('--python',default=sys.executable)
    a=p.parse_args();python=Path(a.python).resolve()
    if a.action not in ('validate','diagnose','show'):raise RuntimeError('0.3.0 必須使用三插件協調升級入口；發布門檻尚未通過，未修改正式安裝。')
    if a.action in ('install','update'):
        check_owner();run([agy(),'plugin','validate','--strict',ROOT])
        run([python,'-c','import sys,PySide6,uiautomation,comtypes;assert sys.version_info[:2]==(3,14)'])
        stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f');backup=data()/'backups'/stamp;backup.mkdir(parents=True)
        if (CONFIG/'config.json').exists():shutil.copy2(CONFIG/'config.json',backup/'config.json')
        if TARGET.exists():shutil.copytree(TARGET,backup/'plugin')
        stop()
        stage=data()/('stage-'+stamp);shutil.copytree(ROOT,stage,ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
        atomic(stage/'sidecars/broker/sidecar.json',{'command':str(python),'args':['../../link/broker.py'],'env':{'PYTHONUTF8':'1','PYTHONIOENCODING':'utf-8'},'restart_policy':'on-failure','display_name':'Local Conversation Links','description':'Validated local conversation navigation'})
        try:
            run([agy(),'plugin','validate','--strict',stage]);run([agy(),'plugin','install',stage]);run([agy(),'plugin','enable',NAME])
            register(python);enabled(True)
            atomic(data()/'install.json',{'version':'0.2.0','plugin':str(TARGET),'python':str(python),'backup':str(backup)})
        except Exception:
            enabled(False)
            if (backup/'plugin').exists():shutil.copytree(backup/'plugin',TARGET,dirs_exist_ok=True)
            raise
        print('已安裝 local-conversation-links；請在工作結束後重新啟動 Antigravity。')
    elif a.action=='validate':run([agy(),'plugin','validate','--strict',ROOT])
    elif a.action=='show':atomic(data()/'control.json',{'action':'show'})
    elif a.action in ('disable','uninstall'):
        stop();unregister();run([agy(),'plugin','disable',NAME])
        if a.action=='uninstall':run([agy(),'plugin','uninstall',NAME])
        print('已停用並移除本插件的 agy-local 協定；資料保留。')
    else:print(json.dumps({'registry_owner':owner(),'runtime':read(data()/'runtime.json',{}),'last_result':read(data()/'last-result.json',{})},ensure_ascii=False,indent=2))
if __name__=='__main__':main()

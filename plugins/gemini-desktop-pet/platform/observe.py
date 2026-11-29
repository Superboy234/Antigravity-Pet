"""Read-only visible UI adapter; never clicks, approves, or outputs transcripts."""
import json,sys,ctypes
from pathlib import Path
sys.path.insert(0,str(Path.home()/'.gemini/config/plugins/local-conversation-links/link'))
from urllib.parse import urlsplit
from navigate import app_window,walk,value
if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        import uiautomation as auto
        root=app_window(auto);user=ctypes.WinDLL('user32',use_last_error=True);user.GetForegroundWindow.restype=ctypes.c_void_p;user.IsIconic.argtypes=[ctypes.c_void_p];foreground=user.GetForegroundWindow()==root.NativeWindowHandle and not user.IsIconic(root.NativeWindowHandle);items=list(walk(root));cid=None;title=None
        for c in items:
            if c.ControlTypeName=='DocumentControl':
                u=urlsplit(value(c))
                if u.hostname in ('localhost','127.0.0.1') and u.path.startswith('/c/'):
                    cid=u.path[3:];title=c.Name.split(' - ')[0][:100]
        state=None
        # Only explicit status phrases, never generic words in response prose.
        for c in items:
            if c.ControlTypeName not in ('TextControl','StatusBarControl'):continue
            text=c.Name.strip()
            if text in ('Waiting for your approval','等待你的核准','等待您的核准','等待使用者輸入','Waiting for input'):state='waiting'
            if text in ('Agent execution failed','代理執行失敗'):state='error'
        font=None;size=None
        for c in items:
            if c.ControlTypeName not in ('EditControl','ComboBoxControl'):continue
            try:
                r=c.GetTextPattern().DocumentRange
                f=r.GetAttributeValue(40005);s=r.GetAttributeValue(40006)
                if isinstance(f,str) and len(f)<150:font=f
                if isinstance(s,(float,int)) and 7<=s<=30:size=round(s*96/72,2)
                if font:break
            except Exception:pass
        print(json.dumps({'ok':True,'foreground':bool(foreground),'cid':cid,'title':title,'state':state,'font':font,'size':size,'source':'visible-ui'},ensure_ascii=False))
    except Exception:print(json.dumps({'ok':False,'code':'visible-ui-unavailable'}));sys.exit(1)

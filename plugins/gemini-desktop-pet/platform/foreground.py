"""Restore the unique official window without selecting any conversation."""
import ctypes,json,sys
from pathlib import Path
sys.path.insert(0,str(Path.home()/'.gemini/config/plugins/local-conversation-links/link'))
try:
    import uiautomation as auto
    from navigate import app_window
    root=app_window(auto)
    user=ctypes.WinDLL('user32',use_last_error=True)
    user.ShowWindowAsync.argtypes=[ctypes.c_void_p,ctypes.c_int]
    user.SetForegroundWindow.argtypes=[ctypes.c_void_p]
    user.GetForegroundWindow.restype=ctypes.c_void_p
    hwnd=root.NativeWindowHandle
    user.ShowWindowAsync(hwnd,9)
    user.SetForegroundWindow(hwnd)
    print(json.dumps({'ok':user.GetForegroundWindow()==hwnd}))
except Exception:
    print(json.dumps({'ok':False}))
    sys.exit(1)

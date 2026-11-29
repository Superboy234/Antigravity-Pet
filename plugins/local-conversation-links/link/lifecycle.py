"""A uv Windows Python trampoline can outlive its managed parent relationship.
Exit when the launcher dies so an orphan cannot retain the singleton lock.
"""
import ctypes,os
from PySide6.QtCore import QTimer
def watch_parent(app):
    if os.name!='nt':return None
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    k.OpenProcess.argtypes=[ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong];k.OpenProcess.restype=ctypes.c_void_p
    k.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_ulong];k.CloseHandle.argtypes=[ctypes.c_void_p]
    h=k.OpenProcess(0x100000,False,os.getppid())
    if not h:return None
    timer=QTimer(app)
    timer.timeout.connect(lambda:app.exit(0) if k.WaitForSingleObject(h,0)==0 else None)
    timer.start(500);app.aboutToQuit.connect(lambda:k.CloseHandle(h))
    return timer

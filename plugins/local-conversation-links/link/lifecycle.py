"""A uv Windows Python trampoline can outlive its managed parent relationship.
Exit when the launcher dies so an orphan cannot retain the singleton lock.
"""
import ctypes,os,threading
from PySide6.QtCore import QObject,Qt,Signal
class Parent(QObject):
    died=Signal()
    def __init__(self,app,pid=None):
        super().__init__(app);self.app=app;self.k=self.h=None;self.missing=False
        if os.name!='nt':return
        self.k=k=ctypes.WinDLL('kernel32',use_last_error=True)
        k.OpenProcess.argtypes=[ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong];k.OpenProcess.restype=ctypes.c_void_p
        k.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_ulong]
        self.h=k.OpenProcess(0x100000,False,pid or os.getppid())
        # ERROR_INVALID_PARAMETER: no such process, the launcher has already exited.
        self.missing=not self.h and ctypes.get_last_error()==87
    def gone(self):return self.missing or bool(self.h) and self.k.WaitForSingleObject(self.h,0)==0
    def watch(self):
        if not self.h and not self.missing:return
        self.died.connect(self.stop,Qt.ConnectionType.QueuedConnection)
        # exit() does nothing before exec(), so the queued signal ends the event loop.
        if self.missing:self.died.emit();return
        # The handle stays open until process exit because this thread waits on it.
        threading.Thread(target=self.wait,daemon=True).start()
    def wait(self):
        if self.k.WaitForSingleObject(self.h,0xFFFFFFFF)==0:
            try:self.died.emit()
            except RuntimeError:pass
    def stop(self):self.app.exit(0)

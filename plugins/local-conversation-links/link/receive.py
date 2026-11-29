"""Protocol receiver: only queues a strict conversation ID; no shell or prompts."""
import subprocess,sys
from pathlib import Path
from common import queue,read,NAME
if __name__=='__main__':
    if len(sys.argv)!=2:sys.exit(2)
    if read(Path.home()/'.gemini/config/config.json',{}).get('plugins',{}).get(NAME,{}).get('enabled',True) is False:sys.exit(3)
    try:queue(sys.argv[1])
    except ValueError:sys.exit(2)
    exe=Path.home()/"AppData/Local/Programs/Antigravity/Antigravity.exe"
    if exe.is_file():subprocess.Popen([str(exe)],creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))

"""Protocol receiver: only queues a strict conversation ID; no shell or prompts."""
import subprocess,sys
from pathlib import Path
from common import queue,read,NAME
def disabled(config):
    # config.json belongs to Antigravity and may hold any JSON value. Only an
    # explicit plugins.<NAME>.enabled == false refuses the link.
    for key in ('plugins',NAME):
        if not isinstance(config,dict):return False
        config=config.get(key)
    return isinstance(config,dict) and config.get('enabled',True) is False
if __name__=='__main__':
    if len(sys.argv)!=2:sys.exit(2)
    if disabled(read(Path.home()/'.gemini/config/config.json',{})):sys.exit(3)
    try:queue(sys.argv[1])
    except ValueError:sys.exit(2)
    exe=Path.home()/"AppData/Local/Programs/Antigravity/Antigravity.exe"
    if exe.is_file():subprocess.Popen([str(exe)],creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))

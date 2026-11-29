"""Hold an OS-backed upgrade lock until the parent pipe closes. No registry/UI."""
import argparse,json,os,sys
from pathlib import Path

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--lock',required=True);args=parser.parse_args()
    file=Path(args.lock).resolve()
    if not file.parent.is_dir():raise RuntimeError('lock-directory-missing')
    with file.open('a+b') as handle:
        handle.seek(0,os.SEEK_END)
        if handle.tell()==0:handle.write(b'\0');handle.flush()
        handle.seek(0)
        try:
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except (OSError,BlockingIOError):
            print(json.dumps({'locked':False,'code':'upgrade-busy'}),flush=True);return 3
        try:
            print(json.dumps({'locked':True,'pid':os.getpid()}),flush=True)
            # Parent exit closes its private pipe, releasing this lock even if
            # JavaScript finally handlers did not execute. Never delete lockfile.
            sys.stdin.buffer.readline(64)
        finally:
            handle.seek(0)
            if os.name=='nt':msvcrt.locking(handle.fileno(),msvcrt.LK_UNLCK,1)
            else:fcntl.flock(handle.fileno(),fcntl.LOCK_UN)
    return 0

if __name__=='__main__':
    try:sys.exit(main())
    except Exception:
        print(json.dumps({'locked':False,'code':'upgrade-lock-unavailable'}),flush=True);sys.exit(2)

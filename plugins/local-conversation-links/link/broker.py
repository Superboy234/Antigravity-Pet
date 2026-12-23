import os,sys,time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from PySide6.QtCore import QFileSystemWatcher,QLockFile,Qt,QTimer
from PySide6.QtGui import QFont,QFontDatabase
from PySide6.QtWidgets import QApplication,QWidget,QVBoxLayout,QLabel,QLineEdit,QPushButton
from common import data,read,atomic,queue
from navigate import bridge_call,navigation_result
from navigation_queue import ReceiptPending,claim_next,finish,prune_receipts,recover_claims

BUSY_MS,IDLE_MS=150,1000

class Notice(QLabel):
    def __init__(self):
        super().__init__(None,Qt.WindowType.Tool|Qt.WindowType.FramelessWindowHint|Qt.WindowType.WindowStaysOnTopHint|Qt.WindowType.WindowDoesNotAcceptFocus)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating);self.setTextFormat(Qt.TextFormat.PlainText)
        self.setStyleSheet('background:#191625;color:#eee7ff;font-size:14px;padding:14px')
        self.timer=QTimer(self);self.timer.setSingleShot(True);self.timer.timeout.connect(self.hide)
    def report(self,text):
        screen=QApplication.primaryScreen()
        if not screen:return
        self.setText('對話連結\n'+text);self.adjustSize();area=screen.availableGeometry()
        self.move(area.center().x()-self.width()//2,area.bottom()-self.height()-24);self.show();self.raise_();self.timer.start(10000)
    def mousePressEvent(self,event):self.hide()

class Broker(QWidget):
    def __init__(self):
        super().__init__();self.setWindowTitle('Antigravity · 對話連結');self.resize(530,190)
        self.setStyleSheet('QWidget{background:#191625;color:#eee7ff;font-size:14px} QLineEdit{padding:10px;background:#2a223c} QPushButton{padding:9px;background:#65459a;border-radius:6px}')
        box=QVBoxLayout(self);box.addWidget(QLabel('開啟指定 Antigravity 對話（不會傳送任何訊息）'))
        self.uri=QLineEdit();self.uri.setPlaceholderText('agy-local://conversation/對話UUID');box.addWidget(self.uri)
        self.button=QPushButton('開啟對話');self.button.clicked.connect(self.open);box.addWidget(self.button)
        self.status=QLabel('等待連結');self.status.setWordWrap(True);box.addWidget(self.status)
        self.pool=ThreadPoolExecutor(max_workers=1);self.future=None;self.settling=None;self.unopened=False;self.helper=None;self.quit_requested=False
        self.notice=Notice();self.recovered=False;self.recovery_alert=time.monotonic()+5
        self.next_prune=time.monotonic()+3600;self.busy_until=0
        self.watcher=QFileSystemWatcher(self);self.watcher.directoryChanged.connect(self.changed)
        self.timer=QTimer(self);self.timer.timeout.connect(self.tick);self.timer.start(BUSY_MS)
    def open(self):
        try:queue(self.uri.text().strip());self.status.setText('已排入導航')
        except ValueError as exc:self.status.setText(str(exc))
    def closeEvent(self,event):
        event.ignore();self.hide()
    def report(self,result):
        self.status.setText(result['error']);self.stay_busy()
        try:self.notice.report(result['error'])
        except RuntimeError:pass # A closed notice must not hide a receipt error.
    def started(self,helper):self.helper=helper
    def stay_busy(self):self.busy_until=time.monotonic()+1
    def changed(self,_=None):
        # Qt compares directory times, so the rename right after a temporary file
        # is created may not signal again. Poll quickly until it has landed.
        self.stay_busy();self.tick()
    def watch(self):
        for path in (data(),data()/'inbox'):
            if path.as_posix() not in self.watcher.directories():
                path.mkdir(parents=True,exist_ok=True);self.watcher.addPath(path.as_posix());self.stay_busy()
    def recover(self):
        try:recover_claims(self.report);self.recovered=True
        except OSError:
            self.status.setText('先前的導航回執暫時無法保存')
            if time.monotonic()>=self.recovery_alert:
                self.recovery_alert=float('inf');self.notice.report('先前的導航回執無法保存，暫停處理新連結。')
        return self.recovered
    def tick(self):
        try:self.step();self.watch()
        except OSError:self.stay_busy()
        busy=self.future or self.settling or self.quit_requested or not self.recovered or time.monotonic()<self.busy_until
        interval=BUSY_MS if busy else IDLE_MS
        if self.timer.interval()!=interval:self.timer.setInterval(interval)
    def settle(self):
        try:finish(*self.settling)
        except OSError:
            self.status.setText('導航回執暫時無法保存')
            return False
        result=self.settling[2];self.settling=None;self.button.setEnabled(True);self.stay_busy()
        self.status.setText('已開啟正確對話' if result.get('ok') else result.get('error','導航失敗'))
        # The message in the window waits for the receipt, so it is never about an unsaved result.
        if self.unopened:
            self.unopened=False
            if not self.quit_requested:self.show();self.raise_()
        return True
    def collect(self):
        try:result=self.future.result()
        except Exception:result=navigation_result('unknown','broker-result-unconfirmed')
        self.future=self.helper=None;self.settling=(self.claim,self.request_cid,result);self.unopened=not result.get('ok')
        return result
    def shutdown(self):
        """Settle an active navigation before the lock is released."""
        deadline=time.monotonic()+4;grace=time.monotonic()+1
        while self.future and not self.future.done():
            if time.monotonic()>=deadline:return False
            if self.helper and time.monotonic()>=grace:self.helper.kill()
            time.sleep(.05)
        if self.future:self.collect()
        self.unopened=False
        if self.settling:self.settle()
        return True
    def step(self):
        control=data()/'control.json'
        if control.exists():
            cmd=read(control,{});control.unlink(missing_ok=True)
            if cmd.get('action')=='quit':self.quit_requested=True
            if cmd.get('action')=='show':self.show();self.raise_();self.activateWindow()
        if self.future and self.future.done():
            result=self.collect()
            if not result.get('ok'):self.report(result)
        if self.future:return
        # Quitting must not wait for a locked receipt: shutdown() tries once more and
        # the claim stays for recovery, which never dispatches it.
        if self.settling and not self.settle() and not self.quit_requested:return
        if self.quit_requested:QApplication.exit(0);return
        if not self.recovered and not self.recover():return
        if time.monotonic()>=self.next_prune:
            prune_receipts();self.next_prune=time.monotonic()+3600
        try:entry=claim_next(report=self.report)
        except ReceiptPending as pending:self.settling=pending.settlement;return
        if not entry:
            # One poll does bounded work, and a request can be handed back.
            if any((data()/'inbox').glob('*.json')):self.stay_busy()
            return
        self.claim,cid=entry;self.request_cid=cid;self.uri.setText('agy-local://conversation/'+cid if cid else 'agy-local://new')
        self.status.setText('正在核對對話連結…');self.button.setEnabled(False)
        self.future=self.pool.submit(bridge_call,cid or '--new',self.started)

def acquire(lock,gone,seconds=6):
    deadline=time.monotonic()+seconds
    while not lock.tryLock(250):
        if gone() or time.monotonic()>=deadline:return False
        if lock.error()!=QLockFile.LockError.LockFailedError:time.sleep(.25)
    return True

if __name__=='__main__':
    app=QApplication(sys.argv);app.setQuitOnLastWindowClosed(False)
    QFontDatabase.addApplicationFont('C:/Windows/Fonts/msjh.ttc');app.setFont(QFont('Microsoft JhengHei',10))
    data().mkdir(parents=True,exist_ok=True)
    from lifecycle import Parent
    parent=Parent(app)
    lock=QLockFile(str(data()/'broker.lock'))
    # A second managed launcher is a successful no-op while the first broker
    # owns the lock; treating it as a crash causes an endless restart loop.
    # The wait covers a previous broker that is still settling a navigation.
    if not acquire(lock,parent.gone):sys.exit(0)
    widget=Broker();widget.recover()
    prune_receipts()
    manifest=read(Path(__file__).resolve().parents[1]/'plugin.json',{})
    atomic(data()/'runtime.json',{'pid':os.getpid(),'version':manifest['version']})
    parent.watch()
    code=app.exec();settled=widget.shutdown();lock.unlock()
    # A stuck worker thread would otherwise keep this process alive for up to 50 s.
    if not settled:os._exit(code)
    sys.exit(code)

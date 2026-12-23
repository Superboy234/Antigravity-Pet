import os,sys,time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from PySide6.QtCore import QTimer,QLockFile
from PySide6.QtGui import QFont,QFontDatabase
from PySide6.QtWidgets import QApplication,QWidget,QVBoxLayout,QLabel,QLineEdit,QPushButton
from common import data,read,atomic,queue
from navigate import bridge_call,navigation_result
from navigation_queue import claim_next,finish,prune_receipts,recover_claims

class Broker(QWidget):
    def __init__(self):
        super().__init__();self.setWindowTitle('Antigravity · 對話連結');self.resize(530,190)
        self.setStyleSheet('QWidget{background:#191625;color:#eee7ff;font-size:14px} QLineEdit{padding:10px;background:#2a223c} QPushButton{padding:9px;background:#65459a;border-radius:6px}')
        box=QVBoxLayout(self);box.addWidget(QLabel('開啟指定 Antigravity 對話（不會傳送任何訊息）'))
        self.uri=QLineEdit();self.uri.setPlaceholderText('agy-local://conversation/對話UUID');box.addWidget(self.uri)
        self.button=QPushButton('開啟對話');self.button.clicked.connect(self.open);box.addWidget(self.button)
        self.status=QLabel('等待連結');self.status.setWordWrap(True);box.addWidget(self.status)
        self.pool=ThreadPoolExecutor(max_workers=1);self.future=None;self.claim=None;self.quit_requested=False
        self.next_prune=time.monotonic()+3600
        self.timer=QTimer(self);self.timer.timeout.connect(self.tick);self.timer.start(150)
    def open(self):
        try:queue(self.uri.text().strip());self.status.setText('已排入導航')
        except ValueError as exc:self.status.setText(str(exc))
    def closeEvent(self,event):
        event.ignore();self.hide()
    def tick(self):
        control=data()/'control.json'
        if control.exists():
            cmd=read(control,{});control.unlink(missing_ok=True)
            if cmd.get('action')=='quit':self.quit_requested=True
            if cmd.get('action')=='show':self.show();self.raise_();self.activateWindow()
        if self.future and self.future.done():
            try:
                result=self.future.result()
                self.status.setText('已開啟正確對話' if result.get('ok') else result.get('error','導航失敗'))
            except Exception:
                result=navigation_result('unknown','broker-result-unconfirmed')
                self.status.setText(result['error'])
            try:
                finish(self.claim,self.request_cid,result)
            except OSError:
                self.status.setText('導航回執暫時無法保存')
                return
            self.future=None;self.button.setEnabled(True)
            # Nothing else tells the user that the link was not opened.
            if not result.get('ok'):self.show();self.raise_()
        if self.future:return
        if self.quit_requested:QApplication.exit(0);return
        if time.monotonic()>=self.next_prune:
            prune_receipts();self.next_prune=time.monotonic()+3600
        entry=claim_next()
        if not entry:return
        self.claim,cid=entry;self.request_cid=cid;self.uri.setText('agy-local://conversation/'+cid if cid else 'agy-local://new')
        self.status.setText('正在核對對話連結…');self.button.setEnabled(False)
        self.future=self.pool.submit(bridge_call,cid or '--new')

if __name__=='__main__':
    app=QApplication(sys.argv);app.setQuitOnLastWindowClosed(False)
    QFontDatabase.addApplicationFont('C:/Windows/Fonts/msjh.ttc');app.setFont(QFont('Microsoft JhengHei',10))
    data().mkdir(parents=True,exist_ok=True)
    lock=QLockFile(str(data()/'broker.lock'))
    # A second managed launcher is a successful no-op while the first broker
    # owns the lock; treating it as a crash causes an endless restart loop.
    if not lock.tryLock(500):sys.exit(0)
    recover_claims()
    prune_receipts()
    manifest=read(Path(__file__).resolve().parents[1]/'plugin.json',{})
    atomic(data()/'runtime.json',{'pid':os.getpid(),'version':manifest['version']})
    from lifecycle import watch_parent
    parent_watch=watch_parent(app)
    widget=Broker();sys.exit(app.exec())

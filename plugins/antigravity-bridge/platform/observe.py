"""Read-only visible UI adapter; never clicks, approves, or outputs transcripts."""
import json,sys
from navigate import app_window,conversation_documents,document_controls,exact_url,uia_client,value,window_api

MAX_FAILURES=40

def visible_state(doc):
    from uiautomation import ControlType,PropertyId
    automation=uia_client()
    visible=automation.CreatePropertyCondition(PropertyId.IsOffscreenProperty,False)
    text=automation.CreatePropertyCondition(PropertyId.ControlTypeProperty,ControlType.TextControl)
    status=automation.CreatePropertyCondition(PropertyId.ControlTypeProperty,ControlType.StatusBarControl)
    status_marker=automation.CreateAndCondition(visible,automation.CreateOrCondition(text,status))
    for state,labels in (
        ('error',('Agent execution failed','代理執行失敗')),
        ('waiting',('Waiting for your approval','等待你的核准','等待您的核准','等待使用者輸入','Waiting for input')),
    ):
        conditions=[automation.CreatePropertyCondition(PropertyId.NameProperty,label) for label in labels]
        condition=conditions[0]
        for other in conditions[1:]:condition=automation.CreateOrCondition(condition,other)
        if doc.Element.FindFirst(4,automation.CreateAndCondition(condition,status_marker)):return state
    return None

def observe():
    import uiautomation as auto
    root=app_window(auto);user=window_api();hwnd=root.NativeWindowHandle
    before=user.GetForegroundWindow()==hwnd and not user.IsIconic(hwnd)
    documents=conversation_documents(document_controls(root))
    cid,doc=next(iter(documents.items())) if len(documents)==1 else (None,None)
    state=visible_state(doc) if doc is not None else None
    if doc is not None and (doc.IsOffscreen or not exact_url(value(doc),cid)):
        cid,state=None,None
    after=user.GetForegroundWindow()==hwnd and not user.IsIconic(hwnd)
    foreground=bool(after) if before==after else None
    return {'ok':True,'foreground':foreground,'cid':cid,'state':state,'source':'visible-ui'}

def observation():
    try:return observe()
    except Exception:return {'ok':False,'code':'visible-ui-unavailable'}

def serve():
    # A long failure run can mean a sick COM client; the bridge respawns this process.
    failures=0
    for _ in sys.stdin:
        result=observation()
        sys.stdout.write(json.dumps(result,ensure_ascii=False)+'\n');sys.stdout.flush()
        failures=0 if result['ok'] else failures+1
        if failures>=MAX_FAILURES:return 1
    return 0

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if sys.argv[1:]==['--serve']:sys.exit(serve())
    result=observation()
    print(json.dumps(result,ensure_ascii=False))
    if not result['ok']:sys.exit(1)

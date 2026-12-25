"""A bounded, version-sensitive accessibility adapter; no desktop MCP service.

Finds an exact localhost hyperlink in the native sidebar or conversation
history, and verifies the destination document URL. Never sends chat input,
approves permissions or uses pixel coordinates.
"""
import ctypes,json,sys,time,uuid
from ctypes import wintypes
from contextlib import contextmanager
from urllib.parse import parse_qs,urlsplit
from pathlib import Path
if __name__=='__main__':sys.stdout.reconfigure(encoding='utf-8')

class NavigationResultUnknown(RuntimeError):
    pass

class AppWindowUnavailable(RuntimeError):
    pass

def app_url(value):
    try:
        u=urlsplit(value)
        if u.scheme=='https' and u.hostname in ('127.0.0.1','localhost') and u.username is None:return u
    except (TypeError,ValueError):pass

def exact_url(value,cid):
    url=app_url(value)
    return url is not None and url.path=='/c/'+cid

def walk(root,limit=1800):
    stack=[(root,0)];count=0
    while stack and count<limit:
        item,depth=stack.pop();count+=1
        yield item
        if depth<35:
            try:stack.extend((c,depth+1) for c in reversed(item.GetChildren()))
            except Exception:pass

def value(control):
    try:
        result=control.GetValuePattern().Value
        if result:return result
    except Exception:pass
    try:return control.GetLegacyIAccessiblePattern().Value
    except Exception:return ''

def conversation_documents(controls):
    documents={}
    for control in controls:
        if control.ControlTypeName!='DocumentControl' or control.IsOffscreen:continue
        try:
            url=value(control)
            route=urlsplit(url).path
            if route.startswith('/c/'):
                cid=str(uuid.UUID(route[3:]))
                if exact_url(url,cid):documents[cid]=control
        except (TypeError,ValueError):continue
    return documents

def uia_client():
    from uiautomation.uiautomation import _AutomationClient
    return _AutomationClient.instance().IUIAutomation

def controls_of_type(root,types,limit):
    from uiautomation import Control,ControlType,PropertyId
    automation=uia_client()
    conditions=[automation.CreatePropertyCondition(PropertyId.ControlTypeProperty,getattr(ControlType,name)) for name in types]
    condition=conditions[0]
    for other in conditions[1:]:condition=automation.CreateOrCondition(condition,other)
    matches=root.Element.FindAll(4,condition)  # UIA TreeScope_Descendants
    if matches.Length>limit:raise RuntimeError('ambiguous-controls')
    return [Control.CreateControlFromElement(matches.GetElement(i)) for i in range(matches.Length)]

def document_controls(root):
    return controls_of_type(root,('DocumentControl',),32)

def app_document(root):
    documents=[]
    for control in document_controls(root):
        if not control.IsOffscreen:
            url=app_url(value(control))
            if url is not None:documents.append((control,url))
    return documents[0] if len(documents)==1 else None

def current_conversation(root):
    documents=conversation_documents(document_controls(root))
    return next(iter(documents)) if len(documents)==1 else None

def window_api():
    user=ctypes.WinDLL('user32',use_last_error=True)
    user.ShowWindowAsync.argtypes=[ctypes.c_void_p,ctypes.c_int]
    user.SetForegroundWindow.argtypes=[ctypes.c_void_p]
    user.GetForegroundWindow.restype=ctypes.c_void_p
    user.GetAncestor.argtypes=[ctypes.c_void_p,ctypes.c_uint]
    user.GetAncestor.restype=ctypes.c_void_p
    user.IsIconic.argtypes=[ctypes.c_void_p]
    user.IsWindowVisible.argtypes=[ctypes.c_void_p]
    return user

def restore_window(user,hwnd):
    if user.IsIconic(hwnd):
        user.ShowWindowAsync(hwnd,9)  # SW_RESTORE
    elif not user.IsWindowVisible(hwnd):
        user.ShowWindowAsync(hwnd,4)  # SW_SHOWNOACTIVATE
    deadline=time.monotonic()+1.5
    while time.monotonic()<deadline:
        if user.IsWindowVisible(hwnd) and not user.IsIconic(hwnd):return True
        time.sleep(.05)
    return False

def foreground_matches(user,hwnd,confirmed):
    # A dialog of the app in front of its main window is the app in front.
    def in_front():
        front=user.GetForegroundWindow()
        return bool(front) and (front==hwnd or user.GetAncestor(front,3)==hwnd)  # GA_ROOTOWNER
    return in_front() and user.IsWindowVisible(hwnd) and not user.IsIconic(hwnd) and confirmed() and in_front()

def bring_forward(user, hwnd):
    # Windows reports no foreground window for a moment while it changes.
    deadline = time.monotonic() + 1
    while not (original := user.GetForegroundWindow()) and time.monotonic() < deadline:
        time.sleep(.02)
    if foreground_matches(user, hwnd, lambda: True):
        return True
    user.SetForegroundWindow(hwnd)
    for _ in range(4):
        if foreground_matches(user, hwnd, lambda: True):
            return True
        time.sleep(.04)

    # The Bridge helper does not own the click delivered to the desktop pet.
    # Join the original foreground queue for the activation call only.
    if not original:
        return False
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, wintypes.LPDWORD]
    user.GetWindowThreadProcessId.restype = wintypes.DWORD
    user.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user.AttachThreadInput.restype = wintypes.BOOL
    user.BringWindowToTop.argtypes = [wintypes.HWND]
    user.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user.GetAsyncKeyState.restype = ctypes.c_short
    # The second press of a double click, or a slow release, is still down here.
    deadline = time.monotonic() + 1
    while any(user.GetAsyncKeyState(key) & 0x8000 for key in (1, 2, 4, 16, 17, 18, 91, 92)):
        if time.monotonic() >= deadline:
            return False
        time.sleep(.02)
    if user.GetForegroundWindow() != original:
        return foreground_matches(user, hwnd, lambda: True)
    foreground_thread = user.GetWindowThreadProcessId(original, None)
    current_thread = ctypes.WinDLL('kernel32').GetCurrentThreadId()
    if not foreground_thread or foreground_thread == current_thread:
        return False
    if not user.AttachThreadInput(current_thread, foreground_thread, True):
        return False
    try:
        if user.GetForegroundWindow() == original:
            user.BringWindowToTop(hwnd)
            user.SetForegroundWindow(hwnd)
    finally:
        user.AttachThreadInput(current_thread, foreground_thread, False)
    for _ in range(20):
        if foreground_matches(user, hwnd, lambda: True):
            return True
        if user.GetForegroundWindow() not in (original, hwnd, None, 0):
            return False
        time.sleep(.05)
    return False

def verify_foreground(user,hwnd,confirmed):
    bring_forward(user,hwnd)
    deadline=time.monotonic()+1.5
    while time.monotonic()<deadline:
        if foreground_matches(user,hwnd,confirmed):return True
        time.sleep(.05)
    return False

def app_window(auto,restore_hidden=False):
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.OpenProcess.argtypes=[ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong];kernel.OpenProcess.restype=ctypes.c_void_p
    kernel.QueryFullProcessImageNameW.argtypes=[ctypes.c_void_p,ctypes.c_ulong,ctypes.c_wchar_p,ctypes.POINTER(ctypes.c_ulong)]
    kernel.CloseHandle.argtypes=[ctypes.c_void_p]
    expected=(Path.home()/"AppData/Local/Programs/Antigravity/Antigravity.exe").resolve()
    checked={}
    def is_antigravity(pid):
        if pid in checked:return checked[pid]
        checked[pid]=False
        handle=kernel.OpenProcess(0x1000,False,pid)
        if not handle:return False
        try:
            buf=ctypes.create_unicode_buffer(32768);size=ctypes.c_ulong(len(buf))
            if kernel.QueryFullProcessImageNameW(handle,0,buf,ctypes.byref(size)):
                checked[pid]=Path(buf.value).resolve()==expected
        except (OSError,ValueError):pass
        finally:kernel.CloseHandle(handle)
        return checked[pid]

    # Bind UI Automation only after Windows identifies the exact top-level window.
    user=window_api()
    callback=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
    user.EnumWindows.argtypes=[callback,wintypes.LPARAM]
    user.GetWindow.argtypes=[wintypes.HWND,wintypes.UINT];user.GetWindow.restype=wintypes.HWND
    user.GetWindowThreadProcessId.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.DWORD)]
    handles=[]
    if restore_hidden:
        user.GetClassNameW.argtypes=[wintypes.HWND,wintypes.LPWSTR,ctypes.c_int]

    def desktop_frame(hwnd):
        # The localized title can omit "Antigravity". Match the application's
        # unowned Chromium frame and keep the uniqueness check below.
        window_class=ctypes.create_unicode_buffer(128)
        return (user.GetClassNameW(hwnd,window_class,len(window_class)) and
                window_class.value=='Chrome_WidgetWin_1')

    @callback
    def collect(hwnd,_):
        if user.GetWindow(hwnd,4):  # GW_OWNER
            return True
        if not restore_hidden and not user.IsWindowVisible(hwnd):
            return True
        if restore_hidden and not desktop_frame(hwnd):
            return True
        pid=wintypes.DWORD()
        if user.GetWindowThreadProcessId(hwnd,ctypes.byref(pid)) and is_antigravity(pid.value):
            handles.append((hwnd,pid.value))
        return True
    if user.EnumWindows(collect,0) and handles:
        if len(handles)==1:
            hwnd,pid=handles[0]
            control=auto.ControlFromHandle(hwnd)
            if control.NativeWindowHandle==hwnd and control.ProcessId==pid:return control
        raise RuntimeError('需要唯一的 Antigravity 主視窗；請先開啟 App 並關閉額外主視窗。')
    if restore_hidden:raise AppWindowUnavailable('Antigravity 主視窗尚未就緒。')

    matches=[]
    for c in auto.GetRootControl().GetChildren():
        try:
            if c.NativeWindowHandle and is_antigravity(c.ProcessId):matches.append(c)
        except Exception:continue
    if not matches:raise AppWindowUnavailable('Antigravity 主視窗尚未就緒。')
    if len(matches)!=1:raise RuntimeError('需要唯一的 Antigravity 主視窗；請先開啟 App 並關閉額外主視窗。')
    return matches[0]

def ready_app_window(auto):
    def lookup():
        try:return app_window(auto)
        except AppWindowUnavailable:return None
    root=wait_for(lookup,5)
    if not root:raise AppWindowUnavailable('Antigravity 主視窗尚未就緒。')
    return root

DISPLAY_OPTIONS=('Display Options','顯示選項','显示选项','Filter and Sort','筛选与排序')
ARCHIVED_ONLY=('Archived Only','僅已歸檔','仅已归档')
HISTORY_ENTRY=('Conversation History','历史对话')
HISTORY_SEARCH=('Search conversations...','搜索对话...')
GO_BACK=('Go Back','后退')
NEW_CONVERSATION=('新增對話','新對話','新对话','新建对话','New Conversation','New conversation','New chat')
MESSAGE_INPUT=('Message input','訊息輸入','消息输入','消息输入框')

def wait_for(read,seconds):
    deadline=time.monotonic()+seconds
    while True:
        result=read()
        if result or time.monotonic()>=deadline:return result
        time.sleep(.08)

def conversation_link(root,cid,origin=None):
    links=[]
    for control in controls_of_type(root,('HyperlinkControl',),1000):
        url=app_url(value(control))
        if url is not None and url.path=='/c/'+cid and (origin is None or url.netloc==origin):
            links.append(control)
    if len(links)>1:raise RuntimeError('ambiguous-conversation-links')
    return links[0] if links else None

def named_control(root,kind,names,limit,include_offscreen=False):
    matches=[c for c in controls_of_type(root,(kind,),limit) if c.Name in names and (include_offscreen or not c.IsOffscreen)]
    if len(matches)>1:raise RuntimeError('ambiguous-sidebar-controls')
    return matches[0] if matches else None

def scroll_ancestor(item):
    from uiautomation import PatternId
    while item is not None and item.ControlTypeName not in ('DocumentControl','WindowControl'):
        pattern=item.GetPattern(PatternId.ScrollPattern)
        if pattern is not None and pattern.VerticallyScrollable:return item,pattern
        item=item.GetParentControl()
    return None,None

def sidebar_scroller(root):
    return scroll_ancestor(named_control(root,'ButtonControl',DISPLAY_OPTIONS,1000,include_offscreen=True))

def set_sidebar_position(pattern,position):
    def at_position():return abs(pattern.VerticalScrollPercent-position)<.25
    if at_position():return
    pattern.SetScrollPercent(pattern.NoScrollValue,position,0)
    if not wait_for(at_position,.35):raise RuntimeError('sidebar-scroll-unconfirmed')

@contextmanager
def preserve_sidebar_position(root):
    container,pattern=sidebar_scroller(root)
    original=pattern.VerticalScrollPercent if pattern is not None else None
    try:
        yield container,pattern
    finally:
        if original is not None:set_sidebar_position(pattern,original)

def scan_list(pattern,find_match,deadline,from_top=True):
    from uiautomation import ScrollAmount
    if pattern is None:return wait_for(find_match,.18)
    if from_top:set_sidebar_position(pattern,0)
    # The renderer mounts only the current viewport and its overscan rows.
    while True:
        target=wait_for(find_match,.18)
        if target is not None:return target
        position=pattern.VerticalScrollPercent
        if position>=99.99 or time.monotonic()>=deadline:break
        pattern.Scroll(ScrollAmount.NoAmount,ScrollAmount.LargeIncrement,0)
        if not wait_for(lambda:pattern.VerticalScrollPercent>position,.3):break
    return None

def project_header(scope,project_id):
    from uiautomation import ExpandCollapseState

    def matches_project(link):
        try:
            url=urlsplit(value(link))
            return (url.scheme=='https' and url.hostname in ('127.0.0.1','localhost')
                    and url.path=='/' and parse_qs(url.query).get('project')==[project_id])
        except (TypeError,ValueError):return False

    links=[link for link in controls_of_type(scope,('HyperlinkControl',),1000) if matches_project(link)]
    if len(links)!=1:return None
    # The new-chat link sits inside the row's action group. That group also
    # contains a menu button with an expand pattern. The project heading is
    # the direct sibling of the action group.
    actions=links[0].GetParentControl()
    if actions is None or actions.ControlTypeName!='GroupControl':return None
    row=actions.GetParentControl()
    if row is None or row.ControlTypeName!='GroupControl':return None
    children=row.GetChildren()
    headings=[child for child in children if child.ControlTypeName=='ButtonControl']
    if len(children)!=2 or len(headings)!=1:return None
    heading=headings[0]
    properties=(heading.AriaProperties or '').split(';')
    if not heading.IsEnabled or any(p.startswith('haspopup=') and p!='haspopup=false' for p in properties):return None
    pattern=heading.GetExpandCollapsePattern()
    if pattern is None:return None
    state=pattern.ExpandCollapseState
    if state not in (ExpandCollapseState.Expanded,ExpandCollapseState.Collapsed):return None
    return heading,state==ExpandCollapseState.Expanded

@contextmanager
def expanded_project(scope,project_id,header):
    def current_header():
        return project_header(scope,project_id)

    def at_state(expanded):
        current=current_header()
        return current is not None and current[1]==expanded

    try:
        header.GetExpandCollapsePattern().Expand(0)
        if not wait_for(lambda:at_state(True),.45):raise NavigationResultUnknown()
        yield
    finally:
        try:
            # Selecting an item remounts the project row before its restored state is observable.
            current=wait_for(current_header,2)
            if current is None:raise NavigationResultUnknown()
            if current[1]:current[0].GetExpandCollapsePattern().Collapse(0)
            if not wait_for(lambda:at_state(False),2):raise NavigationResultUnknown()
        except Exception as exc:
            raise NavigationResultUnknown() from exc

def invoke_sidebar_target(root,cid,project_id,open_target):
    with preserve_sidebar_position(root) as (container,pattern):
        scope=container if container is not None else root

        def find_match():
            link=conversation_link(scope,cid)
            if link is not None:return link,None
            project=project_header(scope,project_id) if project_id else None
            if project is not None and not project[1] and not project[0].IsOffscreen:return None,project[0]
            return None

        deadline=time.monotonic()+2
        found=wait_for(find_match,.3) or scan_list(pattern,find_match,deadline)
        if found is None:return False
        link,header=found
        if header is not None:
            with expanded_project(scope,project_id,header),preserve_sidebar_position(root) as (_,opened_pattern):
                # Expansion can create a scrollbar on a previously short list.
                link=scan_list(opened_pattern,lambda:conversation_link(scope,cid),deadline,from_top=False)
                if link is None:return False
                open_target(link)
        else:
            open_target(link)
        return True

@contextmanager
def alternate_sidebar(root):
    from uiautomation import ExpandCollapseState,ToggleState
    trigger=named_control(root,'ButtonControl',DISPLAY_OPTIONS,1000)
    menu=trigger.GetExpandCollapsePattern() if trigger is not None else None
    if menu is None or menu.ExpandCollapseState!=ExpandCollapseState.Collapsed:
        raise RuntimeError('sidebar-menu-unavailable')

    def set_menu(state,action):
        if menu.ExpandCollapseState!=state:action(0)
        if not wait_for(lambda:menu.ExpandCollapseState==state,.6):
            raise RuntimeError('sidebar-menu-unconfirmed')

    def toggle_pattern():
        popup=named_control(root,'MenuControl',DISPLAY_OPTIONS,32)
        if popup is None:return None
        checkbox=named_control(popup,'CheckBoxControl',ARCHIVED_ONLY,24)
        return checkbox.GetTogglePattern() if checkbox is not None else None

    def open_menu():
        set_menu(ExpandCollapseState.Expanded,menu.Expand)
        option=wait_for(toggle_pattern,.6)
        if option is None or option.ToggleState not in (ToggleState.On,ToggleState.Off):
            raise RuntimeError('sidebar-archive-filter-unavailable')
        return option

    def set_mode(option,state):
        if option.ToggleState!=state:option.Toggle(0)
        if not wait_for(lambda:option.ToggleState==state,.6):
            raise RuntimeError('sidebar-archive-filter-unconfirmed')

    original=None
    try:
        option=open_menu()
        original=option.ToggleState
        set_mode(option,ToggleState.Off if original==ToggleState.On else ToggleState.On)
        set_menu(ExpandCollapseState.Collapsed,menu.Collapse)
        yield
    finally:
        try:
            if original is not None:set_mode(open_menu(),original)
        finally:
            set_menu(ExpandCollapseState.Collapsed,menu.Collapse)

def invoke_once(control):
    pattern=control.GetInvokePattern()
    if pattern is not None:pattern.Invoke(0)
    else:control.GetLegacyIAccessiblePattern().DoDefaultAction(0)

def document_at(root,url):
    current=app_document(root)
    return current[0] if current is not None and current[1]==url else None

def invoke_history_target(root,cid,open_target,original):
    document,original_url=original
    already_in_history=original_url.path=='/history'
    history_url=original_url
    if not already_in_history:
        # Only follow the installed app's native history entry and require its
        # native Back control before making a temporary route change.
        if named_control(root,'ButtonControl',GO_BACK,1000) is None:return False
        entries=[]
        for link in controls_of_type(document,('HyperlinkControl',),1000):
            url=app_url(value(link))
            if url is not None and url.netloc==original_url.netloc and url.path=='/history' and link.Name in HISTORY_ENTRY:
                entries.append((link,url))
        if len(entries)!=1 or document_at(root,original_url) is None:return False
        entry,history_url=entries[0]
        try:
            invoke_once(entry)
            document=wait_for(lambda:document_at(root,history_url),1.2)
        except Exception as exc:raise NavigationResultUnknown() from exc
        if document is None:raise NavigationResultUnknown()

    activating=False
    pattern=None
    position=None
    try:
        search=wait_for(lambda:named_control(document,'EditControl',HISTORY_SEARCH,128),.35)
        if search is None:return False
        container,pattern=scroll_ancestor(search)
        if pattern is not None:position=pattern.VerticalScrollPercent
        scope=container if container is not None else document
        def find_target():return conversation_link(scope,cid,history_url.netloc)
        target=find_target() or scan_list(pattern,find_target,time.monotonic()+7)
        if target is None:return False
        if document_at(root,history_url) is None:raise NavigationResultUnknown()
        activating=True
        open_target(target)
        return True
    finally:
        if not activating:
            try:
                current=document_at(root,history_url)
                if current is None:raise NavigationResultUnknown()
                if already_in_history:
                    if position is not None:set_sidebar_position(pattern,position)
                else:
                    back=named_control(root,'ButtonControl',GO_BACK,1000)
                    if back is None or not back.IsEnabled:raise NavigationResultUnknown()
                    invoke_once(back)
                    if not wait_for(lambda:document_at(root,original_url),1.2):raise NavigationResultUnknown()
            except Exception as exc:raise NavigationResultUnknown() from exc

def confirm_destination(user,hwnd,confirmed):
    deadline=time.monotonic()+4
    while time.monotonic()<deadline:
        if confirmed():return verify_foreground(user,hwnd,confirmed)
        time.sleep(.15)
    return False

def go(root,user,cid,project_id=None,allow_history=False):
    hwnd=root.NativeWindowHandle
    confirmed=lambda:current_conversation(root)==cid
    current_cid=current_conversation(root)
    if current_cid==cid:
        try:
            if verify_foreground(user,hwnd,confirmed):return 'already-open'
        except Exception as exc:raise NavigationResultUnknown() from exc
        raise NavigationResultUnknown()

    # Activate the exact navigation target before requesting the foreground.
    # A denied foreground request must not block native UIA Invoke.
    invoked=False
    try:
        def open_target(link):
            nonlocal invoked
            if not exact_url(value(link),cid):raise NavigationResultUnknown()
            invoked=True
            invoke_once(link)

        original=app_document(root) if allow_history and current_cid is None else None
        if original is not None and original[1].path=='/history':
            invoke_history_target(root,cid,open_target,original)
        else:
            target=conversation_link(root,cid)
            if target is not None:open_target(target)
            if not invoked:invoke_sidebar_target(root,cid,project_id,open_target)
            if not invoked and named_control(root,'ButtonControl',DISPLAY_OPTIONS,1000) is not None:
                with preserve_sidebar_position(root),alternate_sidebar(root):
                    invoke_sidebar_target(root,cid,project_id,open_target)
            if not invoked and allow_history:
                original=app_document(root)
                if original is not None:invoke_history_target(root,cid,open_target,original)
        if not invoked:raise RuntimeError('navigation-target-unavailable')
        if confirm_destination(user,hwnd,confirmed):return 'opened'
    except Exception as exc:
        if invoked:raise NavigationResultUnknown() from exc
        raise
    raise NavigationResultUnknown()

def new_conversation(root,user):
    items=list(walk(root))
    document=app_document(root)
    def native_link(control):
        # Conversation content can hold a link with the same name. Only the
        # App's own root address is the native entry.
        url=app_url(value(control))
        return url is not None and url.path=='/' and (document is None or url.netloc==document[1].netloc)
    candidates=[c for c in items if c.ControlTypeName=='HyperlinkControl' and c.Name in NEW_CONVERSATION and native_link(c)]
    if not candidates:candidates=[c for c in items if c.ControlTypeName=='ButtonControl' and c.Name in NEW_CONVERSATION]
    if len(candidates)!=1:raise RuntimeError('找不到唯一的原生新對話入口，未猜選。')
    def blank_composer():
        docs=[c for c in document_controls(root) if not c.IsOffscreen]
        # A visible blank composer plus a non-conversation route is required.
        boxes=[c for c in controls_of_type(root,('EditControl','ComboBoxControl'),128) if not c.IsOffscreen and c.Name in MESSAGE_INPUT and not value(c).strip()]
        return bool(boxes) and any((u:=urlsplit(value(doc))).scheme=='https' and u.hostname in ('127.0.0.1','localhost') and not u.path.startswith('/c/') for doc in docs) and not conversation_documents(docs)
    hwnd=root.NativeWindowHandle
    try:
        invoke_once(candidates[0])
        if confirm_destination(user,hwnd,blank_composer):return 'new-conversation-opened'
    except Exception as exc:raise NavigationResultUnknown() from exc
    raise NavigationResultUnknown()

if __name__=='__main__':
    try:
        import uiautomation as auto
        target=sys.argv[1]
        cid=None if target=='--new' else str(uuid.UUID(target))
        options=sys.argv[2:]
        allow_history='--history' in options
        project_ids=[option for option in options if option!='--history']
        project_id=str(uuid.UUID(project_ids[0])) if cid and project_ids else None
        root=ready_app_window(auto);user=window_api()
        if not restore_window(user,root.NativeWindowHandle):raise RuntimeError('window-not-ready')
        status=go(root,user,cid,project_id,allow_history) if cid else new_conversation(root,user)
        print(json.dumps({'ok':True,'status':status,'observedAt':time.time_ns()//1_000_000},ensure_ascii=False))
    except NavigationResultUnknown:
        print(json.dumps({'ok':False,'code':'navigation-result-unknown'}));sys.exit(1)
    except Exception:
        print(json.dumps({'ok':False,'code':'navigation-target-unavailable'}));sys.exit(1)

import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {QuestionView} from './bridge';
import {activitySignature,expandTarget,hasNewQuestion,listVisibleActivities,newWheelGesture,pruneDismissed,questionKeys,replyTarget,rowsKey,stepWheel,withDraft,type WheelGesture} from './card-logic';
import {Icon} from './icons';
import {NoticeList,StatusIcon,useSwipeDismiss} from './notice-list';

const run=(op:string,p?:unknown)=>window.pet.invoke(op,p);
const round2=(v:number)=>Math.round(v*100)/100;

export interface ActivityItem {
  cid:string;
  status:string;
  title:string;
  count?:number;
  tool?:string;
  caption?:string;
  question?:QuestionView;
  answering?:boolean;
  opening?:boolean;
}

interface GlassRect {
  id:string;
  x:number;
  y:number;
  width:number;
  height:number;
  radius:number;
}

const labels:Record<string,string>={
  idle:'待命',
  thinking:'思考中',
  working:'工作中',
  waiting:'需要處理',
  done:'完成',
  error:'錯誤',
  unknown:'狀態待確認',
  dragging:'拖曳',
  wave:'揮手',
  celebrate:'慶祝',
  stretch:'伸懶腰',
  look:'張望',
};

const permissionSubmitting='正在核准永久授權…';
const permissionApproved='已永久允許';
const permissionChanged='此權限提示已變更，請查看原對話';
const permissionUnknown='核准結果待確認，請在 Antigravity 查看';
const permissionFailed='永久授權未完成，請查看原對話';

const SNAP_SYNC_MS=300;
const LAYOUT_RETRY_MS=1000;

function permissionOptionClass(option:{id:string;text:string}):string|undefined{
  if(option.text==='拒絕'||option.id==='deny'||option.id==='reject')return 'perm-btn-deny';
  if(option.text==='僅允許這次'||option.id==='allow-once'||option.id==='allow')return 'perm-btn-allow';
  if(option.text==='永遠允許'||option.id==='allow-always')return 'perm-btn-always';
  return undefined;
}

function sameGlassRects(a:GlassRect[],b:GlassRect[]):boolean{
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++){
    const x=a[i],y=b[i];
    if(x.id!==y.id||Math.abs(x.x-y.x)>0.05||Math.abs(x.y-y.y)>0.05||
      Math.abs(x.width-y.width)>0.05||Math.abs(x.height-y.height)>0.05||Math.abs(x.radius-y.radius)>0.05){
      return false;
    }
  }
  return true;
}

interface CardLayoutState {
  visible:boolean;
  width:number;
  height:number;
  radius:number;
}

export interface CardViewProps {
  data:any;
  onError:(e:any)=>void;
  error?:string;
  clear?:()=>void;
}

interface ExpandedActivityRowProps {
  item:ActivityItem;
  busy:boolean;
  reduced:boolean;
  replyOpen:boolean;
  onOpenReply:(cid:string)=>void;
  onCloseReply:()=>void;
  onDismiss:(item:ActivityItem)=>void;
  onNavigate:(cid:string)=>void;
  onSyncGlass:()=>void;
  replyForm?:React.ReactNode;
}

function ExpandedActivityRow({
  item,busy,reduced,replyOpen,onOpenReply,onCloseReply,onDismiss,onNavigate,onSyncGlass,replyForm,
}:ExpandedActivityRowProps){
  const isLoading=['thinking','working'].includes(item.status);
  const caption=item.answering?'正在提交回答…'
    :item.opening?'正在開啟對話…'
    :item.question?item.question.question||'需要處理'
    :item.tool??item.caption??labels[item.status]??'';
  const swipe=useSwipeDismiss({
    enabled:!replyOpen&&!item.question,
    reduced,
    onDismiss:()=>onDismiss(item),
  });

  useEffect(()=>{
    onSyncGlass();
  },[swipe.offset,swipe.exiting,onSyncGlass]);

  return <article
    className="activity-card activity-expanded-card card codex-glass glass"
    data-loading={isLoading?'true':undefined}
    data-glass-id={swipe.exiting?undefined:`activity-row-${item.cid}`}
    data-glass-radius="18"
    data-swiping={swipe.swiping?'true':undefined}
    data-dismissing={swipe.exiting?'true':undefined}
    style={swipe.style}
    {...swipe.handlers}>
    {!item.question&&<button
      type="button"
      className="activity-dismiss-float"
      aria-label="忽略此活動提示"
      data-tip="忽略"
      data-tip-pos="right"
      onClick={()=>onDismiss(item)}>
      <Icon name="close" size={11} strokeWidth={1.85}/>
    </button>}
    <div className="activity-row-body">
      <button
        type="button"
        className="activity-open"
        aria-label={`開啟對話：${item.title}`}
        aria-busy={item.opening}
        disabled={busy}
        onClick={()=>onNavigate(item.cid)}>
        <StatusIcon status={item.status}/>
        <div className="card-copy" data-loading={isLoading?'true':undefined}>
          <strong>{item.title}</strong>
          <span role="status">{caption}</span>
        </div>
      </button>
      <div className="activity-actions">
        {!item.question&&<button
          type="button"
          aria-label={replyOpen?'關閉追問輸入框':'追問回覆'}
          data-tip={replyOpen?'關閉':'追問'}
          data-tip-pos="left"
          aria-expanded={replyOpen}
          onClick={()=>{
            if(replyOpen)onCloseReply();
            else onOpenReply(item.cid);
          }}>
          <Icon name="reply" size={14}/>
        </button>}
        <button
          type="button"
          aria-label="前往對話"
          data-tip="開啟對話"
          data-tip-pos="left"
          disabled={busy}
          onClick={()=>onNavigate(item.cid)}>
          <Icon name="arrow" size={14}/>
        </button>
      </div>
    </div>
    {replyOpen&&replyForm}
  </article>;
}

export function CardView({data,onError,error,clear}:CardViewProps){
  const rootRef=useRef<HTMLDivElement>(null);
  const menuRef=useRef<HTMLDivElement>(null);
  const replyInputRef=useRef<HTMLTextAreaElement>(null);
  const lastLayout=useRef<CardLayoutState|undefined>(undefined);
  const lastFocusable=useRef<boolean|undefined>(undefined);
  const lastGlassRects=useRef<GlassRect[]|undefined>(undefined);
  const menuOpenedAt=useRef<number>(0);
  const wasMenuOpen=useRef<boolean>(false);
  const glassRaf=useRef<number>(0);
  const snapRaf=useRef<number>(0);
  const listScrollTop=useRef(0);
  const wheelState=useRef<WheelGesture>(newWheelGesture());
  const composing=useRef(false);
  const layoutRetry=useRef<number|undefined>(undefined);
  const [layoutAttempt,setLayoutAttempt]=useState(0);

  const [permissionFeedback,setPermissionFeedback]=useState<{id:string;cid:string;text:string}>();
  const [copiedCmd,setCopiedCmd]=useState(false);
  const [replyCid,setReplyCid]=useState<string|null>(null);
  const [replyDrafts,setReplyDrafts]=useState<Record<string,string>>({});
  const [replySending,setReplySending]=useState(false);
  const [replyError,setReplyError]=useState('');
  const [dismissed,setDismissed]=useState<Record<string,string>>({});
  // While expanded, the questions that were already pending when the user opened the list.
  const [stackExpanded,setStackExpanded]=useState<string[]|null>(null);

  const copyTimer=useRef<number|undefined>(undefined);
  const menuOpen=Boolean(data.menuOpen??data.contextMenu);
  const notificationsOpen=Boolean(data.notificationsOpen??data.noticeExpanded);
  const compactBar=Boolean(data.state?.settings?.mini??data.compactBar);
  const reduced=Boolean(data.state?.settings?.reducedMotion||matchMedia('(prefers-reduced-motion: reduce)').matches);
  const notices=data.state?.settings?.notifications===false?[]:(data.state?.notices??[]);
  const noticeCount=data.state?.settings?.notifications===false?0:(data.noticeCount??notices.length);
  const showNotices=!data.miniOpen&&!menuOpen&&notificationsOpen&&notices.length>0;

  const rawActivities:ActivityItem[]=useMemo(()=>{
    if(Array.isArray(data.activities)&&data.activities.length>0)return data.activities;
    return data.activity?[data.activity]:[];
  },[data.activities,data.activity]);

  const visibleActivities=useMemo(()=>{
    if(data.miniOpen||menuOpen||rawActivities.length===0)return [] as ActivityItem[];
    return listVisibleActivities(rawActivities,dismissed);
  },[data.miniOpen,menuOpen,rawActivities,dismissed]);
  const latestActivities=useRef(rawActivities);
  latestActivities.current=rawActivities;

  useEffect(()=>{
    setDismissed(prev=>pruneDismissed(prev,rawActivities));
  },[rawActivities]);

  const canListActivities=!data.miniOpen&&!menuOpen&&!showNotices&&visibleActivities.length>1&&
    !(stackExpanded&&hasNewQuestion(visibleActivities,stackExpanded));
  const isExpandedActivityStack=canListActivities&&stackExpanded!==null;

  // Keep the replied-to conversation in front so new events never unmount the text box.
  const replyItem=replyTarget(visibleActivities,replyCid,isExpandedActivityStack);
  const replyOpen=Boolean(replyItem);
  const openReplyCid=useRef<string|undefined>(undefined);
  openReplyCid.current=replyItem?.cid;
  const replyText=replyCid?replyDrafts[replyCid]??'':'';

  const activity=replyItem??visibleActivities[0];
  const question=activity?.question;
  const isPermission=Boolean(question);
  const isLoading=Boolean(activity&&!isPermission&&['thinking','working'].includes(activity.status));

  // Count total unique stacked items (active tasks + unread notices not already in visibleActivities).
  const totalStackCount=useMemo(()=>{
    const seen=new Set(visibleActivities.map(item=>item.cid));
    let count=visibleActivities.length;
    for(const notice of notices){
      if(!seen.has(notice.cid)){
        seen.add(notice.cid);
        count++;
      }
    }
    return count;
  },[visibleActivities,notices]);

  // Collapse local activity stack automatically if <= 1 activity, a new question arrives or switching to menu/mini/notices.
  useEffect(()=>{
    if(!canListActivities)setStackExpanded(null);
  },[canListActivities]);

  // A freshly mounted list starts at the top without emitting a scroll event.
  useEffect(()=>{
    listScrollTop.current=0;
    wheelState.current=newWheelGesture();
  },[showNotices,isExpandedActivityStack]);

  // Close inline reply (keeping its draft) if the target activity disappears, a question arrives or switching to menu/mini.
  useEffect(()=>{
    if(!replyOpen){
      setReplyCid(null);
      setReplyError('');
    }
  },[replyOpen,replyCid]);

  // Keep cardWin focusability strictly synchronized with interactive states.
  const needsFocus=!data.miniOpen&&(menuOpen||replyOpen);
  useEffect(()=>{
    if(lastFocusable.current===needsFocus)return;
    lastFocusable.current=needsFocus;
    void run('card-focus',{focusable:needsFocus}).catch(()=>{});
  },[needsFocus]);

  const reportGlassRects=useCallback((rects:GlassRect[])=>{
    if(document.documentElement.dataset.material!=='dcomp')return;
    if(lastGlassRects.current&&sameGlassRects(lastGlassRects.current,rects))return;
    lastGlassRects.current=rects;
    void run('glass-rects',{rects}).catch(()=>{});
  },[]);

  useEffect(()=>()=>{
    clearTimeout(copyTimer.current);
    clearTimeout(layoutRetry.current);
    cancelAnimationFrame(glassRaf.current);
    cancelAnimationFrame(snapRaf.current);
    reportGlassRects([]);
    if(lastFocusable.current){
      lastFocusable.current=false;
      void run('card-focus',{focusable:false}).catch(()=>{});
    }
  },[reportGlassRects]);

  // Track exact menu open timestamp (250ms blur guard) and force fresh card-layout when opening.
  useLayoutEffect(()=>{
    if(menuOpen&&!wasMenuOpen.current){
      menuOpenedAt.current=performance.now();
      lastLayout.current=undefined;
    }
    wasMenuOpen.current=menuOpen;
  },[menuOpen]);

  // Close context menu or inline reply when clicking outside cardWin.
  useEffect(()=>{
    return window.pet.on('outside',()=>{
      if(menuOpen){
        if(performance.now()-menuOpenedAt.current<250)return;
        void run('menu-close').catch(onError);
      }else if(replyOpen){
        setReplyCid(null);
        setReplyError('');
      }
    });
  },[menuOpen,replyOpen,onError]);

  // Menu keyboard navigation (ArrowUp/ArrowDown/Home/End/Escape).
  useEffect(()=>{
    if(!menuOpen)return;
    const focusFirst=()=>{
      if(menuRef.current?.contains(document.activeElement))return;
      const first=menuRef.current?.querySelector<HTMLButtonElement>('.menu-item');
      first?.focus({preventScroll:true});
    };
    const frame=requestAnimationFrame(focusFirst);
    const keydown=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){
        e.preventDefault();
        void run('menu-close').catch(onError);
        return;
      }
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
      const items=Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('.menu-item')??[]);
      if(!items.length)return;
      e.preventDefault();
      const index=items.indexOf(document.activeElement as HTMLButtonElement);
      const next=e.key==='Home'?0:e.key==='End'?items.length-1:(index+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;
      items[next]?.focus();
    };
    window.addEventListener('keydown',keydown);
    window.addEventListener('focus',focusFirst);
    return ()=>{
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown',keydown);
      window.removeEventListener('focus',focusFirst);
    };
  },[menuOpen,onError]);

  // Focus inline reply textarea as soon as it opens (and when cardWin receives OS focus).
  useEffect(()=>{
    if(!replyOpen)return;
    const focusInput=()=>{
      replyInputRef.current?.focus({preventScroll:true});
    };
    const frame=requestAnimationFrame(()=>{
      focusInput();
      const input=replyInputRef.current;
      input?.setSelectionRange(input.value.length,input.value.length);
    });
    window.addEventListener('focus',focusInput);
    return ()=>{
      composing.current=false;
      cancelAnimationFrame(frame);
      window.removeEventListener('focus',focusInput);
    };
  },[replyOpen,replyCid,isExpandedActivityStack]);

  // Clear temporary permission feedback after 4.5s.
  useEffect(()=>{
    if(!permissionFeedback||permissionFeedback.text===permissionSubmitting)return;
    const timer=window.setTimeout(()=>setPermissionFeedback(undefined),4500);
    return ()=>clearTimeout(timer);
  },[permissionFeedback]);

  const feedback=permissionFeedback&&activity&&permissionFeedback.cid===activity.cid&&
    (!activity.question||activity.question.id===permissionFeedback.id)?permissionFeedback.text:undefined;

  const activeCaption=feedback??(
    activity?.answering?'正在提交回答…'
    :activity?.opening?'正在開啟對話…'
    :question?.question??(activity?.question?'需要處理':activity?.tool??activity?.caption??labels[activity?.status??'']??'')
  );

  const handleDismissItem=useCallback((item:ActivityItem)=>{
    // A swipe commits before its exit ends; the item may have changed or gained a question since.
    const current=latestActivities.current.find(row=>row.cid===item.cid)??item;
    if(current.question)return;
    const sig=activitySignature(current);
    setDismissed(prev=>({...prev,[item.cid]:sig}));
    setReplyCid(cid=>cid===item.cid?null:cid);
    setReplyDrafts(prev=>withDraft(prev,item.cid,''));
    setReplyError('');
    void run('dismiss-activity',{cid:item.cid}).catch(()=>{});
  },[]);

  const handleDismissFront=useCallback(()=>{
    if(!activity||activity.question)return;
    handleDismissItem(activity);
  },[activity,handleDismissItem]);

  const activitySwipe=useSwipeDismiss({
    enabled:Boolean(activity&&!isPermission&&!replyOpen&&!isExpandedActivityStack),
    reduced,
    resetKey:`${activity?.cid??''}|${question?.id??''}`,
    onDismiss:handleDismissFront,
  });

  const handleSelectOption=async(q:QuestionView,optionId:string)=>{
    const payload={cid:q.cid,id:q.id,optionId};
    if(q.permissionTarget===undefined||optionId!=='allow-always'){
      void run('answer-activity',payload).catch(onError);
      return;
    }
    const update=(text:string)=>setPermissionFeedback({cid:q.cid,id:q.id,text});
    update(permissionSubmitting);
    try{
      const result=await run('answer-activity',payload);
      update(
        result?.status==='confirmed'?permissionApproved
        :result?.status==='unknown'?permissionUnknown
        :!result||result.code==='permission-changed'?permissionChanged
        :permissionFailed
      );
    }catch{
      update(permissionFailed);
    }
  };

  const handleCopyCommand=async(text:string)=>{
    try{
      await run('copy-text',{text});
      setCopiedCmd(true);
      clearTimeout(copyTimer.current);
      copyTimer.current=window.setTimeout(()=>setCopiedCmd(false),1800);
    }catch(err){
      onError(err);
    }
  };

  const handleCloseReply=useCallback(()=>{
    const cid=openReplyCid.current;
    if(cid)setReplyDrafts(prev=>withDraft(prev,cid,''));
    setReplyCid(null);
    setReplyError('');
  },[]);

  const handleOpenReply=useCallback((cid:string)=>{
    setReplyError('');
    setReplyCid(cid);
  },[]);

  const handleSubmitReply=async(targetCid:string)=>{
    if(!targetCid||replySending)return;
    const text=replyText.trim();
    if(!text)return;
    setReplySending(true);
    setReplyError('');
    // The form may close, or reopen for another conversation, before the result arrives.
    const fail=(message:string)=>{
      if(openReplyCid.current===targetCid)setReplyError(message);
      else onError(Error(message));
    };
    try{
      const result=await run('inline-reply',{conversationId:targetCid,text});
      if(result?.ok||result?.fallbackMini){
        setReplyDrafts(prev=>withDraft(prev,targetCid,''));
        setReplyCid(current=>current===targetCid?null:current);
      }else{
        fail(typeof result?.error==='string'&&result.error?result.error:'無法送出追問');
      }
    }catch(err:any){
      fail(err?.message||'無法送出追問');
    }finally{
      setReplySending(false);
    }
  };

  const handleToggleCompact=async()=>{
    try{
      await run('configure',{compactBar:!compactBar});
      await run('menu-close');
    }catch(err){
      onError(err);
    }
  };

  const handleNavigateActivity=useCallback((cid:string)=>{
    void run('navigate-activity',{cid}).catch(onError);
  },[onError]);

  const handleExpandStack=useCallback(()=>{
    const target=expandTarget(visibleActivities.length,noticeCount);
    if(target==='activities')setStackExpanded(questionKeys(visibleActivities));
    else if(target==='notices')void run('toggle-notifications',{open:true}).catch(onError);
  },[noticeCount,visibleActivities,onError]);

  // Codex wheel gesture: accumulate >=32px within 180ms to expand/collapse the stack.
  const handleWheel=(e:React.WheelEvent<HTMLDivElement>)=>{
    if(menuOpen||data.miniOpen||!e.deltaY)return;
    const canExpand=noticeCount>0||visibleActivities.length>1;
    if(!canExpand&&!notificationsOpen&&!stackExpanded)return;
    if(e.target instanceof Element&&e.target.closest('.activity-permission-command,.activity-inline-reply'))return;
    const step=stepWheel(wheelState.current,e.deltaY,performance.now(),notificationsOpen||stackExpanded!==null,listScrollTop.current);
    if(step==='expand'){
      handleExpandStack();
    }else if(step==='collapse'){
      if(notificationsOpen)void run('toggle-notifications',{open:false}).catch(onError);
      if(stackExpanded)setStackExpanded(null);
    }
  };

  const visible=!data.miniOpen&&(menuOpen||Boolean(activity)||showNotices||Boolean(error));
  const isAcrylic=document.documentElement.dataset.material==='acrylic';
  const outerPadX=isAcrylic?0:20; // 10px left + 10px right transparent shadow room under dcomp/css
  const targetWidth=(menuOpen?(isAcrylic?192:188):330)+outerPadX;
  const radius=!visible?0:menuOpen?16:(showNotices||isExpandedActivityStack)?18:32;

  const syncGlassRects=useCallback(()=>{
    if(document.documentElement.dataset.material!=='dcomp')return;
    const root=rootRef.current;
    if(!visible||!root){
      reportGlassRects([]);
      return;
    }
    const boundW=Math.max(innerWidth,lastLayout.current?.visible?lastLayout.current.width:0);
    const boundH=Math.max(innerHeight,lastLayout.current?.visible?lastLayout.current.height:0);
    const scrollBox=root.querySelector<HTMLElement>('.notice-sheet-list,.activity-expanded-list');
    const clipRect=scrollBox?scrollBox.getBoundingClientRect():null;
    const rects:GlassRect[]=[];
    let pastClip=false;
    for(const node of root.querySelectorAll<HTMLElement>('[data-glass-id]')){
      const id=node.getAttribute('data-glass-id');
      if(!id||node.dataset.dismissing==='true')continue;
      const inList=Boolean(scrollBox?.contains(node));
      if(inList&&pastClip)continue;
      const raw=node.getBoundingClientRect();
      if(inList&&clipRect&&raw.top>=clipRect.bottom){
        pastClip=true;
        continue;
      }
      if(raw.width<=2||raw.height<=2)continue;
      let left=Math.max(0,raw.left);
      let top=Math.max(0,raw.top);
      let right=Math.min(boundW,raw.right);
      let bottom=Math.min(boundH,raw.bottom);
      if(clipRect&&inList){
        left=Math.max(left,clipRect.left);
        top=Math.max(top,clipRect.top);
        right=Math.min(right,clipRect.right);
        bottom=Math.min(bottom,clipRect.bottom);
      }
      const width=right-left;
      const height=bottom-top;
      if(width<=4||height<=4)continue;
      const rawRadius=Number(node.getAttribute('data-glass-radius')||'18')||18;
      const r=round2(Math.max(0,Math.min(rawRadius,width/2,height/2)));
      rects.push({id,x:round2(left),y:round2(top),width:round2(width),height:round2(height),radius:r});
    }
    reportGlassRects(rects);
  },[visible,reportGlassRects]);

  const scheduleGlassSync=useCallback(()=>{
    if(document.documentElement.dataset.material!=='dcomp')return;
    cancelAnimationFrame(glassRaf.current);
    glassRaf.current=requestAnimationFrame(syncGlassRects);
  },[syncGlassRects]);

  // The snap-back moves the card for 240ms, so the native underlay has to be measured on every frame of it.
  const latestSync=useRef(syncGlassRects);
  latestSync.current=syncGlassRects;
  const handleTransitionRun=(e:React.TransitionEvent<HTMLDivElement>)=>{
    // React gives transitionrun a plain synthetic event without propertyName.
    if(e.nativeEvent.propertyName!=='transform'||document.documentElement.dataset.material!=='dcomp')return;
    if(!(e.target instanceof HTMLElement)||!e.target.dataset.glassId)return;
    const deadline=performance.now()+SNAP_SYNC_MS;
    const tick=()=>{
      latestSync.current();
      snapRaf.current=performance.now()<deadline?requestAnimationFrame(tick):0;
    };
    cancelAnimationFrame(snapRaf.current);
    snapRaf.current=requestAnimationFrame(tick);
  };

  useEffect(()=>{
    const onResize=()=>scheduleGlassSync();
    const onVisibilityChange=()=>{
      if(!document.hidden){
        syncGlassRects();
        scheduleGlassSync();
      }
    };
    window.addEventListener('resize',onResize);
    document.addEventListener('visibilitychange',onVisibilityChange);
    const offVis=window.pet.on('visibility',(vis:boolean)=>{
      if(!vis){
        cancelAnimationFrame(snapRaf.current);
        reportGlassRects([]);
      }else{
        syncGlassRects();
        scheduleGlassSync();
      }
    });
    return ()=>{
      window.removeEventListener('resize',onResize);
      document.removeEventListener('visibilitychange',onVisibilityChange);
      offVis();
    };
  },[reportGlassRects,syncGlassRects,scheduleGlassSync]);

  useEffect(()=>{
    scheduleGlassSync();
  },[activitySwipe.offset,activitySwipe.exiting,scheduleGlassSync]);

  // Rows of different height can swap places without resizing anything the observer watches.
  const contentKey=rowsKey(visibleActivities,showNotices?notices:[]);
  useEffect(()=>{
    scheduleGlassSync();
  },[contentKey,scheduleGlassSync]);

  const reportLayout=useCallback((next:CardLayoutState)=>{
    const prev=lastLayout.current;
    if(prev&&prev.visible===next.visible&&prev.width===next.width&&prev.height===next.height&&prev.radius===next.radius){
      return;
    }
    lastLayout.current=next;
    void run('card-layout',next).then(()=>{
      clearTimeout(layoutRetry.current);
      layoutRetry.current=undefined;
      if(next.visible){
        syncGlassRects();
        scheduleGlassSync();
      }
    }).catch(err=>{
      lastLayout.current=undefined;
      onError(err);
      // One delayed retry per failure streak; the timer id stays set until a report succeeds.
      layoutRetry.current??=window.setTimeout(()=>setLayoutAttempt(n=>n+1),LAYOUT_RETRY_MS);
    });
  },[onError,syncGlassRects,scheduleGlassSync]);

  useLayoutEffect(()=>{
    if(!visible){
      reportLayout({visible:false,width:0,height:0,radius:0});
      reportGlassRects([]);
      return;
    }
    const node=rootRef.current;
    if(!node)return;
    let raf=0;
    let settleTimer:number|undefined;
    const measureIntrinsicHeight=()=>{
      const prevWidth=node.style.width;
      const prevMinH=node.style.minHeight;
      const prevH=node.style.height;
      const viewportH=window.innerHeight;
      node.style.width=`${targetWidth}px`;
      node.style.minHeight='0px';
      node.style.height='auto';

      const savedChildren:Array<[HTMLElement,string,string,string]>=[];
      for(const el of Array.from(node.children)){
        if(!(el instanceof HTMLElement))continue;
        savedChildren.push([el,el.style.flex,el.style.height,el.style.minHeight]);
        const cs=getComputedStyle(el);
        el.style.flex='0 0 auto';
        el.style.height='auto';
        const minH=parseFloat(cs.minHeight);
        if(Number.isFinite(minH)&&viewportH>0&&minH>=viewportH-1){
          el.style.minHeight=el.classList.contains('activity-card')?'56px':'0px';
        }
      }

      const rootStyle=getComputedStyle(node);
      const padY=(parseFloat(rootStyle.paddingTop)||0)+(parseFloat(rootStyle.paddingBottom)||0);
      const gap=parseFloat(rootStyle.rowGap||rootStyle.gap)||0;
      let childrenHeight=0;
      let count=0;
      for(const el of Array.from(node.children)){
        if(!(el instanceof HTMLElement))continue;
        const cs=getComputedStyle(el);
        if(cs.display==='none'||cs.position==='absolute'||cs.position==='fixed')continue;
        const rect=el.getBoundingClientRect();
        const mt=parseFloat(cs.marginTop)||0;
        const mb=parseFloat(cs.marginBottom)||0;
        childrenHeight+=rect.height+mt+mb;
        count++;
      }
      const height=Math.ceil(padY+childrenHeight+Math.max(0,count-1)*gap);

      for(const [el,flex,h,minH] of savedChildren){
        el.style.flex=flex;
        el.style.height=h;
        el.style.minHeight=minH;
      }
      node.style.width=prevWidth;
      node.style.minHeight=prevMinH;
      node.style.height=prevH;
      return height;
    };

    const commitMeasure=()=>{
      const height=measureIntrinsicHeight();
      if(targetWidth<=0||height<=0)return;
      reportLayout({visible:true,width:targetWidth,height,radius});
      syncGlassRects();
    };

    const measure=()=>{
      cancelAnimationFrame(raf);
      // Hidden BrowserWindows pause rAF; always measure synchronously when hidden so card-layout fires immediately.
      if(document.hidden){
        commitMeasure();
        return;
      }
      raf=requestAnimationFrame(commitMeasure);
    };

    // Immediate synchronous measurement guarantees menuOpen / new cards wake cardWin even from hidden state.
    commitMeasure();
    settleTimer=window.setTimeout(commitMeasure,40);
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    for(const child of Array.from(node.children)){
      if(child instanceof HTMLElement)observer.observe(child);
    }
    return ()=>{
      cancelAnimationFrame(raf);
      clearTimeout(settleTimer);
      observer.disconnect();
    };
  },[visible,targetWidth,radius,menuOpen,Boolean(activity),visibleActivities.length,totalStackCount,
    isPermission,replyOpen,replyError,showNotices,isExpandedActivityStack,notices.length,error,layoutAttempt,
    reportLayout,reportGlassRects,syncGlassRects]);

  const busy=Boolean(data.openingActivityCid||data.openingNoticeId);

  // When notices are expanded, hide a duplicate non-permission front activity if its cid is already shown in notices.
  const showFrontActivity=Boolean(
    !data.miniOpen&&!menuOpen&&!isExpandedActivityStack&&activity&&
    (!showNotices||isPermission||replyOpen||!notices.some((n:any)=>n.cid===activity.cid))
  );
  const backLayers=(showFrontActivity&&!showNotices&&!replyOpen)?Math.min(2,Math.max(0,totalStackCount-1)):0;
  const frontCanExpand=backLayers>0&&!isPermission&&!replyOpen;

  const renderInlineReply=(targetCid:string)=><>
    <form
      className="activity-inline-reply"
      onSubmit={e=>{e.preventDefault();void handleSubmitReply(targetCid);}}>
      <textarea
        ref={replyInputRef}
        rows={1}
        className="activity-reply-input"
        placeholder="輸入追問，Enter 送出…"
        aria-label="追問輸入"
        value={replyText}
        disabled={replySending}
        onCompositionStart={()=>{composing.current=true;}}
        onCompositionEnd={()=>{composing.current=false;}}
        onChange={e=>{
          const text=e.target.value;
          setReplyDrafts(prev=>withDraft(prev,targetCid,text));
          if(replyError)setReplyError('');
        }}
        onKeyDown={e=>{
          if(e.key==='Escape'){
            e.preventDefault();
            e.stopPropagation();
            handleCloseReply();
            return;
          }
          if(e.key==='Enter'&&!e.shiftKey&&!e.altKey&&!e.metaKey&&!e.ctrlKey&&
            !composing.current&&!e.nativeEvent.isComposing&&e.keyCode!==229){
            e.preventDefault();
            if(!e.repeat)void handleSubmitReply(targetCid);
          }
        }}/>
      <button
        type="submit"
        className="primary"
        aria-label="送出追問"
        data-tip="送出"
        data-tip-pos="left"
        disabled={replySending||!replyText.trim()}>
        <Icon name="send" size={14}/>
      </button>
    </form>
    {replyError&&<p className="activity-reply-error" role="alert">{replyError}</p>}
  </>;

  const mode=menuOpen?'menu':(showNotices||isExpandedActivityStack)?'notices':activity?'activity':'empty';

  return <div
    ref={rootRef}
    className="card-window-root"
    data-reduced-motion={reduced||undefined}
    data-mode={mode}
    onTransitionRun={handleTransitionRun}
    onTransitionEnd={scheduleGlassSync}
    onWheel={handleWheel}>
    {!data.miniOpen&&menuOpen&&<div
      ref={menuRef}
      className="context-menu codex-glass glass"
      data-glass-id="context-menu"
      data-glass-radius="16"
      role="menu"
      aria-label="桌寵選單">
      <button type="button" role="menuitem" className="menu-item" onClick={()=>void run('chat').catch(onError)}>
        <Icon name="starChat" size={15.5} strokeWidth={1.7}/><span>快速聊天</span>
      </button>
      <button type="button" role="menuitem" className="menu-item" onClick={()=>void run('companion-open').catch(onError)}>
        <Icon name="murmur" size={15.5} strokeWidth={1.7}/><span>碎碎念</span>
      </button>
      <button type="button" role="menuitem" className="menu-item" onClick={()=>void handleToggleCompact()}>
        <Icon name={compactBar?'eye':'compactBar'} size={15.5} strokeWidth={1.7}/><span>{compactBar?'顯示角色':'只顯示控制列'}</span>
      </button>
      <div className="menu-sep" role="separator"/>
      <button type="button" role="menuitem" className="menu-item" onClick={()=>void run('settings').catch(onError)}>
        <Icon name="settings" size={15.5} strokeWidth={1.7}/><span>設定</span>
      </button>
      <button type="button" role="menuitem" className="menu-item" onClick={()=>void run('hide').catch(onError)}>
        <Icon name="hide" size={15.5} strokeWidth={1.7}/><span>隱藏桌寵</span>
      </button>
    </div>}

    {showFrontActivity&&activity&&<div
      className="activity-stack"
      data-stack-depth={1+backLayers}>
      <div className="activity-stack-stage">
        {backLayers>=2&&<div
          className="activity-stack-back activity-stack-back-2 codex-glass glass"
          aria-hidden="true"
          data-glass-id="activity-back-2"
          data-glass-radius="27"/>}
        {backLayers>=1&&<div
          className="activity-stack-back activity-stack-back-1 codex-glass glass"
          aria-hidden="true"
          data-glass-id="activity-back-1"
          data-glass-radius="30"/>}
        <section
          key={activity.cid}
          className={isPermission?'activity-card permission-card codex-glass glass':'activity-card codex-glass glass'}
          data-glass-id={activitySwipe.exiting&&!isPermission?undefined:'activity-front'}
          data-glass-radius="32"
          data-loading={isLoading?'true':undefined}
          data-active-count={totalStackCount}
          data-stackable={frontCanExpand?'true':undefined}
          data-swiping={activitySwipe.swiping?'true':undefined}
          data-dismissing={activitySwipe.exiting&&!isPermission?'true':undefined}
          style={!isPermission?activitySwipe.style:undefined}
          {...(!isPermission?activitySwipe.handlers:{})}>
          {!isPermission&&<button
            type="button"
            className="activity-dismiss-float"
            aria-label="忽略此活動提示"
            data-tip="忽略"
            data-tip-pos="right"
            onClick={handleDismissFront}>
            <Icon name="close" size={11} strokeWidth={1.85}/>
          </button>}

          <div className="activity-row-body">
            <button
              type="button"
              className="activity-open"
              aria-label={frontCanExpand?`展開 ${totalStackCount} 項活動與通知：${activity.title}`:`開啟對話：${activity.title}`}
              aria-busy={activity.opening}
              disabled={busy}
              onClick={()=>{
                if(frontCanExpand)handleExpandStack();
                else handleNavigateActivity(activity.cid);
              }}>
              <StatusIcon status={activity.status}/>
              <div className="card-copy" data-loading={isLoading?'true':undefined}>
                <strong>{activity.title}</strong>
                <span role="status">{activeCaption}</span>
              </div>
            </button>

            {!isPermission&&<div className="activity-actions">
              <button
                type="button"
                aria-label={replyCid===activity.cid?'關閉追問輸入框':'追問回覆'}
                data-tip={replyCid===activity.cid?'關閉':'追問'}
                data-tip-pos="left"
                aria-expanded={replyCid===activity.cid}
                onClick={()=>{
                  if(replyCid===activity.cid)handleCloseReply();
                  else handleOpenReply(activity.cid);
                }}>
                <Icon name="reply" size={14}/>
              </button>
              <button
                type="button"
                aria-label="前往對話"
                data-tip="開啟對話"
                data-tip-pos="left"
                disabled={busy}
                onClick={()=>handleNavigateActivity(activity.cid)}>
                <Icon name="arrow" size={14}/>
              </button>
            </div>}
          </div>

          {question?.permissionTarget!==undefined&&<div className="permission-cmd-wrap">
            <code className="activity-permission-command" aria-label="待審查指令">
              {question.permissionRule&&<><span aria-label="全域永久規則">全域規則 {question.permissionRule}</span>{'\n'}</>}
              {question.permissionTarget}
            </code>
            <button
              type="button"
              className="cmd-copy-btn"
              data-copied={copiedCmd?'true':undefined}
              aria-label={copiedCmd?'已複製指令':'複製指令'}
              data-tip={copiedCmd?'已複製':'複製'}
              data-tip-pos="left"
              onClick={()=>void handleCopyCommand(question.permissionTarget!)}>
              <Icon name={copiedCmd?'check':'copy'} size={13}/>
            </button>
          </div>}

          {question&&<div
            className="activity-options"
            aria-label={question.permissionTarget!==undefined?'權限快捷選項':'快捷選項'}>
            {question.options.map(option=>{
              const semanticClass=permissionOptionClass(option);
              return <button
                key={option.id}
                type="button"
                className={semanticClass}
                data-permanent={option.id==='allow-always'||undefined}
                aria-label={option.title??option.text}
                disabled={activity.answering||activity.opening||feedback===permissionSubmitting}
                onClick={()=>void handleSelectOption(question,option.id)}>
                {option.text}
              </button>;
            })}
          </div>}

          {!isPermission&&replyCid===activity.cid&&renderInlineReply(activity.cid)}
        </section>
      </div>
    </div>}

    {isExpandedActivityStack&&<section className="notice-sheet activity-expanded-sheet" aria-label="活躍任務清單">
      <header className="notice-sheet-head">
        <span className="notice-sheet-badge codex-glass glass" data-glass-id="activity-count-pill" data-glass-radius="13">
          進行中 {visibleActivities.length}
        </span>
        <button
          type="button"
          className="notice-collapse-btn codex-glass glass"
          data-glass-id="activity-collapse-pill"
          data-glass-radius="13"
          aria-label="收合清單"
          onClick={()=>setStackExpanded(null)}>
          <Icon name="down" size={13}/>
          <span>收合</span>
        </button>
      </header>
      <div
        className="activity-expanded-list"
        onScroll={event=>{
          listScrollTop.current=event.currentTarget.scrollTop;
          scheduleGlassSync();
        }}>
        {visibleActivities.map(item=>(
          <ExpandedActivityRow
            key={item.cid}
            item={item}
            busy={busy}
            reduced={reduced}
            replyOpen={replyCid===item.cid}
            onOpenReply={handleOpenReply}
            onCloseReply={handleCloseReply}
            onDismiss={handleDismissItem}
            onNavigate={handleNavigateActivity}
            onSyncGlass={scheduleGlassSync}
            replyForm={replyCid===item.cid?renderInlineReply(item.cid):undefined}/>
        ))}
      </div>
    </section>}

    {!data.miniOpen&&!menuOpen&&showNotices&&<NoticeList
      state={data.state}
      openingId={data.openingNoticeId}
      busy={busy}
      reduced={reduced}
      onScrollTopChange={top=>{listScrollTop.current=top;}}
      onSyncGlass={scheduleGlassSync}
      onError={onError}/>}

    {!data.miniOpen&&error&&<div
      className="error codex-glass glass"
      data-glass-id="card-error"
      data-glass-radius="16"
      role="alert"
      style={{position:'relative',inset:'auto',display:'flex',alignItems:'center',gap:8}}>
      <span>{error}</span>
      {clear&&<button type="button" aria-label="關閉提示" onClick={clear}><Icon name="close" size={14}/></button>}
    </div>}
  </div>;
}

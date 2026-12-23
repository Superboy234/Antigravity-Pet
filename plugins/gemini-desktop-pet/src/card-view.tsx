import React,{useCallback,useEffect,useLayoutEffect,useMemo,useReducer,useRef,useState} from 'react';
import type {QuestionView} from './bridge';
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

const WHEEL_WINDOW_MS=180;
const WHEEL_THRESHOLD_PX=32;

function permissionOptionClass(option:{id:string;text:string}):string|undefined{
  if(option.text==='拒絕'||option.id==='deny'||option.id==='reject')return 'perm-btn-deny';
  if(option.text==='僅允許這次'||option.id==='allow-once'||option.id==='allow')return 'perm-btn-allow';
  if(option.text==='永遠允許'||option.id==='allow-always')return 'perm-btn-always';
  return undefined;
}

function activitySignature(item:ActivityItem):string{
  return [item.status,item.tool??'',item.caption??'',item.question?.id??''].join('|');
}

export const isDismissed=(dismissed:Record<string,string>,item:ActivityItem)=>dismissed[item.cid]===activitySignature(item);

// Dismissed cards by conversation. This only bridges the time until the main
// process drops the card: once the conversation is gone from the list or shows
// something else, a later card is a new alert even if it looks the same.
export function dismissedAfter(dismissed:Record<string,string>,items:ActivityItem[],dismiss?:ActivityItem):Record<string,string>{
  if(dismiss)return {...dismissed,[dismiss.cid]:activitySignature(dismiss)};
  const kept=Object.entries(dismissed).filter(([cid,signature])=>
    items.some(item=>item.cid===cid&&activitySignature(item)===signature));
  return kept.length===Object.keys(dismissed).length?dismissed:Object.fromEntries(kept);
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

// The activity on the front card. The conversation being replied to stays in
// front so that a new order does not take its text box away mid-word; only a
// question or permission request, which always comes first, takes over.
export function frontActivity(activities:ActivityItem[],replyCid:string|null):ActivityItem|undefined{
  if(activities[0]?.question)return activities[0];
  return activities.find(item=>item.cid===replyCid)??activities[0];
}

export type ExpandTarget='notifications'|'stack'|'none';

// The collapsed card stack: how many unique items it holds and what expanding
// it opens. Broadcasts to a collapsed card window carry only noticeCount; the
// notices themselves arrive once the panel is open, so only those can be
// matched against the activity cards by conversation. The activity list goes
// first: nothing else opens it, while the notices also have the bell.
export function cardStack(activities:ActivityItem[],noticeCids:string[],noticeCount:number):{total:number;expand:ExpandTarget}{
  const seen=new Set(activities.map(item=>item.cid));
  let total=activities.length;
  for(const cid of noticeCids){
    if(!seen.has(cid)){
      seen.add(cid);
      total++;
    }
  }
  return {total,expand:activities.length>1&&!activities[0].question?'stack':noticeCount>0?'notifications':'none'};
}

// Whether the expanded activity list takes the place of the front card.
// `covered` is true while the mini chat, the menu or the notice list is shown.
// Its rows have no answer buttons, so a question or permission card stays in front.
export function expandedStackShown(stackExpanded:boolean,activities:ActivityItem[],covered:boolean):boolean{
  return !covered&&stackExpanded&&activities.length>1&&!activities[0].question;
}

export interface ListScroll {
  list:'notices'|'activities'|null;
  top:number;
}

// How far the list on screen is scrolled. Scroll events pass `top`; a list that
// has just been shown starts at the top without sending one.
export function trackListScroll(previous:ListScroll,list:ListScroll['list'],top?:number):ListScroll{
  return {list,top:top??(previous.list===list?previous.top:0)};
}

// Swipe attributes of the front activity card. A permission card cannot be
// swiped away, so swipe state must never hide it or drop its glass rect.
export function frontCardSwipeAttrs(swipe:{swiping:boolean;exiting:boolean},isPermission:boolean){
  const exiting=!isPermission&&swipe.exiting;
  return {
    'data-glass-id':exiting?undefined:'activity-front',
    'data-swiping':!isPermission&&swipe.swiping?'true':undefined,
    'data-dismissing':exiting?'true':undefined,
  };
}

export interface ReplyDraft {
  text:string;
  error:string;
  sending:boolean;
}

export interface ReplyState {
  cid:string|null;
  drafts:Record<string,ReplyDraft>;
}

export type ReplyAction=
  |{type:'open'|'close'|'discard'|'send'|'sent';cid:string}
  |{type:'edit';cid:string;text:string}
  |{type:'failed';cid:string;error:string};

export const noReplies:ReplyState={cid:null,drafts:{}};
const emptyReply:ReplyDraft={text:'',error:'',sending:false};

// Inline replies, one draft per conversation. `cid` is the conversation whose
// reply box is open. A draft and its send result never leave their conversation:
// what the box shows is always what was written for the conversation it sends to.
// 'close' puts the box away and keeps what was typed; only 'discard', the user's
// own choice, or a confirmed send drops it. A reply that is still being sent
// outlives both. Only 'open' ever opens a box: a reply that cannot be delivered
// shows its error on the card until then.
export function replyReducer(state:ReplyState,action:ReplyAction):ReplyState{
  const {cid}=action;
  const draft=state.drafts[cid];
  const put=(next:ReplyDraft):ReplyState=>({...state,drafts:{...state.drafts,[cid]:next}});
  const leave=(drafts:ReplyState['drafts']):ReplyState=>({cid:state.cid===cid?null:state.cid,drafts});
  switch(action.type){
    case 'open':return {...state,cid};
    case 'edit':return put({text:action.text,error:'',sending:false});
    case 'send':return put({...(draft??emptyReply),error:'',sending:true});
    case 'failed':return draft?.sending?put({...draft,error:action.error,sending:false}):state;
    case 'close':
    case 'discard':
    case 'sent':{
      if(action.type==='sent'&&!draft?.sending)return state;
      if(action.type!=='sent'&&draft?.sending||action.type==='close'&&draft?.text.trim())return leave(state.drafts);
      const {[cid]:_,...drafts}=state.drafts;
      return leave(drafts);
    }
  }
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
  replyError?:string;
  onOpenReply:(cid:string)=>void;
  onCloseReply:()=>void;
  onDismiss:(item:ActivityItem)=>void;
  onNavigate:(cid:string)=>void;
  onSyncGlass:()=>void;
  replyForm?:React.ReactNode;
}

// Shown whether or not the reply box is open, so that a late failure is noticed.
function ReplyError({text}:{text?:string}){
  return text?<p className="activity-reply-error" role="alert">{text}</p>:null;
}

function ExpandedActivityRow({
  item,busy,reduced,replyOpen,replyError,onOpenReply,onCloseReply,onDismiss,onNavigate,onSyncGlass,replyForm,
}:ExpandedActivityRowProps){
  const isLoading=['thinking','working'].includes(item.status);
  const caption=item.answering?'正在提交回答…'
    :item.opening?'正在開啟對話…'
    :item.tool??item.caption??labels[item.status]??'';
  const swipe=useSwipeDismiss({
    enabled:!replyOpen,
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
    <button
      type="button"
      className="activity-dismiss-float"
      aria-label="忽略此活動提示"
      data-tip="忽略"
      data-tip-pos="right"
      onClick={()=>onDismiss(item)}>
      <Icon name="close" size={11} strokeWidth={1.85}/>
    </button>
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
        <button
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
        </button>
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
    <ReplyError text={replyError}/>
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
  const listScroll=useRef<ListScroll>({list:null,top:0});
  const wheelState=useRef<{delta:number;lastAt:number}>({delta:0,lastAt:0});
  const composing=useRef(false);

  const [permissionFeedback,setPermissionFeedback]=useState<{id:string;cid:string;text:string}>();
  const [copiedCmd,setCopiedCmd]=useState(false);
  const [replies,dispatchReply]=useReducer(replyReducer,noReplies);
  const replyCid=replies.cid;
  const replyErrors=Object.values(replies.drafts).map(draft=>draft.error).join('\n');
  const [dismissed,setDismissed]=useState<Record<string,string>>({});
  const [stackExpanded,setStackExpanded]=useState(false);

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
    const urgent:ActivityItem[]=[];
    const regular:ActivityItem[]=[];
    for(const item of rawActivities){
      if(item.question){
        urgent.push(item);
      }else if(!isDismissed(dismissed,item)){
        regular.push(item);
      }
    }
    return [...urgent,...regular];
  },[data.miniOpen,menuOpen,rawActivities,dismissed]);

  useEffect(()=>{
    setDismissed(prev=>dismissedAfter(prev,rawActivities));
  },[rawActivities]);

  // An undelivered reply brings its card to the front unless another one is being written.
  const activity=frontActivity(visibleActivities,
    replyCid??visibleActivities.find(item=>replies.drafts[item.cid]?.error)?.cid??null);
  const activityError=activity&&replies.drafts[activity.cid]?.error;
  const question=activity?.question;
  const isPermission=Boolean(question);
  const isLoading=Boolean(activity&&!isPermission&&['thinking','working'].includes(activity.status));

  // Count total unique stacked items (active tasks + unread notices not already in visibleActivities).
  const stack=useMemo(()=>cardStack(visibleActivities,notices.map((notice:any)=>notice.cid),noticeCount),
    [visibleActivities,notices,noticeCount]);
  const totalStackCount=stack.total;

  // Collapse local activity stack automatically if <= 1 activity, a question takes the front,
  // or switching to menu/mini/notices.
  useEffect(()=>{
    if(data.miniOpen||menuOpen||showNotices||isPermission||visibleActivities.length<=1){
      setStackExpanded(false);
    }
  },[data.miniOpen,menuOpen,showNotices,isPermission,visibleActivities.length]);

  const isExpandedActivityStack=expandedStackShown(stackExpanded,visibleActivities,Boolean(data.miniOpen||menuOpen||showNotices));
  const shownList=showNotices?'notices':isExpandedActivityStack?'activities':null;
  useLayoutEffect(()=>{
    listScroll.current=trackListScroll(listScroll.current,shownList);
  },[shownList]);

  const replyOpen=Boolean(replyCid&&visibleActivities.some(item=>item.cid===replyCid&&!item.question));

  // Close inline reply if the target activity disappears or switches to menu/permission/mini.
  useEffect(()=>{
    if(replyCid&&(menuOpen||data.miniOpen||!visibleActivities.some(item=>item.cid===replyCid&&!item.question))){
      dispatchReply({type:'close',cid:replyCid});
    }
  },[replyCid,menuOpen,data.miniOpen,visibleActivities]);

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
    cancelAnimationFrame(glassRaf.current);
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
      }else if(replyOpen&&replyCid){
        dispatchReply({type:'close',cid:replyCid});
      }
    });
  },[menuOpen,replyOpen,replyCid,onError]);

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
    const frame=requestAnimationFrame(focusInput);
    window.addEventListener('focus',focusInput);
    return ()=>{
      cancelAnimationFrame(frame);
      window.removeEventListener('focus',focusInput);
    };
  },[replyOpen,replyCid,activity?.cid]);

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
    if(item.question)return;
    setDismissed(prev=>dismissedAfter(prev,[],item));
    dispatchReply({type:'discard',cid:item.cid});
    void run('dismiss-activity',{cid:item.cid}).catch(()=>{});
  },[]);

  const handleDismissFront=useCallback(()=>{
    if(!activity||activity.question)return;
    handleDismissItem(activity);
  },[activity,handleDismissItem]);

  const activitySwipe=useSwipeDismiss({
    enabled:Boolean(activity&&!isPermission&&!replyOpen&&!isExpandedActivityStack),
    reduced,
    resetKey:activity?.cid,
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

  const handleDiscardReply=useCallback((cid:string)=>dispatchReply({type:'discard',cid}),[]);

  const handleOpenReply=useCallback((cid:string)=>dispatchReply({type:'open',cid}),[]);

  const handleSubmitReply=async(cid:string)=>{
    const draft=replies.drafts[cid];
    const text=draft?.text.trim();
    if(!text||draft.sending)return;
    dispatchReply({type:'send',cid});
    try{
      const result=await run('inline-reply',{conversationId:cid,text});
      if(result?.ok||result?.fallbackMini)dispatchReply({type:'sent',cid});
      else dispatchReply({type:'failed',cid,error:typeof result?.error==='string'&&result.error?result.error:'無法送出追問'});
    }catch(err:any){
      dispatchReply({type:'failed',cid,error:err?.message||'無法送出追問'});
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
    if(stack.expand==='notifications'){
      void run('toggle-notifications',{open:true}).catch(onError);
    }else if(stack.expand==='stack'){
      setStackExpanded(true);
    }
  },[stack.expand,onError]);

  // Codex wheel gesture: accumulate >=32px within 180ms to expand/collapse the stack.
  const handleWheel=(e:React.WheelEvent<HTMLDivElement>)=>{
    if(menuOpen||data.miniOpen||!e.deltaY)return;
    const canExpand=noticeCount>0||visibleActivities.length>1;
    if(!canExpand&&!notificationsOpen&&!stackExpanded)return;
    if(e.target instanceof Element&&e.target.closest('.activity-permission-command,.activity-inline-reply'))return;
    const now=performance.now();
    const state=wheelState.current;
    if(now-state.lastAt>WHEEL_WINDOW_MS||Math.sign(e.deltaY)!==Math.sign(state.delta)){
      state.delta=0;
    }
    state.lastAt=now;
    state.delta+=e.deltaY;

    if(!notificationsOpen&&!stackExpanded&&state.delta>=WHEEL_THRESHOLD_PX){
      state.delta=0;
      handleExpandStack();
    }else if((notificationsOpen||stackExpanded)&&listScroll.current.top<=0&&state.delta<=-WHEEL_THRESHOLD_PX){
      state.delta=0;
      if(notificationsOpen)void run('toggle-notifications',{open:false}).catch(onError);
      if(stackExpanded)setStackExpanded(false);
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
    for(const node of root.querySelectorAll<HTMLElement>('[data-glass-id]')){
      const id=node.getAttribute('data-glass-id');
      if(!id||node.dataset.dismissing==='true')continue;
      const raw=node.getBoundingClientRect();
      if(raw.width<=2||raw.height<=2)continue;
      let left=Math.max(0,raw.left);
      let top=Math.max(0,raw.top);
      let right=Math.min(boundW,raw.right);
      let bottom=Math.min(boundH,raw.bottom);
      if(clipRect&&scrollBox&&scrollBox.contains(node)){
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
      if(!vis)reportGlassRects([]);
      else{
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

  const reportLayout=useCallback((next:CardLayoutState)=>{
    const prev=lastLayout.current;
    if(prev&&prev.visible===next.visible&&prev.width===next.width&&prev.height===next.height&&prev.radius===next.radius){
      return;
    }
    lastLayout.current=next;
    void run('card-layout',next).then(()=>{
      if(next.visible){
        syncGlassRects();
        scheduleGlassSync();
      }
    }).catch(err=>{
      lastLayout.current=undefined;
      onError(err);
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
    isPermission,replyOpen,replyErrors,showNotices,isExpandedActivityStack,notices.length,error,
    reportLayout,reportGlassRects,syncGlassRects]);

  const busy=Boolean(data.openingActivityCid||data.openingNoticeId);

  // When notices are expanded, hide a duplicate non-permission front activity if its cid is already shown in notices.
  const showFrontActivity=Boolean(
    !data.miniOpen&&!menuOpen&&!isExpandedActivityStack&&activity&&
    (!showNotices||isPermission||activityError||!notices.some((n:any)=>n.cid===activity.cid))
  );
  const backLayers=(showFrontActivity&&!showNotices&&!replyOpen)?Math.min(2,Math.max(0,totalStackCount-1)):0;
  const frontCanExpand=backLayers>0&&!isPermission&&!replyOpen;

  const renderInlineReply=(targetCid:string)=>{
    const {text,sending}=replies.drafts[targetCid]??emptyReply;
    return <form
      className="activity-inline-reply"
      onSubmit={e=>{e.preventDefault();void handleSubmitReply(targetCid);}}>
      <textarea
        ref={replyInputRef}
        rows={1}
        className="activity-reply-input"
        placeholder="輸入追問，Enter 送出…"
        aria-label="追問輸入"
        value={text}
        disabled={sending}
        onCompositionStart={()=>{composing.current=true;}}
        onCompositionEnd={()=>{composing.current=false;}}
        onChange={e=>dispatchReply({type:'edit',cid:targetCid,text:e.target.value})}
        onKeyDown={e=>{
          if(e.key==='Escape'){
            e.preventDefault();
            e.stopPropagation();
            handleDiscardReply(targetCid);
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
        disabled={sending||!text.trim()}>
        <Icon name="send" size={14}/>
      </button>
    </form>;
  };

  const mode=menuOpen?'menu':(showNotices||isExpandedActivityStack)?'notices':activity?'activity':'empty';

  return <div
    ref={rootRef}
    className="card-window-root"
    data-reduced-motion={reduced||undefined}
    data-mode={mode}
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
          data-glass-radius="32"
          data-loading={isLoading?'true':undefined}
          data-active-count={totalStackCount}
          data-stackable={frontCanExpand?'true':undefined}
          {...frontCardSwipeAttrs(activitySwipe,isPermission)}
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
                  if(replyCid===activity.cid)handleDiscardReply(activity.cid);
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
          {!isPermission&&<ReplyError text={activityError}/>}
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
          onClick={()=>setStackExpanded(false)}>
          <Icon name="down" size={13}/>
          <span>收合</span>
        </button>
      </header>
      <div
        className="activity-expanded-list"
        onScroll={event=>{
          listScroll.current=trackListScroll(listScroll.current,'activities',event.currentTarget.scrollTop);
          scheduleGlassSync();
        }}>
        {visibleActivities.map(item=>(
          <ExpandedActivityRow
            key={item.cid}
            item={item}
            busy={busy}
            reduced={reduced}
            replyOpen={replyCid===item.cid}
            replyError={replies.drafts[item.cid]?.error}
            onOpenReply={handleOpenReply}
            onCloseReply={()=>handleDiscardReply(item.cid)}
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
      onScrollTopChange={top=>{listScroll.current=trackListScroll(listScroll.current,'notices',top);}}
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

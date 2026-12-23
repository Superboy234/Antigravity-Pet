import React,{memo,useCallback,useEffect,useLayoutEffect,useReducer,useRef,useState} from 'react';
import {noticeDestination,noticeTitle,type Notice,type PetState} from './core';
import {Icon} from './icons';

export function StatusIcon({status}:{status:string}){
  const name=status==='done'?'check':status==='waiting'||status==='unknown'?'wait':status==='error'?'alert':'spark';
  return <i className="status-icon" data-status={status}><Icon name={name} size={13} strokeWidth={1.85}/></i>;
}

const SWIPE_START_PX=8;
const SWIPE_RATIO=0.55;
const SWIPE_FLICK_OFFSET_PX=24;
const SWIPE_FLICK_VELOCITY=600;
const SWIPE_MAX_LEFT_OVERFLOW=18;
const SWIPE_EXIT_MS=220;

const NO_SWIPE_SELECTOR='textarea,input,select,code,.activity-options,.activity-actions,.activity-dismiss-float,.cmd-copy-btn,.follow,.dismiss-notice,.notice-clear-all,.notice-collapse-btn,[data-no-swipe]';

export interface SwipeState {
  offset:number;
  swiping:boolean;
  exiting:boolean;
}

export type SwipeEvent=
  |{type:'start'}
  |{type:'move';offset:number}
  |{type:'settle'}
  |{type:'exit';width:number}
  |{type:'dismissed'}
  |{type:'target'};

export const SWIPE_REST:SwipeState={offset:0,swiping:false,exiting:false};

// Every change of the swipe state goes through here. `exit` hides the element
// while it slides out, so each way out of a swipe has to lead back to rest.
export function swipeTransition(state:SwipeState,event:SwipeEvent):SwipeState{
  const next:SwipeState=event.type==='start'?{...state,swiping:true}
    :event.type==='move'?{...state,offset:event.offset}
    :event.type==='settle'?{...state,offset:0,swiping:false}
    :event.type==='exit'?{offset:event.width+28,swiping:false,exiting:true}
    :SWIPE_REST;
  return next.offset===state.offset&&next.swiping===state.swiping&&next.exiting===state.exiting?state:next;
}

export interface SwipeDismissOptions {
  enabled:boolean;
  reduced?:boolean;
  // Identity of the swiped element when one hook instance outlives it.
  resetKey?:string;
  // A returned promise keeps the element hidden until it settles.
  onDismiss:()=>void|PromiseLike<unknown>;
}

export function useSwipeDismiss({enabled,reduced=false,resetKey,onDismiss}:SwipeDismissOptions){
  const [{offset,swiping,exiting},dispatch]=useReducer(swipeTransition,SWIPE_REST);
  const [key,setKey]=useState(resetKey);
  // Reset during render: the next card must never be committed, measured or animated from the old exit offset.
  if(key!==resetKey){
    setKey(resetKey);
    dispatch({type:'target'});
  }
  const keyRef=useRef(resetKey);
  keyRef.current=resetKey;
  const onDismissRef=useRef(onDismiss);
  onDismissRef.current=onDismiss;

  const drag=useRef<{
    id:number;
    startX:number;
    startY:number;
    width:number;
    active:boolean;
    lastX:number;
    lastTime:number;
    velocity:number;
  }|undefined>(undefined);
  const suppressClick=useRef(false);
  const pendingExit=useRef<{timer:number;key?:string;dismiss:SwipeDismissOptions['onDismiss']}|undefined>(undefined);

  const flushExit=useCallback(()=>{
    const pending=pendingExit.current;
    if(!pending)return;
    pendingExit.current=undefined;
    clearTimeout(pending.timer);
    const result=pending.dismiss() as PromiseLike<unknown>|undefined;
    // Whatever main still lists after the dismissal must not stay invisible, unless another swipe has begun since.
    const delivered=()=>{
      if(pending.key===keyRef.current&&!pendingExit.current)dispatch({type:'dismissed'});
    };
    if(typeof result?.then==='function')void result.then(delivered,delivered);
    // Without a key or a promise nothing tells when the row is gone, so it would flash back.
    else if(pending.key!==undefined)delivered();
  },[]);

  // A committed swipe still dismisses its own item when the row unmounts during the exit.
  useEffect(()=>flushExit,[flushExit]);

  useLayoutEffect(()=>{
    drag.current=undefined;
  },[resetKey]);

  useEffect(()=>{
    if(!enabled){
      drag.current=undefined;
      dispatch({type:'target'});
    }
  },[enabled]);

  const finish=useCallback((element:HTMLElement|null,pointerId:number,commit:boolean)=>{
    const current=drag.current;
    if(!current||current.id!==pointerId)return;
    drag.current=undefined;
    if(element?.hasPointerCapture(pointerId)){
      try{element.releasePointerCapture(pointerId);}catch{}
    }
    if(!current.active){
      dispatch({type:'settle'});
      return;
    }
    const dx=current.lastX-current.startX;
    const width=Math.max(120,current.width);
    const shouldDismiss=commit&&(dx>=width*SWIPE_RATIO||(dx>=SWIPE_FLICK_OFFSET_PX&&current.velocity>=SWIPE_FLICK_VELOCITY));
    suppressClick.current=true;
    window.setTimeout(()=>{suppressClick.current=false;},0);
    if(shouldDismiss){
      if(reduced){
        dispatch({type:'settle'});
        onDismissRef.current();
        return;
      }
      flushExit();
      dispatch({type:'exit',width});
      pendingExit.current={key:keyRef.current,dismiss:onDismissRef.current,timer:window.setTimeout(flushExit,SWIPE_EXIT_MS)};
    }else{
      dispatch({type:'settle'});
    }
  },[reduced,flushExit]);

  const handlers={
    onPointerDown:(e:React.PointerEvent<HTMLElement>)=>{
      if(!enabled||exiting||e.button!==0)return;
      if(e.target instanceof Element&&e.target.closest(NO_SWIPE_SELECTOR))return;
      const rect=e.currentTarget.getBoundingClientRect();
      drag.current={
        id:e.pointerId,
        startX:e.clientX,
        startY:e.clientY,
        width:rect.width||330,
        active:false,
        lastX:e.clientX,
        lastTime:e.timeStamp||performance.now(),
        velocity:0,
      };
    },
    onPointerMove:(e:React.PointerEvent<HTMLElement>)=>{
      const current=drag.current;
      if(!current||current.id!==e.pointerId)return;
      const dx=e.clientX-current.startX;
      const dy=e.clientY-current.startY;
      if(!current.active){
        if(Math.abs(dy)>Math.abs(dx)&&Math.abs(dy)>=SWIPE_START_PX){
          drag.current=undefined;
          return;
        }
        if(Math.abs(dx)<SWIPE_START_PX||Math.abs(dx)<=Math.abs(dy)*1.2)return;
        current.active=true;
        try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}
        dispatch({type:'start'});
      }
      const now=e.timeStamp||performance.now();
      const dt=now-current.lastTime;
      if(dt>=8){
        const instant=((e.clientX-current.lastX)/dt)*1000;
        current.velocity=current.velocity*0.35+instant*0.65;
        current.lastX=e.clientX;
        current.lastTime=now;
      }else{
        current.lastX=e.clientX;
      }
      const visualOffset=dx>=0?dx:SWIPE_MAX_LEFT_OVERFLOW*Math.tanh(dx/SWIPE_MAX_LEFT_OVERFLOW);
      dispatch({type:'move',offset:visualOffset});
    },
    onPointerUp:(e:React.PointerEvent<HTMLElement>)=>finish(e.currentTarget,e.pointerId,true),
    onPointerCancel:(e:React.PointerEvent<HTMLElement>)=>finish(e.currentTarget,e.pointerId,false),
    onLostPointerCapture:(e:React.PointerEvent<HTMLElement>)=>finish(e.currentTarget,e.pointerId,false),
    onClickCapture:(e:React.MouseEvent<HTMLElement>)=>{
      if(suppressClick.current){
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };

  const progress=Math.min(1,Math.max(0,offset/220));
  const style:React.CSSProperties={
    transform:offset||exiting?`translateX(${offset.toFixed(1)}px)`:undefined,
    opacity:exiting?0:swiping&&offset>0?Math.max(0.35,1-progress*0.55):undefined,
    transition:swiping||reduced?'none':exiting
      ?`transform ${SWIPE_EXIT_MS}ms cubic-bezier(.22,1,.36,1), opacity ${SWIPE_EXIT_MS-20}ms ease-out`
      :'transform 240ms cubic-bezier(.22,1.2,.36,1), opacity 180ms ease-out',
  };

  return {swiping,exiting,offset,style,handlers};
}

interface NoticeRowProps {
  id:string;
  kind:Notice['kind'];
  caption:string;
  destination:string;
  title:string;
  opening:boolean;
  busy:boolean;
  reduced:boolean;
  onAction:(op:string,payload?:unknown)=>Promise<unknown>;
  onSyncGlass?:()=>void;
}

// Primitive props only: every broadcast clones the notices, so memo has to compare by value.
const NoticeRow=memo(function NoticeRow({id,kind,caption,destination,title,opening,busy,reduced,onAction,onSyncGlass}:NoticeRowProps){
  const status=kind==='done'?'已完成':kind==='error'?'發生錯誤':'需要處理';
  const swipe=useSwipeDismiss({
    enabled:!opening,
    reduced,
    onDismiss:()=>onAction('dismiss',{id}),
  });

  useEffect(()=>{
    onSyncGlass?.();
  },[swipe.offset,swipe.exiting,onSyncGlass]);

  return <article
    className="notice-row card codex-glass glass"
    aria-label={status}
    data-glass-id={swipe.exiting?undefined:`notice-${id}`}
    data-glass-radius="18"
    data-swiping={swipe.swiping?'true':undefined}
    data-dismissing={swipe.exiting?'true':undefined}
    style={swipe.style}
    {...swipe.handlers}>
    <button
      type="button"
      className="notice-row-main card-main"
      aria-label={`開啟對話：${title}`}
      aria-busy={opening}
      disabled={busy}
      onClick={()=>onAction('navigate',{id})}>
      <StatusIcon status={kind}/>
      <span className="card-copy">
        <strong>{title}</strong>
        <span>{opening?'正在開啟對話…':caption||status}</span>
      </span>
    </button>
    <div className="notice-row-actions">
      <button
        type="button"
        className="follow"
        aria-label="跟進"
        data-tip="回覆"
        data-tip-pos="left"
        disabled={busy}
        onClick={()=>onAction('chat',{cid:destination})}>
        <Icon name="reply" size={14}/>
      </button>
      <button
        type="button"
        className="dismiss-notice"
        aria-label="關閉這則通知"
        data-tip="關閉"
        data-tip-pos="left"
        disabled={opening}
        onClick={()=>onAction('dismiss',{id})}>
        <Icon name="close" size={12} strokeWidth={1.85}/>
      </button>
    </div>
  </article>;
});

export interface NoticeListProps {
  state:PetState;
  openingId?:string;
  busy:boolean;
  reduced?:boolean;
  height?:number;
  rowHeight?:number;
  syncRegions?:React.RefObject<()=>void>;
  onScrollTopChange?:(scrollTop:number)=>void;
  onSyncGlass?:()=>void;
  onError:(error:unknown)=>void;
}

export function NoticeList({
  state,openingId,busy,reduced=false,onScrollTopChange,onSyncGlass,onError,
}:NoticeListProps){
  const {notices}=state;
  const onErrorRef=useRef(onError);
  onErrorRef.current=onError;
  const action=useCallback((op:string,p?:unknown):Promise<unknown>=>
    window.pet.invoke(op,p).catch(error=>onErrorRef.current(error)),[]);

  if(!notices.length)return null;
  const ordered=notices.slice().reverse();

  return <section
    id="notifications"
    className="notice-sheet"
    aria-label="通知">
    <header className="notice-sheet-head">
      <span className="notice-sheet-badge codex-glass glass" data-glass-id="notice-count-pill" data-glass-radius="13">
        通知 {notices.length}
      </span>
      <button
        type="button"
        className="notice-clear-all codex-glass glass"
        data-glass-id="notice-clear-pill"
        data-glass-radius="13"
        aria-label="全部清除通知"
        disabled={busy}
        onClick={()=>action('dismiss-all')}>
        <Icon name="clearAll" size={13}/>
        <span>全部清除</span>
      </button>
    </header>
    <div
      className="notice-sheet-list"
      onScroll={event=>{
        onScrollTopChange?.(event.currentTarget.scrollTop);
        onSyncGlass?.();
      }}>
      {ordered.map(notice=>(
        <NoticeRow
          key={notice.id}
          id={notice.id}
          kind={notice.kind}
          caption={notice.caption}
          destination={noticeDestination(notice)}
          title={noticeTitle(state,notice)??'未命名對話'}
          opening={openingId===notice.id}
          busy={busy}
          reduced={reduced}
          onAction={action}
          onSyncGlass={onSyncGlass}/>
      ))}
    </div>
  </section>;
}

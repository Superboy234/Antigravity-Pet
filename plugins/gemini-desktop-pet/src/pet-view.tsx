import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Character} from './core';
import {framePlacement,type Rect} from './geometry';
import {AtlasStore} from './atlas-store';
import {frameSource,animationFrameTiming,AnimationClock,MaskBuilder,maskAtlasOrder,maskGrid,paintInterval,paintTimer,playableAction,unmeasuredMask,type CharacterMask} from './character-render';
import {PetClicks,type PetClick} from './pet-click';
import {Icon} from './icons';

const api=()=>window.pet;
let atlasCache:{id:string;store:AtlasStore<HTMLImageElement>}|undefined;

function characterAtlases(c:Character){
 if(atlasCache?.id===c.id)return atlasCache.store;
 atlasCache?.store.dispose();
 const store=new AtlasStore((i,attempt)=>new Promise<HTMLImageElement>((resolve,reject)=>{
  const image=new Image();image.crossOrigin='anonymous';
  image.onload=()=>resolve(image);image.onerror=()=>reject(Error('角色圖集載入失敗'));
  image.src='pet-asset://current/atlas/'+i+'?character='+encodeURIComponent(c.id)+(attempt?'&retry='+attempt:'');
 }));
 atlasCache={id:c.id,store};
 return store;
}

// Let the canvas paint between atlases. Hidden windows may pause rAF, so never wait on it alone.
const breathe=()=>new Promise<void>(resolve=>{
 const done=()=>{cancelAnimationFrame(raf);clearTimeout(timer);setTimeout(resolve,0);};
 const raf=requestAnimationFrame(done),timer=setTimeout(done,100);
});

export async function characterMask(c:Character,actionId:string,canceled:()=>boolean):Promise<CharacterMask&{complete:boolean}|undefined>{
 const store=characterAtlases(c),order=maskAtlasOrder(c,actionId),g=maskGrid,canvas=document.createElement('canvas');canvas.width=g;canvas.height=g;const ctx=canvas.getContext('2d',{willReadFrequently:true})!,mask=new MaskBuilder();
 // Frames of an atlas that failed for good are never drawn, so the others still give a usable mask.
 const load=({atlas}:{atlas:number})=>store.load(atlas).catch(()=>undefined);
 let measured=0,images=[load(order[0])];
 for(const [step,{frames}] of order.entries()){
  const image=await images[step];
  await breathe();
  if(canceled())return;
  if(!step)images=[images[0],...order.slice(1).map(load)];
  if(!image)continue;
  measured++;
  for(const i of frames){
   const p=framePlacement(c,frameSource(c,i).rect,g);
   ctx.clearRect(0,0,g,g);ctx.drawImage(image,...frameSource(c,i).rect,p.x,p.y,p.width,p.height);
   mask.add(ctx.getImageData(0,0,g,g).data);
  }
 }
 return {...(measured?mask.finish():unmeasuredMask),complete:measured===order.length};
}

interface DragClicks {
 start:()=>number;
 cancel:(press:number)=>void;
 click:(press:number,click:PetClick)=>void;
}

export function usePetDrag<T extends HTMLElement>(enabled:boolean,onError:(e:any)=>void,clicks?:DragClicks){
 const capture=useRef<{element:T;id:number;press?:number}|undefined>(undefined);
 function release(){
  const current=capture.current;
  capture.current=undefined;
  if(current?.element.hasPointerCapture(current.id))current.element.releasePointerCapture(current.id);
  return current;
 }
 function stop(released=false){
  const current=release();
  if(!current)return;
  if(!released&&current.press!==undefined)clicks?.cancel(current.press);
  return api().invoke('drag-end',{released});
 }
 useEffect(()=>{
  if(!enabled)return;
  const off=api().on('drag-cancel',()=>{
   const current=release();
   if(current?.press!==undefined)clicks?.cancel(current.press);
  });
  return ()=>{off();void stop()?.catch(()=>{});};
 },[enabled]);
 function start(e:React.PointerEvent<T>){
  if(!enabled||e.button!==0||capture.current)return;
  e.currentTarget.setPointerCapture(e.pointerId);
  capture.current={element:e.currentTarget,id:e.pointerId,press:clicks?.start()};
  api().invoke('drag-start',{x:e.clientX,y:e.clientY}).catch(onError);
 }
 function cancel(e:React.PointerEvent<T>){
  if(capture.current?.id===e.pointerId)void stop()?.catch(onError);
 }
 return {stop,handlers:{onPointerDown:start,
  onPointerUp:(e:React.PointerEvent<T>)=>{
   if(e.button===0&&capture.current?.id===e.pointerId){
    const {press}=capture.current;
    const bounds=e.currentTarget.getBoundingClientRect();
    const point={x:(e.clientX-bounds.left)/bounds.width,y:(e.clientY-bounds.top)/bounds.height};
    const click={point,clientX:e.clientX,clientY:e.clientY,at:e.timeStamp};
    void stop(true)?.then(result=>{
     if(press===undefined)return;
     if(result?.click)clicks?.click(press,click);
     else clicks?.cancel(press);
    }).catch(error=>{
     if(press!==undefined)clicks?.cancel(press);
     onError(error);
    });
   }
  },
  onPointerCancel:cancel,onLostPointerCapture:cancel,
  onMouseDown:(e:React.MouseEvent<T>)=>{if(e.button===2)void stop()?.catch(onError);},
 }};
}

export interface PetViewProps {
 data:any;
 dragging?:boolean;
 onError:(e:any)=>void;
 preview?:boolean;
 actionOverride?:string;
 actionEpoch?:number;
 onParticlesChange?:(key:string)=>void;
}

const squishDuration=260;
function squishScale(elapsed:number){
 if(elapsed<110){
  const compression=(1-elapsed/110)**2;
  return {x:.985+.095*compression,y:1.035-.255*compression};
 }
 const rebound=(1-(elapsed-110)/(squishDuration-110))**2;
 return {x:1-.015*rebound,y:1+.035*rebound};
}

export function PetView({data,dragging=false,onError,preview=false,actionOverride,actionEpoch=0,onParticlesChange}:PetViewProps){
 const ref=useRef<HTMLCanvasElement>(null),latest=useRef({data,dragging,actionOverride,actionEpoch}),wakeRef=useRef<()=>void>(()=>{});latest.current={data,dragging,actionOverride,actionEpoch};
 const [clicks]=useState(()=>new PetClicks());
 const squishStarted=useRef<number|undefined>(undefined);
 const [particles,setParticles]=useState<{press:number;point:PetClick['point']}|undefined>();
 const settings=data.state.settings;
 const menuOpen=Boolean(data.menuOpen??data.contextMenu);
 const feedbackVisible=!preview&&!dragging&&!data.miniOpen&&!menuOpen&&settings.visible&&!settings.reducedMotion;
 const foreground=()=>void api().invoke('foreground').catch(onError);
 const drag=usePetDrag<HTMLCanvasElement>(!preview&&!data.miniOpen,onError,{
  start:()=>clicks.begin(),
  cancel:press=>clicks.reject(press),
  click:(press,click)=>{
   const {data:current,dragging:moving}=latest.current;
   const currentMenuOpen=Boolean(current.menuOpen??current.contextMenu);
   if(current.companionEnabled){
    if(!clicks.accept(press,click,()=>void api().invoke('companion-touch',click.point).catch(onError),foreground))return;
   }else foreground();
   const s=current.state.settings;
   if(moving||current.miniOpen||currentMenuOpen||!s.visible||s.reducedMotion||document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
   if(s.clickSquish){squishStarted.current=performance.now();wakeRef.current();}
   if(s.clickParticles)setParticles({press,point:click.point});
  },
 });
 useEffect(()=>()=>clicks.cancel(),[clicks,preview,data.companionEnabled,data.miniOpen,menuOpen,data.state.settings.visible]);
 useEffect(()=>{
  if(!feedbackVisible||!settings.clickParticles)setParticles(undefined);
  if((!feedbackVisible||!settings.clickSquish)&&squishStarted.current!==undefined){squishStarted.current=undefined;wakeRef.current();}
 },[feedbackVisible,settings.clickParticles,settings.clickSquish]);
 useEffect(()=>{let raf=0,timer:number|undefined,stopped=false,reported=false,clock=new AnimationClock(),nextBlink=performance.now()+2500+Math.random()*3500,blinkUntil=0,visible=true,lastPaint=-Infinity,lastFrameKey='',previousCallback=0,acknowledgedAction:string|undefined;
 const atlases=characterAtlases(data.character),wanted=new Set<number>();
 const want=(index:number)=>{
  if(wanted.has(index))return;
  wanted.add(index);
  void atlases.load(index).catch(error=>{if(!stopped&&!reported){reported=true;onError(error);}}).then(()=>{wanted.delete(index);if(!stopped)wake();});
 };
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 const canRender=()=>!stopped&&visible&&!document.hidden&&(preview||latest.current.data.state.settings.visible);
 const paint=(now:number)=>{if(!canRender())return;const {data:d,dragging:drag,actionOverride:override,actionEpoch:epoch}=latest.current,canvas=ref.current;if(!canvas)return;
  const c:Character=d.character,reduce=d.state.settings.reducedMotion||reducedMotion.matches;
  const squishElapsed=squishStarted.current===undefined?Infinity:Math.max(0,now-squishStarted.current);
  if(reduce||squishElapsed>=squishDuration)squishStarted.current=undefined;
  const squish=!drag&&squishStarted.current!==undefined?squishScale(squishElapsed):undefined;
  const action=reduce&&d.actionRequest?c.fallback:d.action;
  const id=override??(drag&&!['waiting','error'].includes(action)?'dragging':action),{action:a,load,substituted}=playableAction(c,id,atlases),speed=Math.max(.5,Math.min(1.5,Number(d.state.settings.animationSpeed)||1));
  // The canvas keeps its last frame, and the new action its first one, until the atlas arrives.
  if(!a){load.forEach(want);return;}
  const elapsed=clock.sample(id+':'+(preview?epoch:d.actionInstance??0),now,speed);
  const size=preview?240:d.state.settings.size,px=Math.round(size*devicePixelRatio);
  const stats=d.profile?((window as any).__petProfile??={frames:0,intervals:[],paintMs:[],callbackMs:[]}):undefined;
  if(stats){stats.callbacks=(stats.callbacks??0)+1;if(!reduce){if(previousCallback&&stats.callbackMs.length<8000)stats.callbackMs.push(now-previousCallback);previousCallback=now;}}
  if(now>=nextBlink){blinkUntil=now+150;nextBlink=now+2800+Math.random()*4200;}
  const timing=animationFrameTiming(a,elapsed,reduce),blinking=!reduce&&a.blinkFrame!==undefined&&now<blinkUntil;
  const index=blinking?a.blinkFrame!:timing.frame,f=frameSource(c,index),img=atlases.image(f.atlas);
  const request: string|undefined = !preview&&!reduce&&!drag&&!substituted ? d.actionRequest : undefined;
  const needsAck=!!request&&request!==acknowledgedAction;
  const key=[f.atlas,...f.rect,px,devicePixelRatio,squish?squishElapsed:''].join(':');
  const minInterval=paintInterval(reduce,!!squish);
  if(img&&(key!==lastFrameKey||needsAck)&&(now-lastPaint>=minInterval||canvas.width!==px||canvas.height!==px)){const start=performance.now();if(canvas.width!==px||canvas.height!==px){canvas.width=px;canvas.height=px;}const ctx=canvas.getContext('2d')!;ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);ctx.clearRect(0,0,size,size);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';const p=framePlacement(c,f.rect,size);
   if(squish){
    // Use the same floor anchor as framePlacement without transforming the hit area.
    const x=size*.5,y=size*.97;
    ctx.translate(x,y);ctx.scale(squish.x,squish.y);ctx.translate(-x,-y);
   }
   ctx.drawImage(img,...f.rect,p.x,p.y,p.width,p.height);if(stats){stats.frames++;if(Number.isFinite(lastPaint)&&stats.intervals.length<2000)stats.intervals.push(now-lastPaint);if(stats.paintMs.length<2000)stats.paintMs.push(performance.now()-start);}lastPaint=now;lastFrameKey=key;
   if(needsAck){acknowledgedAction=request;void api().invoke('action-painted',request).catch(onError);}
  }
  if(d.windowReview&&img&&!substituted&&key===lastFrameKey)(window as any).__petWindowReview={action:id,frame:index};
  const blinkDeadline=reduce||a.blinkFrame===undefined?Infinity:(blinking?blinkUntil:nextBlink)-now;
  const paintDelay=img&&(key!==lastFrameKey||needsAck&&request!==acknowledgedAction)?minInterval-(now-lastPaint):Infinity;
  const next=Math.min(blinking?Infinity:timing.nextMs/speed,blinkDeadline,paintDelay),wait=paintTimer(!!squish,next,performance.now()-now);
  if(wait===0)raf=requestAnimationFrame(paint);else if(wait!==undefined)timer=window.setTimeout(()=>{raf=requestAnimationFrame(paint);},wait);
 };
 const wake=()=>{cancelAnimationFrame(raf);clearTimeout(timer);if(canRender())raf=requestAnimationFrame(paint);};
 wakeRef.current=wake;
 const clearFeedback=()=>{squishStarted.current=undefined;setParticles(undefined);};
 const visibilityChanged=()=>{if(document.hidden)clearFeedback();previousCallback=0;wake();};
 const redraw=()=>{lastFrameKey='';atlases.forgetFailures();visibilityChanged();};
 const canvas=ref.current;
 const off=preview?()=>{}:api().on('visibility',(v:boolean)=>{visible=v;if(v)redraw();else{clearFeedback();visibilityChanged();}});
 const motionChanged=()=>{if(reducedMotion.matches)clearFeedback();wake();};
 canvas?.addEventListener('contextrestored',redraw);
 document.addEventListener('visibilitychange',visibilityChanged);window.addEventListener('resize',wake);reducedMotion.addEventListener('change',motionChanged);
 wake();
 return()=>{stopped=true;cancelAnimationFrame(raf);clearTimeout(timer);off();canvas?.removeEventListener('contextrestored',redraw);document.removeEventListener('visibilitychange',visibilityChanged);window.removeEventListener('resize',wake);reducedMotion.removeEventListener('change',motionChanged);};
 },[data.character.id,preview]);
 useEffect(()=>{wakeRef.current();},[data.action,data.actionInstance,data.actionRequest,data.state.settings.animationSpeed,data.state.settings.reducedMotion,data.state.settings.size,data.state.settings.visible,data.layout?.scaleFactor,dragging,actionOverride,actionEpoch]);
 const burst=feedbackVisible&&settings.clickParticles?particles:undefined;
 const burstAt=burst&&{left:data.layout.pet.x+burst.point.x*settings.size,top:data.layout.pet.y+burst.point.y*settings.size};
 useLayoutEffect(()=>{onParticlesChange?.(burst?String(burst.press):'');},[burst?.press,onParticlesChange]);
 return <><canvas ref={ref} className={preview?'pet-preview':'pet'} role="img" aria-label={preview?'角色動畫即時預覽':'Gemini 桌寵'} style={preview?{width:240,height:240}:{left:data.layout.pet.x,top:data.layout.pet.y,width:settings.size,height:settings.size}}
 {...drag.handlers}
 onPointerDown={e=>{
  if(preview||e.button!==0||data.miniOpen)return;
  if(menuOpen){
   e.preventDefault();
   api().invoke('menu-close').catch(onError);
   return;
  }
  drag.handlers.onPointerDown(e);
 }}
 onContextMenu={async e=>{if(preview)return;e.preventDefault();e.stopPropagation();clicks.cancel();try{await drag.stop();await api().invoke('menu');}catch(error){onError(error);}}}
 onWheel={e=>{
  if(preview||!e.ctrlKey||!e.deltaY||dragging||menuOpen)return;
  const size=Math.max(100,Math.min(300,settings.size+(e.deltaY<0?10:-10)));
  if(size!==settings.size)api().invoke('configure',{size}).catch(onError);
 }}/>
 {burst&&burstAt&&<><span className="pet-particle-region" aria-hidden="true" data-region="" style={burstAt}/>
 <span key={burst.press} className="pet-click-particles" aria-hidden="true"
  style={burstAt}
  onAnimationEnd={e=>{if(e.target===e.currentTarget)setParticles(current=>current?.press===burst.press?undefined:current);}}>
  <i/><i/><i/><i/><i/><i/>
 </span></>}</>;
}

export type PetDockStatus='idle'|'working'|'waiting'|'error'|'done';

export interface PetArcControlsProps {
 open:boolean;
 compactBar:boolean;
 miniOpen:boolean;
 menuOpen:boolean;
 notificationsOpen:boolean;
 noticeCount:number;
 toolbar:Rect;
 pet:Rect;
 silhouette?:Rect|null;
 toolbarSide?:'above'|'below';
 status?:PetDockStatus;
 onError:(e:any)=>void;
 onFocusWithinChange:(focused:boolean)=>void;
 onHoverChange?:(inside:boolean)=>void;
 onTipChange?:(tipKey:string)=>void;
 reduced?:boolean;
 onClosingChange?:(closing:boolean)=>void;
}

const DOCK_HEIGHT=40;
const DOCK_RADIUS=20;
const DOCK_BELOW_GAP=6;
const DOCK_ABOVE_GAP=7;
const DOCK_CLOSE_MS=220;

export function PetArcControls({
 open,compactBar,miniOpen,menuOpen,notificationsOpen,noticeCount,toolbar,pet,silhouette,toolbarSide,onError,onFocusWithinChange,onHoverChange,onTipChange,reduced=false,onClosingChange,
}:PetArcControlsProps){
 const navRef=useRef<HTMLElement>(null);
 const [activeTip,setActiveTip]=useState<{key:string;label:string;left:number;pos:'above'|'below'}|null>(null);
 const toolbarDrag=usePetDrag<HTMLSpanElement>(compactBar&&!miniOpen&&!menuOpen,onError);
 const visualPet=silhouette??pet;
 const flipped=!compactBar&&(toolbarSide?toolbarSide==='above':toolbar.y+toolbar.height/2<visualPet.y+visualPet.height/2);
 const expanded=open||compactBar;
 // The window region clips drawing, so the dock keeps its region until the collapse transition ends.
 const [wasExpanded,setWasExpanded]=useState(expanded);
 const [closing,setClosing]=useState(false);
 if(wasExpanded!==expanded){setWasExpanded(expanded);setClosing(!expanded&&!reduced);}
 useEffect(()=>{
  if(!closing)return;
  const timer=setTimeout(()=>setClosing(false),DOCK_CLOSE_MS);
  return ()=>clearTimeout(timer);
 },[closing]);
 useLayoutEffect(()=>{onClosingChange?.(closing);},[closing,onClosingChange]);
 const drawn=expanded||closing;
 const showNoticeBtn=noticeCount>0||notificationsOpen;
 const dockWidth=86+(showNoticeBtn?40:0)+(compactBar?62:0);
 const rawCenterX=Math.round(compactBar?toolbar.x+toolbar.width/2:visualPet.x+visualPet.width/2);
 const halfW=Math.ceil(dockWidth/2);
 const maxCenter=Math.max(halfW+4,Math.floor(innerWidth-halfW-4));
 const centerX=Math.max(halfW+4,Math.min(maxCenter,rawCenterX));
 const top=compactBar
  ?Math.max(4,Math.min(Math.round(toolbar.y),Math.max(4,innerHeight-DOCK_HEIGHT-4)))
  :flipped
   ?Math.max(4,Math.round(visualPet.y-DOCK_HEIGHT-DOCK_ABOVE_GAP))
   :Math.min(Math.round(visualPet.y+visualPet.height+DOCK_BELOW_GAP),Math.max(4,innerHeight-DOCK_HEIGHT-4));
 const tipPos:'above'|'below'=flipped||top+DOCK_HEIGHT+36>innerHeight?'above':'below';
 const invoke=(op:string,payload?:unknown)=>api().invoke(op,payload).catch(onError);

 const showTip=(key:string,label:string,target:HTMLElement)=>{
  if(menuOpen||miniOpen)return;
  const nav=navRef.current;
  if(!nav)return;
  let cx=target.offsetWidth/2;
  let cur:HTMLElement|null=target;
  while(cur&&cur!==nav){
   cx+=cur.offsetLeft;
   cur=cur.offsetParent as HTMLElement|null;
  }
  const left=cur===nav
   ?Math.round(cx)
   :Math.round(target.getBoundingClientRect().left+target.getBoundingClientRect().width/2-nav.getBoundingClientRect().left);
  setActiveTip(prev=>prev&&prev.key===key&&prev.label===label&&prev.left===left&&prev.pos===tipPos
   ?prev:{key,label,left,pos:tipPos});
 };
 const hideTip=(key?:string)=>{
  setActiveTip(prev=>!prev||(key&&prev.key!==key)?prev:null);
 };

 useEffect(()=>{
  if(menuOpen||miniOpen||!expanded){
   setActiveTip(null);
  }
 },[menuOpen,miniOpen,expanded]);

 useLayoutEffect(()=>{
  onTipChange?.(activeTip?`${activeTip.key}:${activeTip.left}:${activeTip.pos}:${activeTip.label}`:'');
 },[activeTip,onTipChange]);

 const openContextMenu=async(e:React.MouseEvent)=>{
  e.preventDefault();
  e.stopPropagation();
  setActiveTip(null);
  try{
   await toolbarDrag.stop();
   await api().invoke('menu');
  }catch(error){
   onError(error);
  }
 };

 const noticeTipLabel=notificationsOpen?'收合通知':'通知';

 return <nav
  ref={navRef}
  className="pet-arc-controls star-orbit-bar"
  aria-label="桌寵工具列"
  data-open={expanded?'true':'false'}
  data-compact={compactBar?'true':undefined}
  data-flipped={flipped?'true':undefined}
  data-has-notice={showNoticeBtn?'true':undefined}
  data-notices-open={notificationsOpen?'true':undefined}
  style={{left:centerX,top,transform:'translateX(-50%)'}}
  onPointerEnter={()=>onHoverChange?.(true)}
  onPointerLeave={()=>{hideTip();onHoverChange?.(false);}}
  onFocusCapture={()=>onFocusWithinChange(true)}
  onBlurCapture={e=>{
   if(!e.currentTarget.contains(e.relatedTarget as Node|null)){hideTip();onFocusWithinChange(false);}
  }}
  onContextMenu={openContextMenu}>
  {!compactBar&&<button
   type="button"
   className="star-rest-gem pet-rest-pill"
   tabIndex={expanded?-1:0}
   aria-label="展開桌寵工具列"
   data-has-notice={noticeCount>0?'true':undefined}
   data-region={!expanded?'':undefined}
   data-region-pad={!expanded?'10':undefined}
   data-region-radius={!expanded?'6':undefined}
   onPointerEnter={()=>onHoverChange?.(true)}
   onClick={()=>onHoverChange?.(true)}
   onContextMenu={openContextMenu}/>}

  <div className="star-orbit-dock" data-open={expanded?'true':'false'}>
   <div
    className="star-unified-pill star-main-capsule codex-glass"
    data-open={expanded?'true':'false'}
    data-compact={compactBar?'true':undefined}
    data-region={drawn?'':undefined}
    data-region-pad={drawn?'6':undefined}
    data-region-radius={drawn?String(DOCK_RADIUS):undefined}
    data-glass-id={expanded?'star-dock-main':undefined}
    data-glass-radius={expanded?String(DOCK_RADIUS):undefined}
    data-glass-unscaled={expanded?'true':undefined}>
    {compactBar&&<>
     <span
      className="toolbar-grip"
      aria-hidden="true"
      onPointerEnter={e=>showTip('grip','拖曳移動',e.currentTarget)}
      onPointerLeave={()=>hideTip('grip')}
      {...toolbarDrag.handlers}>
      <Icon name="grip" size={14}/>
     </span>
     <span className="dock-sep" aria-hidden="true"/>
    </>}
    <button
     type="button"
     className="star-dock-btn star-chat-btn"
     tabIndex={expanded?0:-1}
     aria-label="新對話"
     onPointerEnter={e=>showTip('new','新對話',e.currentTarget)}
     onPointerLeave={()=>hideTip('new')}
     onFocus={e=>showTip('new','新對話',e.currentTarget)}
     onBlur={()=>hideTip('new')}
     onClick={()=>void invoke('new')}>
     <Icon name="plus" size={18} strokeWidth={1.75}/>
    </button>
    {showNoticeBtn&&<>
     <span className="dock-sep" aria-hidden="true"/>
     <button
      type="button"
      className="star-dock-btn star-orb-btn notice-toggle"
      tabIndex={expanded?0:-1}
      aria-label={notificationsOpen?'收合通知':'通知'}
      aria-expanded={notificationsOpen}
      onPointerEnter={e=>showTip('notice',noticeTipLabel,e.currentTarget)}
      onPointerLeave={()=>hideTip('notice')}
      onFocus={e=>showTip('notice',noticeTipLabel,e.currentTarget)}
      onBlur={()=>hideTip('notice')}
      onClick={()=>void invoke('toggle-notifications')}>
      {notificationsOpen
       ?<Icon name="down" size={17} strokeWidth={1.75} className="notice-chevron" data-side={flipped?'below':'above'}/>
       :<span className="pill-bell-wrap" data-has-badge={noticeCount>0?'true':undefined}>
        <Icon name="bell" size={17} strokeWidth={1.75}/>
        {noticeCount>0&&<span className="notice-badge notice-count">{noticeCount>99?'99+':noticeCount}</span>}
       </span>}
     </button>
    </>}
    {compactBar&&<>
     <span className="dock-sep" aria-hidden="true"/>
     <button
      type="button"
      className="star-dock-btn star-foreground-btn"
      tabIndex={expanded?0:-1}
      aria-label="開啟 Antigravity"
      onPointerEnter={e=>showTip('foreground','開啟 Antigravity',e.currentTarget)}
      onPointerLeave={()=>hideTip('foreground')}
      onFocus={e=>showTip('foreground','開啟 Antigravity',e.currentTarget)}
      onBlur={()=>hideTip('foreground')}
      onClick={()=>void invoke('foreground')}>
      <Icon name="arrow" size={17} strokeWidth={1.75}/>
     </button>
    </>}
    <span className="dock-sep" aria-hidden="true"/>
    <button
     type="button"
     className="star-dock-btn star-orb-btn"
     tabIndex={expanded?0:-1}
     aria-label="更多操作"
     aria-haspopup="menu"
     aria-expanded={menuOpen}
     onPointerEnter={e=>showTip('more','更多操作',e.currentTarget)}
     onPointerLeave={()=>hideTip('more')}
     onFocus={e=>showTip('more','更多操作',e.currentTarget)}
     onBlur={()=>hideTip('more')}
     onClick={openContextMenu}>
     <Icon name="more" size={18} strokeWidth={2.25}/>
    </button>
   </div>
  </div>

  {activeTip&&expanded&&!menuOpen&&!miniOpen&&<span
   className="star-glass-tip"
   role="tooltip"
   data-pos={activeTip.pos}
   data-region=""
   data-region-pad="6"
   data-region-radius="12"
   style={{left:activeTip.left}}>
   {activeTip.label}
  </span>}
 </nav>;
}

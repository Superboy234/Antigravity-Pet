import React,{useEffect,useRef,useState} from 'react';
import {Character} from './core';import {framePlacement,type Rect} from './geometry';import {atlasImages,frameSource,referencedFrames,animationFrameTiming,AnimationClock} from './character-render';
import {PetClicks,type PetClick} from './pet-click';
const api=()=>window.pet;
let imageCache:{id:string;images:Promise<HTMLImageElement[]>}|undefined;
function loadCharacterImages(c:Character):Promise<HTMLImageElement[]>{
 if(imageCache?.id===c.id)return imageCache.images;
 const images=Promise.all(atlasImages(c).map((_,i)=>new Promise<HTMLImageElement>((resolve,reject)=>{
  const image=new Image();image.crossOrigin='anonymous';
  image.onload=()=>resolve(image);image.onerror=()=>reject(Error('角色圖集載入失敗'));
  image.src='pet-asset://current/atlas/'+i+'?character='+encodeURIComponent(c.id);
 })));
 const entry={id:c.id,images};imageCache=entry;
 void images.catch(()=>{if(imageCache===entry)imageCache=undefined;});
 return images;
}
export async function characterMask(c:Character){
 const images=await loadCharacterImages(c),g=40,canvas=document.createElement('canvas');canvas.width=g;canvas.height=g;const ctx=canvas.getContext('2d',{willReadFrequently:true})!,union=new Uint8Array(g*g);
 let left=g,top=g,right=0,bottom=0;
 for(const i of referencedFrames(c)){
  const f=frameSource(c,i),p=framePlacement(c,f.rect,g);
  ctx.clearRect(0,0,g,g);ctx.drawImage(images[f.atlas],...f.rect,p.x,p.y,p.width,p.height);
  const pixels=ctx.getImageData(0,0,g,g).data;
  for(let y=0;y<g;y++)for(let x=0;x<g;x++){
   const index=y*g+x,alpha=pixels[index*4+3];
   if(alpha>24)union[index]=1;
   if(alpha>0){left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);}
  }
 }
 // Keep a single silhouette across frames so the drag edge does not move with the animation.
 const bounds:Rect|null=right>left&&bottom>top?{x:left/g,y:top/g,width:(right-left)/g,height:(bottom-top)/g}:null;
 // Two-cell dilation contains the small declared breathing/sway envelope.
 const padded=union.slice();for(let y=0;y<g;y++)for(let x=0;x<g;x++)if(union[y*g+x])for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(x+dx>=0&&x+dx<g&&y+dy>=0&&y+dy<g)padded[(y+dy)*g+x+dx]=1;
 const rows:Rect[]=[];for(let y=0;y<g;y++){let start=-1;for(let x=0;x<=g;x++){if(x<g&&padded[y*g+x]&&start<0)start=x;if(start>=0&&(x===g||!padded[y*g+x])){rows.push({x:start/g,y:y/g,width:(x-start)/g,height:1/g});start=-1;}}}
 return {bounds,rows};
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
export interface PetViewProps {data:any;dragging?:boolean;onError:(e:any)=>void;preview?:boolean;actionOverride?:string;actionEpoch?:number;}
const squishDuration=260;
function squishScale(elapsed:number){
 if(elapsed<110){
  const compression=(1-elapsed/110)**2;
  return {x:.985+.095*compression,y:1.035-.255*compression};
 }
 const rebound=(1-(elapsed-110)/(squishDuration-110))**2;
 return {x:1-.015*rebound,y:1+.035*rebound};
}
export function PetView({data,dragging=false,onError,preview=false,actionOverride,actionEpoch=0}:PetViewProps){
 const ref=useRef<HTMLCanvasElement>(null),latest=useRef({data,dragging,actionOverride,actionEpoch}),wakeRef=useRef<()=>void>(()=>{});latest.current={data,dragging,actionOverride,actionEpoch};
 const [clicks]=useState(()=>new PetClicks());
 const squishStarted=useRef<number|undefined>(undefined);
 const [particles,setParticles]=useState<{press:number;point:PetClick['point']}|undefined>();
 const settings=data.state.settings;
 const feedbackVisible=!preview&&!dragging&&!data.miniOpen&&!data.contextMenu&&settings.visible&&!settings.reducedMotion;
 const foreground=()=>void api().invoke('foreground').catch(onError);
 const drag=usePetDrag<HTMLCanvasElement>(!preview&&!data.miniOpen,onError,{
  start:()=>clicks.begin(),
  cancel:press=>clicks.reject(press),
  click:(press,click)=>{
   const {data:current,dragging:moving}=latest.current;
   if(current.companionEnabled){
    if(!clicks.accept(press,click,()=>void api().invoke('companion-touch',click.point).catch(onError),foreground))return;
   }else foreground();
   const s=current.state.settings;
   if(moving||current.miniOpen||current.contextMenu||!s.visible||s.reducedMotion||document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
   if(s.clickSquish){squishStarted.current=performance.now();wakeRef.current();}
   if(s.clickParticles)setParticles({press,point:click.point});
  },
 });
 useEffect(()=>()=>clicks.cancel(),[clicks,preview,data.companionEnabled,data.miniOpen,data.contextMenu,data.state.settings.visible]);
 useEffect(()=>{
  if(!feedbackVisible||!settings.clickParticles)setParticles(undefined);
  if((!feedbackVisible||!settings.clickSquish)&&squishStarted.current!==undefined){squishStarted.current=undefined;wakeRef.current();}
 },[feedbackVisible,settings.clickParticles,settings.clickSquish]);
 useEffect(()=>{let raf=0,timer:number|undefined,stopped=false,images:HTMLImageElement[]=[],clock=new AnimationClock(),nextBlink=performance.now()+2500+Math.random()*3500,blinkUntil=0,visible=true,lastPaint=-Infinity,lastFrameKey='',previousCallback=0,acknowledgedAction:string|undefined;
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 const canRender=()=>!stopped&&images.length>0&&visible&&!document.hidden&&(preview||latest.current.data.state.settings.visible);
 const paint=(now:number)=>{if(!canRender())return;const {data:d,dragging:drag,actionOverride:override,actionEpoch:epoch}=latest.current,canvas=ref.current;if(!canvas)return;
  const c:Character=d.character,reduce=d.state.settings.reducedMotion||reducedMotion.matches;
  const squishElapsed=squishStarted.current===undefined?Infinity:Math.max(0,now-squishStarted.current);
  if(reduce||squishElapsed>=squishDuration)squishStarted.current=undefined;
  const squish=!drag&&squishStarted.current!==undefined?squishScale(squishElapsed):undefined;
  const action=reduce&&d.actionRequest?c.fallback:d.action;
  const id=override??(drag&&!['waiting','error'].includes(action)?'dragging':action),a=c.actions[id]??c.actions[c.fallback],speed=Math.max(.5,Math.min(1.5,Number(d.state.settings.animationSpeed)||1));
  const elapsed=clock.sample(id+':'+(preview?epoch:d.actionInstance??0),now,speed);
  const size=preview?240:d.state.settings.size,px=Math.round(size*devicePixelRatio);
  const stats=d.profile?((window as any).__petProfile??={frames:0,intervals:[],paintMs:[],callbackMs:[]}):undefined;
  if(stats){stats.callbacks=(stats.callbacks??0)+1;if(!reduce){if(previousCallback&&stats.callbackMs.length<8000)stats.callbackMs.push(now-previousCallback);previousCallback=now;}}
  if(now>=nextBlink){blinkUntil=now+150;nextBlink=now+2800+Math.random()*4200;}
  const timing=animationFrameTiming(a,elapsed,reduce),blinking=!reduce&&a.blinkFrame!==undefined&&now<blinkUntil;
  const index=blinking?a.blinkFrame!:timing.frame,f=frameSource(c,index),img=images[f.atlas];
  const request: string|undefined = !preview&&!reduce&&!drag ? d.actionRequest : undefined;
  const needsAck=!!request&&request!==acknowledgedAction;
  const key=[f.atlas,...f.rect,px,devicePixelRatio,squish?squishElapsed:''].join(':');
  const minInterval=reduce?0:1000/30;
  if(img&&(key!==lastFrameKey||needsAck)&&(now-lastPaint>=minInterval||canvas.width!==px||canvas.height!==px)){const start=performance.now();if(canvas.width!==px||canvas.height!==px){canvas.width=px;canvas.height=px;}const ctx=canvas.getContext('2d')!;ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);ctx.clearRect(0,0,size,size);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';const p=framePlacement(c,f.rect,size);
   if(squish){
    // Use the same floor anchor as framePlacement without transforming the hit area.
    const x=size*.5,y=size*.97;
    ctx.translate(x,y);ctx.scale(squish.x,squish.y);ctx.translate(-x,-y);
   }
   ctx.drawImage(img,...f.rect,p.x,p.y,p.width,p.height);if(stats){stats.frames++;if(Number.isFinite(lastPaint)&&stats.intervals.length<2000)stats.intervals.push(now-lastPaint);if(stats.paintMs.length<2000)stats.paintMs.push(performance.now()-start);}lastPaint=now;lastFrameKey=key;
   if(needsAck){acknowledgedAction=request;void api().invoke('action-painted',request).catch(onError);}
  }
  if(d.windowReview&&img&&key===lastFrameKey)(window as any).__petWindowReview={action:id,frame:index};
  const blinkDeadline=reduce||a.blinkFrame===undefined?Infinity:(blinking?blinkUntil:nextBlink)-now;
  const paintDelay=img&&(key!==lastFrameKey||needsAck&&request!==acknowledgedAction)?minInterval-(now-lastPaint):Infinity;
  const next=Math.min(blinking?Infinity:timing.nextMs/speed,blinkDeadline,paintDelay,squish?1000/30:Infinity);
  if(Number.isFinite(next))timer=window.setTimeout(()=>{raf=requestAnimationFrame(paint);},Math.max(1,Math.ceil(next-(performance.now()-now))));
 };
 const wake=()=>{cancelAnimationFrame(raf);clearTimeout(timer);if(canRender())raf=requestAnimationFrame(paint);};
 wakeRef.current=wake;
 const clearFeedback=()=>{squishStarted.current=undefined;setParticles(undefined);};
 const visibilityChanged=()=>{if(document.hidden)clearFeedback();previousCallback=0;wake();};
 const redraw=()=>{lastFrameKey='';visibilityChanged();};
 const canvas=ref.current;
 const off=preview?()=>{}:api().on('visibility',(v:boolean)=>{visible=v;if(v)redraw();else{clearFeedback();visibilityChanged();}});
 const motionChanged=()=>{if(reducedMotion.matches)clearFeedback();wake();};
 canvas?.addEventListener('contextrestored',redraw);
 document.addEventListener('visibilitychange',visibilityChanged);window.addEventListener('resize',wake);reducedMotion.addEventListener('change',motionChanged);
 loadCharacterImages(data.character).then(v=>{if(!stopped){images=v;wake();}}).catch(error=>{if(!stopped)onError(error);});
 return()=>{stopped=true;cancelAnimationFrame(raf);clearTimeout(timer);off();canvas?.removeEventListener('contextrestored',redraw);document.removeEventListener('visibilitychange',visibilityChanged);window.removeEventListener('resize',wake);reducedMotion.removeEventListener('change',motionChanged);};
 },[data.character.id,preview]);
 useEffect(()=>{wakeRef.current();},[data.action,data.actionInstance,data.actionRequest,data.state.settings.animationSpeed,data.state.settings.reducedMotion,data.state.settings.size,data.state.settings.visible,data.layout?.scaleFactor,dragging,actionOverride,actionEpoch]);
 return <><canvas ref={ref} className={preview?'pet-preview':'pet'} role="img" aria-label={preview?'角色動畫即時預覽':'Gemini 桌寵'} style={preview?{width:240,height:240}:{left:data.layout.pet.x,top:data.layout.pet.y,width:settings.size,height:settings.size}}
 {...drag.handlers}
 onPointerDown={e=>{
  if(preview||e.button!==0||data.miniOpen)return;
  if(data.contextMenu){
   e.preventDefault();
   api().invoke('menu-close').catch(onError);
   return;
  }
  drag.handlers.onPointerDown(e);
 }}
 onContextMenu={async e=>{if(preview)return;e.preventDefault();clicks.cancel();try{await drag.stop();await api().invoke('menu');}catch(error){onError(error);}}}
 onWheel={e=>{if(!preview)api().invoke('configure',{size:settings.size+(e.deltaY<0?10:-10)}).catch(onError);}}/>
 {feedbackVisible&&settings.clickParticles&&particles&&<span key={particles.press} className="pet-click-particles" aria-hidden="true"
  style={{left:data.layout.pet.x+particles.point.x*settings.size,top:data.layout.pet.y+particles.point.y*settings.size}}
  onAnimationEnd={e=>{if(e.target===e.currentTarget)setParticles(current=>current?.press===particles.press?undefined:current);}}>
  <i/><i/><i/><i/><i/><i/>
 </span>}</>;
}

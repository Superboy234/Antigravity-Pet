import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Icon} from './icons';
import type {GlassRegion} from './glass';
import {PetArcControls,PetView,characterMask,type PetDockStatus} from './pet-view';
import {CardView} from './card-view';
import {MiniView,type TransferState} from './mini-view';
import type {FileTransferSource} from './bridge';
import type {TransferPlan} from './file-transfer';
import {SettingsView} from './settings-view';
import {CompanionView} from './companion-view';
import type {Character} from './core';
import {silhouetteRows,unmeasuredMask,type CharacterMask} from './character-render';
import {startShimmer} from './shimmer';
import {animationsHidden,IdleActionTimer,useErrorBanner} from './renderer-lifecycle';
import {overlayRow,scaleRect,type Rect} from './geometry';

declare global {
  interface Window {
    pet:{
      invoke:(op:string,p?:any)=>Promise<any>;
      on:(name:string,cb:(p:any)=>void)=>()=>void;
      onFileTransfer:(plan:(source:FileTransferSource,hasText:boolean)=>TransferPlan,report:(value:TransferState)=>void)=>()=>void;
    };
  }
}

interface GlassRect {
  id:string;
  x:number;
  y:number;
  width:number;
  height:number;
  radius:number;
}

const api=window.pet;
const params=new URLSearchParams(location.search);
const view=params.get('view');
const rawMaterial=params.get('material');
const material:'dcomp'|'acrylic'|'css'=rawMaterial==='dcomp'||rawMaterial==='acrylic'?rawMaterial:'css';
document.documentElement.dataset.view=view||'overlay';
document.documentElement.dataset.material=material;

const DEFAULT_GLASS_TRANSPARENCY=35;
const DEFAULT_GLASS_PRESET='classic';
function clampGlassTransparency(value:unknown):number{
  const n=typeof value==='number'?value:Number(value);
  return Number.isFinite(n)?Math.max(15,Math.min(100,Math.round(n))):DEFAULT_GLASS_TRANSPARENCY;
}
function applyGlassTransparency(value:unknown){
  const pct=clampGlassTransparency(value);
  document.documentElement.style.setProperty('--glass-tint',((100-pct)/100).toFixed(3));
  document.documentElement.dataset.glassTransparency=String(pct);
}
function applyGlassPreset(value:unknown){
  const preset=typeof value==='string'&&value.trim()?value.trim():DEFAULT_GLASS_PRESET;
  document.documentElement.dataset.glassPreset=preset;
}
applyGlassTransparency(DEFAULT_GLASS_TRANSPARENCY);
applyGlassPreset(DEFAULT_GLASS_PRESET);

const run=(op:string,p?:any)=>api.invoke(op,p);
const round2=(v:number)=>Math.round(v*100)/100;

const PROXIMITY_ENTER_PX=40;
const PROXIMITY_LEAVE_PX=56;
const CONTROLS_COLLAPSE_MS=300;
const REGION_RETRY_MS=1000;

function distanceToRect(x:number,y:number,r:Rect):number{
  const dx=Math.max(r.x-x,0,x-(r.x+r.width));
  const dy=Math.max(r.y-y,0,y-(r.y+r.height));
  return Math.hypot(dx,dy);
}

function sameRegions(a:GlassRegion[],b:GlassRegion[]):boolean{
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++){
    const x=a[i],y=b[i];
    if(x===y)continue;
    if(x.x!==y.x||x.y!==y.y||x.width!==y.width||x.height!==y.height||x.radius!==y.radius)return false;
  }
  return true;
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

function Overlay({data,onError,error,clear}:{data:any;onError:(e:any)=>void;error:string;clear:()=>void}){
  const [near,setNear]=useState(false);
  const [focused,setFocused]=useState(false);
  const [dragging,setDragging]=useState(false);
  const [tipKey,setTipKey]=useState('');
  const [mask,setMask]=useState<CharacterMask&{id:string}>();
  const [maskPass,setMaskPass]=useState(0);
  const [particleKey,setParticleKey]=useState('');
  const [dockClosing,setDockClosing]=useState(false);

  const stageRef=useRef<HTMLDivElement>(null);
  const leaveTimer=useRef<number|undefined>(undefined);
  const nearRef=useRef(false);
  const focusedRef=useRef(false);
  const wasMiniOpen=useRef(false);
  const maskIncomplete=useRef(false);
  const maskReported=useRef('');
  const lastRegions=useRef<GlassRegion[]>([]);
  const lastGlassRects=useRef<GlassRect[]|undefined>(undefined);
  const lastDragDockKey=useRef<string>('');
  const syncRegionsRef=useRef<()=>void>(()=>{});
  const regionRetry=useRef<number|undefined>(undefined);

  const d=data.layout;
  const p:Rect=d.pet;
  const area:Rect=d.area;
  const {toolbar}=d.placement;
  const toolbarSide=(d.placement as {toolbarSide?:'above'|'below'}|undefined)?.toolbarSide;
  const menuOpen=Boolean(data.menuOpen??data.contextMenu);
  const notificationsOpen=Boolean(data.notificationsOpen??data.noticeExpanded);
  const compactBar=Boolean(data.state.settings.mini??data.compactBar);
  const noticeCount=data.state.settings.notifications?(data.noticeCount??data.state.notices.length):0;
  const reduced=Boolean(data.state.settings.reducedMotion||matchMedia('(prefers-reduced-motion: reduce)').matches);
  const hasActivity=Boolean(data.activity||(Array.isArray(data.activities)&&data.activities.length>0));

  const rawStatus=data.activity?.status??data.action??'idle';
  const petStatus:PetDockStatus=rawStatus==='waiting'||rawStatus==='unknown'?'waiting'
    :rawStatus==='error'?'error'
    :rawStatus==='working'||rawStatus==='thinking'?'working'
    :rawStatus==='done'?'done'
    :'idle';
  const localVisiblePet=useMemo(()=>!compactBar&&mask&&mask.id===data.character.id&&mask.bounds
    ?scaleRect(p,mask.bounds):p,[compactBar,mask,data.character.id,p.x,p.y,p.width,p.height]);
  const visiblePet=(d.placement as {visiblePet?:Rect}|undefined)?.visiblePet??localVisiblePet;
  const controlsOpen=!data.miniOpen&&(compactBar||near||focused||notificationsOpen||menuOpen);
  const center=visiblePet.x+visiblePet.width/2;
  const showBubble=Boolean(data.companionEnabled&&data.companionBubble&&!hasActivity&&!notificationsOpen&&!dragging&&!menuOpen&&!data.miniOpen);
  const bubbleTop=Math.min(visiblePet.y,toolbar.y);
  const placeBubbleBelow=bubbleTop-Math.max(area.y,0)<100;
  const bubbleBox=overlayRow(area,innerWidth,center,220);
  const errorBox=overlayRow(area,innerWidth,center,330);
  const errorTop=Math.max(0,Math.min(toolbar.y+46,area.y+area.height-84,innerHeight-84));

  const cancelCollapse=useCallback(()=>{
    if(leaveTimer.current!==undefined){
      clearTimeout(leaveTimer.current);
      leaveTimer.current=undefined;
    }
  },[]);

  const enterNear=useCallback(()=>{
    cancelCollapse();
    if(!nearRef.current){
      nearRef.current=true;
      setNear(true);
    }
  },[cancelCollapse]);

  const scheduleCollapse=useCallback((delay=CONTROLS_COLLAPSE_MS)=>{
    if(leaveTimer.current!==undefined)return;
    leaveTimer.current=window.setTimeout(()=>{
      leaveTimer.current=undefined;
      if(!focusedRef.current&&nearRef.current){
        nearRef.current=false;
        setNear(false);
      }
    },delay);
  },[]);

  const handleProximity=useCallback((inside:boolean)=>{
    if(inside)enterNear();
    else scheduleCollapse(CONTROLS_COLLAPSE_MS);
  },[enterNear,scheduleCollapse]);

  const handleFocusWithin=useCallback((isFocused:boolean)=>{
    focusedRef.current=isFocused;
    setFocused(isFocused);
    if(isFocused)cancelCollapse();
    else if(!nearRef.current)scheduleCollapse(CONTROLS_COLLAPSE_MS);
  },[cancelCollapse,scheduleCollapse]);

  const reportGlassRects=useCallback((rects:GlassRect[])=>{
    if(document.documentElement.dataset.material!=='dcomp')return;
    if(lastGlassRects.current&&sameGlassRects(lastGlassRects.current,rects))return;
    lastGlassRects.current=rects;
    void run('glass-rects',{rects}).catch(()=>{});
  },[]);

  useEffect(()=>{
    const offProximity=api.on('proximity',handleProximity);
    const offDragging=api.on('dragging',setDragging);
    const offVisibility=api.on('visibility',(vis:boolean)=>{
      if(!vis){reportGlassRects([]);return;}
      syncRegionsRef.current();
      // Showing the pet also retries its failed atlases, whose frames the measured region might clip.
      if(maskIncomplete.current){setMask(undefined);setMaskPass(n=>n+1);}
    });
    return ()=>{
      offProximity();
      offDragging();
      offVisibility();
      cancelCollapse();
      clearTimeout(regionRetry.current);
      regionRetry.current=undefined;
      reportGlassRects([]);
    };
  },[handleProximity,cancelCollapse,reportGlassRects]);

  useLayoutEffect(()=>{
    if(wasMiniOpen.current&&!data.miniOpen){
      enterNear();
      scheduleCollapse(500);
    }
    wasMiniOpen.current=Boolean(data.miniOpen);
  },[data.miniOpen,enterNear,scheduleCollapse]);

  useEffect(()=>{
    let canceled=false;
    const character:Character=data.character;
    maskIncomplete.current=false;
    async function measure(){
      const measured=await characterMask(character,data.action,()=>canceled).catch(err=>{
        if(!canceled)onError(err);
        return {...unmeasuredMask,complete:true};
      });
      if(canceled||!measured)return;
      maskIncomplete.current=!measured.complete;
      if(!measured.complete&&maskReported.current!==character.id){
        maskReported.current=character.id;
        onError(Error('角色圖集載入失敗'));
      }
      await run('character-bounds',{id:character.id,bounds:measured.bounds,complete:measured.complete});
      if(!canceled)setMask({id:character.id,bounds:measured.bounds,rows:measured.rows});
    }
    void measure().catch(err=>{if(!canceled)onError(err);});
    return ()=>{canceled=true;};
  },[data.character.id,maskPass]);

  const silhouette=useMemo(()=>compactBar?[]
    :silhouetteRows(mask,data.character.id).map(row=>scaleRect(p,row)),[mask,compactBar,data.character.id,p.x,p.y,p.width,p.height]);

  const dragDockKey=`${controlsOpen}:${toolbarSide??''}:${noticeCount>0||notificationsOpen}:${compactBar}`;

  const syncGlassRects=useCallback(()=>{
    if(document.documentElement.dataset.material!=='dcomp')return;
    const root=stageRef.current;
    if(!root||data.miniOpen||!data.state.settings.visible){
      lastDragDockKey.current='';
      reportGlassRects([]);
      return;
    }
    // During dragging, main.ts moves the window and its underlay together.
    // Skip redundant DOM reads & glass-rects IPC unless the dock layout itself flipped/changed.
    if(dragging&&lastGlassRects.current&&lastGlassRects.current.length>0&&lastDragDockKey.current===dragDockKey){
      return;
    }
    const rects:GlassRect[]=[];
    for(const node of root.querySelectorAll<HTMLElement>('[data-glass-id]')){
      const id=node.getAttribute('data-glass-id');
      if(!id)continue;
      const raw=node.getBoundingClientRect();
      if(raw.width<=1||raw.height<=1)continue;
      let rawLeft=raw.left,rawTop=raw.top,rawRight=raw.right,rawBottom=raw.bottom;
      if(node.dataset.glassUnscaled==='true'&&node.offsetWidth>0&&node.offsetHeight>0){
        const cx=raw.left+raw.width/2,cy=raw.top+raw.height/2;
        rawLeft=cx-node.offsetWidth/2;
        rawTop=cy-node.offsetHeight/2;
        rawRight=cx+node.offsetWidth/2;
        rawBottom=cy+node.offsetHeight/2;
      }
      const left=Math.max(0,rawLeft);
      const top=Math.max(0,rawTop);
      const right=Math.min(innerWidth,rawRight);
      const bottom=Math.min(innerHeight,rawBottom);
      const width=right-left;
      const height=bottom-top;
      if(width<=1||height<=1)continue;
      const rawRadius=Number(node.getAttribute('data-glass-radius')||'20')||20;
      const radius=round2(Math.max(0,Math.min(rawRadius,width/2,height/2)));
      rects.push({id,x:round2(left),y:round2(top),width:round2(width),height:round2(height),radius});
    }
    lastDragDockKey.current=dragDockKey;
    reportGlassRects(rects);
  },[data.miniOpen,data.state.settings.visible,dragging,dragDockKey,reportGlassRects]);

  const syncRegions=useCallback(()=>{
    const root=stageRef.current;
    if(!root)return;
    const rects:GlassRegion[]=[...silhouette];
    for(const node of root.querySelectorAll('[data-region]')){
      const raw=node.getBoundingClientRect();
      if(raw.width<=0||raw.height<=0)continue;
      const pad=Number(node.getAttribute('data-region-pad')||'0')||0;
      const x=Math.max(0,Math.floor(raw.x-pad));
      const y=Math.max(0,Math.floor(raw.y-pad));
      const right=Math.min(innerWidth,Math.ceil(raw.x+raw.width+pad));
      const bottom=Math.min(innerHeight,Math.ceil(raw.y+raw.height+pad));
      const width=right-x;
      const height=bottom-y;
      if(width<=0||height<=0)continue;
      const attrRadius=Number(node.getAttribute('data-region-radius')||'');
      const radius=Number.isFinite(attrRadius)&&attrRadius>0
        ?attrRadius
        :node.classList.contains('pet-rest-pill')?6:20;
      rects.push({x,y,width,height,radius});
    }
    if(!sameRegions(lastRegions.current,rects)){
      lastRegions.current=rects;
      run('regions',rects).then(()=>{regionRetry.current=undefined;},e=>{
        lastRegions.current=[];
        onError(e);
        if(regionRetry.current===undefined)regionRetry.current=window.setTimeout(()=>syncRegionsRef.current(),REGION_RETRY_MS);
      });
    }
    syncGlassRects();
  },[silhouette,onError,syncGlassRects]);
  syncRegionsRef.current=syncRegions;

  useLayoutEffect(()=>{
    syncRegions();
    const root=stageRef.current;
    if(!root)return;
    const observer=new ResizeObserver(syncRegions);
    for(const node of root.querySelectorAll('[data-region],[data-glass-id]'))observer.observe(node);
    window.addEventListener('resize',syncRegions);
    const frame=requestAnimationFrame(syncRegions);
    return ()=>{
      cancelAnimationFrame(frame);
      window.removeEventListener('resize',syncRegions);
      observer.disconnect();
    };
  },[syncRegions,controlsOpen,compactBar,dragging,data.miniOpen,noticeCount,notificationsOpen,tipKey,
    toolbar.x,toolbar.y,toolbar.width,toolbar.height,toolbarSide,
    p.x,p.y,p.width,p.height,visiblePet.x,visiblePet.y,visiblePet.width,visiblePet.height,
    showBubble,data.companionBubble,placeBubbleBelow,bubbleTop,bubbleBox.left,bubbleBox.width,
    error,errorBox.left,errorBox.width,errorTop,particleKey,dockClosing]);

  const [idleActions]=useState(()=>new IdleActionTimer(
    id=>void run('action',{id}).catch(()=>{}),
    ()=>document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches,
  ));
  useEffect(()=>idleActions.update({
    enabled:Boolean(data.state.settings.idleActions)&&!reduced,
    seconds:data.state.settings.idleFrequency,
    active:data.activeCount??0,
    blocked:Boolean(data.actionBlocked),
    visible:Boolean(data.state.settings.visible),
    character:data.character,
  }));
  useEffect(()=>()=>idleActions.stop(),[idleActions]);

  useEffect(()=>{
    if(dragging)cancelCollapse();
  },[dragging,cancelCollapse]);

  // 40px enter / 56px leave hysteresis around the visible character & Star-Orbit Dock anchor.
  const handleStagePointerMove=(e:React.PointerEvent<HTMLDivElement>)=>{
    if(compactBar||data.miniOpen||dragging)return;
    const distPet=distanceToRect(e.clientX,e.clientY,visiblePet);
    const distBar=distanceToRect(e.clientX,e.clientY,toolbar);
    const dockNode=stageRef.current?.querySelector<HTMLElement>('.star-orbit-bar');
    const distDock=dockNode?distanceToRect(e.clientX,e.clientY,dockNode.getBoundingClientRect()):Infinity;
    const dist=Math.min(distPet,distBar,distDock);
    if(!nearRef.current){
      if(dist<=PROXIMITY_ENTER_PX)enterNear();
    }else if(dist<=PROXIMITY_LEAVE_PX){
      cancelCollapse();
    }else{
      scheduleCollapse(CONTROLS_COLLAPSE_MS);
    }
  };

  return <div
    className="stage"
    data-reduced-motion={reduced||undefined}
    ref={stageRef}
    onPointerMove={handleStagePointerMove}
    onPointerLeave={()=>{if(!dragging)scheduleCollapse(CONTROLS_COLLAPSE_MS);}}
    onTransitionEnd={syncRegions}
    onClickCapture={e=>{
      if(!menuOpen||e.button===2)return;
      e.preventDefault();
      e.stopPropagation();
      run('menu-close').catch(onError);
    }}>
    {!compactBar&&<PetView data={data} dragging={dragging} onError={onError} onParticlesChange={setParticleKey}/>}
    {!data.miniOpen&&<PetArcControls
      open={controlsOpen}
      compactBar={compactBar}
      miniOpen={Boolean(data.miniOpen)}
      menuOpen={menuOpen}
      notificationsOpen={notificationsOpen}
      noticeCount={noticeCount}
      toolbar={toolbar}
      pet={p}
      silhouette={visiblePet}
      toolbarSide={toolbarSide}
      status={petStatus}
      onError={onError}
      onFocusWithinChange={handleFocusWithin}
      onHoverChange={handleProximity}
      onTipChange={setTipKey}
      reduced={reduced}
      onClosingChange={setDockClosing}/>}
    {showBubble&&<aside
      className="pet-caption codex-glass glass"
      role="status"
      data-region
      data-region-pad="6"
      data-region-radius="18"
      data-glass-id="pet-caption"
      data-glass-radius="18"
      style={{
        ...bubbleBox,
        ...(placeBubbleBelow?{top:toolbar.y+46}:{bottom:innerHeight-bubbleTop+5}),
      }}>
      {data.companionBubble}
    </aside>}
    {error&&<div
      data-region
      data-region-pad="4"
      data-region-radius="16"
      data-glass-id="overlay-error"
      data-glass-radius="16"
      className="error codex-glass glass"
      role="alert"
      style={{...errorBox,top:errorTop}}>
      {error}
      <button type="button" aria-label="關閉提示" onClick={clear}><Icon name="close"/></button>
    </div>}
  </div>;
}

function App(){
  const [data,setData]=useState<any>();
  const {error,onError,clear}=useErrorBanner();
  const [windowVisible,setWindowVisible]=useState<boolean>();

  useEffect(()=>{
    const off=api.on('state',setData);
    const layout=api.on('layout',v=>setData((d:any)=>d?{...d,layout:v}:d));
    void run('snapshot').then(initial=>setData((current:any)=>current??initial)).catch(()=>onError(Error('無法讀取桌寵狀態')));
    const visibility=view==='card'?api.on('visibility',setWindowVisible):undefined;
    return ()=>{off();layout();visibility?.();};
  },[onError]);

  const font=data?.fonts?.font??data?.state?.settings?.font;
  const fontSize=data?.state?.settings?.fontSize;
  const loaded=data!==undefined;
  const glassTransparency=data?.glassTransparency;
  const glassPreset=data?.glassPreset;

  useLayoutEffect(()=>{
    if(!loaded)return;
    applyGlassTransparency(glassTransparency??DEFAULT_GLASS_TRANSPARENCY);
    applyGlassPreset(glassPreset??DEFAULT_GLASS_PRESET);
  },[loaded,glassTransparency,glassPreset]);

  useLayoutEffect(()=>{
    if(!loaded)return;
    if(font)document.documentElement.style.setProperty('--font',font);
    if(fontSize)document.documentElement.style.setProperty('--size',fontSize+'px');
  },[loaded,font,fontSize]);

  const reducedMotion=Boolean(data?.state?.settings?.reducedMotion);
  useLayoutEffect(()=>{
    document.documentElement.toggleAttribute('data-reduced-motion',reducedMotion);
  },[reducedMotion]);

  // The card window is never throttled, so its shimmer must not run while nobody can see it.
  const shimmering=view==='card'&&!reducedMotion&&!animationsHidden(windowVisible,data?.state?.settings?.visible)&&
    Boolean(data?.activities?.some((item:{status:string})=>['thinking','working'].includes(item.status)));
  useEffect(()=>{
    if(!shimmering||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    return startShimmer(document.documentElement.style);
  },[shimmering]);

  // Opening the menu focuses its first item by script; only real key use may show the focus ring.
  const cardMenuOpen=view==='card'&&Boolean(data?.menuOpen??data?.contextMenu);
  useEffect(()=>{
    if(!cardMenuOpen)return;
    const root=document.documentElement;
    const keyboard=(e:KeyboardEvent)=>{
      if(['ArrowUp','ArrowDown','Home','End','Tab'].includes(e.key))root.toggleAttribute('data-keyboard',true);
    };
    const pointer=()=>root.removeAttribute('data-keyboard');
    document.addEventListener('keydown',keyboard,true);
    document.addEventListener('pointerdown',pointer,true);
    return ()=>{
      document.removeEventListener('keydown',keyboard,true);
      document.removeEventListener('pointerdown',pointer,true);
      pointer();
    };
  },[cardMenuOpen]);

  if(!data)return null;

  return <>
    {view==='card'
      ?<CardView data={data} onError={onError} error={error} clear={clear}/>
      :view==='mini'
      ?<MiniView data={data}/>
      :view==='settings'
      ?<SettingsView data={data} onError={onError}/>
      :view==='companion'
      ?<CompanionView data={data.companion} sendKey={data.state.settings.sendKey} avatarDataUri={data.avatarDataUri}/>
      :<Overlay data={data} onError={onError} error={error} clear={clear}/>}
    {view&&view!=='overlay'&&view!=='card'&&error&&<div className="error" role="alert" onClick={clear}>{error}</div>}
  </>;
}

document.title=view==='card'?'Gemini 桌寵 · 浮動卡片'
  :view==='mini'?'Gemini 桌寵 · 快速聊天'
  :view==='settings'?'Gemini 桌寵 · 設定'
  :view==='companion'?'Gemini 桌寵 · 碎碎念'
  :'Gemini 桌寵';

createRoot(document.getElementById('app')!).render(<App/>);

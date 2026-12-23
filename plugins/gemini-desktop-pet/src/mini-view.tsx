import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ContextItem,FileTransferSource,Project} from './bridge';
import {PromptFields} from './prompt-fields';
import {transferPlan} from './file-transfer';
import {Icon} from './icons';
import {conversationTitle} from './core';
import type {ChatReceipt} from './chat-receipts';
import {miniComposerChromeHeight,miniComposerMaxHeight,miniDraftMinHeight,notificationWidth,type Rect} from './geometry';

const run=(op:string,p?:unknown)=>window.pet.invoke(op,p);
const round2=(v:number)=>Math.round(v*100)/100;
const entries=[['file','檔案'],['folder','資料夾'],['mention','提及'],['operation','操作'],['browser','瀏覽器']] as const;
const COMPACT_MIN_HEIGHT=40;
const COMPACT_RADIUS=20;
const EXPANDED_RADIUS=20;
const ACRYLIC_RADIUS=8;
const isAcrylicMaterial=()=>document.documentElement.dataset.material==='acrylic';
const isDcompMaterial=()=>document.documentElement.dataset.material==='dcomp';
const clipRadiusFor=(compact:boolean)=>isAcrylicMaterial()?ACRYLIC_RADIUS:(compact?COMPACT_RADIUS:EXPANDED_RADIUS);

interface GlassRect {
 id:string;
 x:number;
 y:number;
 width:number;
 height:number;
 radius:number;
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

type Row=ContextItem|(Project&{disabled?:boolean})|{id:string;label:string;projectCategory:true;disabled:boolean};
type Menu='plus'|'mention'|'operation'|'browser'|'project'|'prompt'|null;
export type TransferState={busy:true}|{busy:false;items:ContextItem[];code?:string};

function attachmentMessage(code?:string){
 switch(code){
  case 'file-too-large':return '檔案超過此格式的大小上限';
  case 'media-limit':return '每則訊息最多 5 個附件，合計最多 20 MiB';
  case 'media-type-unverified':return '此附件格式尚未開放';
  case 'file-transfer-unverified':return '此加入附件方式尚未開放';
  case 'invalid-pdf-attachment':return '無法辨識這個 PDF';
  case 'model-media-unavailable':return '目前模型無法確認支援這種附件';
  case 'media-artifact-unavailable':return '附件上傳失敗，草稿已保留';
  case 'media-buffer-limit':return '附件暫存已滿，請先移除未使用的附件';
  case 'attachment-reconnect':case 'context-expired':return '附件或提及已失效，請重新選取';
  default:return '無法加入所選附件';
 }
}
const release=(items:ContextItem[])=>{
 const ids=items.filter(item=>item.kind==='file').map(item=>item.id);
 if(ids.length)void run('release-media',{ids}).catch(()=>{});
};
const inlineContext=(item:ContextItem)=>item.kind==='mention'||item.kind==='operation';

// Whether the open menu keeps Enter and Send for itself. A list opened by typing
// @ or / that has loaded without anything to pick is ordinary text, not a choice.
export function menuHoldsSend(menu:Menu,list:{typed:boolean;loaded:boolean;selectable:boolean}):boolean{
 if((menu==='mention'||menu==='operation')&&list.typed&&list.loaded)return list.selectable;
 return menu!==null;
}

// A card reply that could not be sent arrives as a draft. The card has already
// cleared it, so it joins a draft kept here instead of being dropped.
export function mergeFallbackDraft(current:string,fallback:string):string{
 return current.trim()?current.replace(/\n$/,'')+'\n'+fallback:fallback;
}

interface ComposerState {target?:string;receipt?:{operationId:string;status:string};}
// Whether the mini chat now addresses another conversation than the one its draft
// was written for. A new chat that has just been created is still the same one.
export function draftBelongsElsewhere(before:ComposerState,now:ComposerState):boolean{
 if(before.target===now.target)return false;
 const created=before.target===undefined&&['pending','unknown'].includes(before.receipt?.status??'')&&
  now.receipt?.operationId===before.receipt?.operationId&&now.receipt?.status==='confirmed';
 return !created;
}
const composerClip=(radius:number)=>`inset(0px round ${radius}px)`;
function toolbarClip(panel:HTMLElement,anchor:Rect,radius:number){
 const {width,height}=panel.getBoundingClientRect();
 const left=Math.max(0,anchor.x),top=Math.max(0,anchor.y);
 const right=Math.max(0,width-anchor.x-anchor.width),bottom=Math.max(0,height-anchor.y-anchor.height);
 return `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`;
}

export function MiniView({data}:{data:any}){
 const [text,setText]=useState<string>(()=>typeof data.miniDraft==='string'?data.miniDraft:'');
 const [items,setItems]=useState<ContextItem[]>([]);
 const [project,setProject]=useState<Project|null>(null);
 const [menu,setMenu]=useState<Menu>(null);
 const [query,setQuery]=useState('');
 const [results,setResults]=useState<{key:string;rows:Row[];failed:boolean}>();
 const [highlight,setHighlight]=useState(-1);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [inFlightNotice,setInFlightNotice]=useState(false);
 const [prompt,setPrompt]=useState<ContextItem>();
 const [importing,setImporting]=useState(false);
 const [draftHeight,setDraftHeight]=useState(miniDraftMinHeight);
 const [fadeBelow,setFadeBelow]=useState(false);
 const [checking,setChecking]=useState(false);

 const list=useRef<HTMLDivElement>(null);
 const input=useRef<HTMLTextAreaElement>(null);
 const pending=useRef(false);
 const composing=useRef(false);
 const trigger=useRef<{start:number;end:number}|null>(null);
 const unconfirmedDrafts=useRef(new Map<string,{text:string;attached:string[]}>());
 const generation=useRef(data.bridgeGeneration);
 const appliedMiniDraft=useRef<string|undefined>(typeof data.miniDraft==='string'&&data.miniDraft?data.miniDraft:undefined);
 const receipt=data.receipt as ChatReceipt|undefined;
 const composer=useRef<ComposerState>({target:data.miniTarget,receipt});
 const otherDrafts=useRef(new Map<string,{text:string;items:ContextItem[];project:Project|null}>());
 const panel=useRef<HTMLElement>(null);
 const opening=useRef<Animation|undefined>(undefined);
 const closing=useRef(false);
 const reduced=useRef(false);
 const wasMiniOpen=useRef<boolean>(Boolean(data.miniOpen));
 const lastGlassRects=useRef<GlassRect[]|undefined>(undefined);

 const reportGlassRects=(rects:GlassRect[])=>{
  if(!isDcompMaterial())return;
  if(lastGlassRects.current&&sameGlassRects(lastGlassRects.current,rects))return;
  lastGlassRects.current=rects;
  void run('glass-rects',{rects}).catch(()=>{});
 };

 const syncGlassRects=()=>{
  if(!isDcompMaterial())return;
  const node=panel.current;
  if(!node||closing.current){
   reportGlassRects([]);
   return;
  }
  const rect=node.getBoundingClientRect();
  if(rect.width<=2||rect.height<=2){
   reportGlassRects([]);
   return;
  }
  const w=round2(Math.min(Math.max(innerWidth,rect.width),rect.width));
  const h=round2(Math.min(Math.max(innerHeight,rect.height),rect.height));
  const r=round2(Math.max(0,Math.min(COMPACT_RADIUS,w/2,h/2)));
  reportGlassRects([{
   id:'mini-shell',
   x:round2(Math.max(0,rect.left)),
   y:round2(Math.max(0,rect.top)),
   width:w,
   height:h,
   radius:r,
  }]);
 };

 reduced.current=data.state.settings.reducedMotion||matchMedia('(prefers-reduced-motion: reduce)').matches;
 const inFlight=busy||pending.current||data.miniBusy===true;
 const hasDraft=!!(text||items.length||project);

 const state=data.miniTarget?data.state.conversations[data.miniTarget]?.state:undefined;
 const active=['working','thinking','waiting','unknown'].includes(state);
 const canProject=!active&&(data.miniTarget?data.capabilities.projectRouter.move:data.capabilities.projectRouter.apply);
 const canSend=!data.miniPreviousSend&&(data.miniTarget?data.capabilities.send:data.capabilities.createWithoutProject);
 const canListProjects=data.capabilities.projectRouter.list;
 const canBrowser=!!data.miniTarget&&data.capabilities.nativePlus.browser;
 const availableEntries=entries.filter(([kind])=>kind==='browser'?canBrowser:data.capabilities.nativePlus[kind]);
 const unavailable=canSend||data.miniPreviousSend?'':!data.health.bridge?.ok?'尚未連上 Bridge':
  data.health['bridge-native']?.ok===false?'尚未連上 Antigravity':
  data.miniTarget?'暫時無法回覆此對話':'目前無法建立新對話';
 const canQuery=menu==='project'?canProject&&canListProjects:menu==='browser'?canBrowser:menu&&menu!=='plus'&&menu!=='prompt'&&data.capabilities.nativePlus[menu];
 const queryKey=JSON.stringify([menu,query,project?.id,data.miniTarget,canQuery,canProject,canListProjects]);
 const candidates=results?.key===queryKey?results.rows:[];
 const menuHolds=menuHoldsSend(menu,{typed:!!trigger.current,loaded:results?.key===queryKey,
  selectable:candidates.some(row=>!('disabled' in row&&row.disabled))});
 const remaining=5-items.filter(item=>item.kind==='file').length;
 const transferCapacity=useRef<(source:FileTransferSource)=>number>(()=>0);
 transferCapacity.current=source=>canSend&&!busy&&!importing&&menu!=='prompt'&&data.capabilities.fileTransfers?.includes(source)?remaining:0;

 const {area,scaleFactor}=data.layout;
 const width=notificationWidth(area.width,scaleFactor);
 const inlineItems=items.filter(inlineContext),attachments=items.filter(item=>!inlineContext(item));
 const showReceipt=!!receipt&&!receipt.dismissed&&(receipt.status==='confirmed'||data.miniUnknown);
 const mode=menu?'menu':attachments.length||project||message||busy||importing||data.miniPreviousSend||showReceipt||inFlightNotice||unavailable&&text?'details':'compact';
 const chromeHeight=Math.max(12,Math.min(miniComposerChromeHeight,COMPACT_MIN_HEIGHT-miniDraftMinHeight));
 const maxDraftHeight=Math.max(miniDraftMinHeight,Math.min(miniComposerMaxHeight,area.height)-chromeHeight);
 const height=mode==='compact'?Math.min(Math.max(COMPACT_MIN_HEIGHT,draftHeight+chromeHeight),area.height):undefined;

 const liveRef=useRef({inFlight,importing,hasDraft,mode,height});
 liveRef.current={inFlight,importing,hasDraft,mode,height};

 const restoreInteractive=()=>{
  const node=panel.current;
  if(node)node.inert=false;
  closing.current=false;
  requestAnimationFrame(()=>{input.current?.focus();});
 };

 const closeWindow=async(keepDraft:boolean)=>{
  const node=panel.current;
  if(!node||closing.current)return;
  if(liveRef.current.importing)return;
  if(liveRef.current.inFlight||pending.current){
   setInFlightNotice(true);
   return;
  }
  trigger.current=null;
  setPrompt(undefined);
  setMenu(null);
  setQuery('');
  closing.current=true;
  node.inert=true;
  reportGlassRects([]);
  let exitClip:Animation|undefined;
  let exitControls:Animation|undefined;
  try{
   if(!reduced.current){
    const anchor=await run('mini-motion-origin',{exit:true}) as Rect;
    const radius=clipRadiusFor(liveRef.current.mode==='compact');
    const start=getComputedStyle(node).clipPath;
    opening.current?.cancel();
    exitControls=node.querySelector('.mini-composer')?.animate({opacity:[1,0]},{duration:75,fill:'forwards'});
    exitClip=node.animate(
     {clipPath:[start==='none'?composerClip(radius):start,toolbarClip(node,anchor,radius)]},
     {duration:105,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'}
    );
    await exitClip.finished;
   }
  }finally{
   const keepOthers=!keepDraft&&otherDrafts.current.size>0;
   const latest=[...otherDrafts.current.keys()].at(-1);
   const next=latest==='new'?undefined:latest;
   const result=await run('mini-close',keepDraft?{keepDraft:true}:keepOthers?{keepDraft:true,finished:true,next}:undefined).catch(()=>undefined);
   if(keepDraft||keepOthers||result?.ok===false){
    exitClip?.cancel();
    exitControls?.cancel();
    node.inert=false;
    closing.current=false;
    if(result?.inFlight)setInFlightNotice(true);
   }
  }
 };

 const requestClose=()=>{
  if(liveRef.current.importing)return;
  if(liveRef.current.inFlight||pending.current){
   setInFlightNotice(true);
   return;
  }
  void closeWindow(liveRef.current.hasDraft).catch(()=>{});
 };

 const clearDraft=()=>{
  if(liveRef.current.inFlight||pending.current||liveRef.current.importing)return;
  if(items.length)release(items);
  trigger.current=null;
  setText('');
  setItems([]);
  setProject(null);
  setMessage('');
  setMenu(null);
  setPrompt(undefined);
  setQuery('');
  setInFlightNotice(false);
  input.current?.focus();
 };

 useEffect(()=>{
  if(!inFlight)setInFlightNotice(false);
 },[inFlight]);

 useEffect(()=>{
  if(typeof data.miniDraft==='string'&&data.miniDraft&&data.miniDraft!==appliedMiniDraft.current){
   appliedMiniDraft.current=data.miniDraft;
   setText(current=>mergeFallbackDraft(current,data.miniDraft));
   requestAnimationFrame(()=>{
    const field=input.current;
    if(!field)return;
    field.focus();
    field.setSelectionRange(field.value.length,field.value.length);
   });
  }else if(!data.miniDraft){
   appliedMiniDraft.current=undefined;
  }
 },[data.miniDraft,data.miniTarget]);

 useLayoutEffect(()=>{
  const node=panel.current;
  if(!node)return;
  let disposed=false;
  const enter=async()=>{
   const anchor=reduced.current?undefined:await run('mini-motion-origin') as Rect;
   if(disposed)return;
   const enterRadius=clipRadiusFor(true);
   const clip=anchor&&node.animate({clipPath:[toolbarClip(node,anchor,enterRadius),composerClip(enterRadius)]},
    {duration:135,easing:'cubic-bezier(.2,.75,.25,1)'});
   const controls=clip&&node.querySelector('.mini-composer')?.animate(
    [{opacity:.4},{opacity:1}],{duration:105});
   for(const motion of [clip,controls])if(motion){motion.pause();motion.currentTime=0;}
   opening.current=clip||undefined;
   await run('mini-ready');
   if(disposed||closing.current){controls?.cancel();return;}
   clip?.play();controls?.play();
   requestAnimationFrame(syncGlassRects);
  };
  void enter().catch(()=>run('mini-close'));
  return ()=>{disposed=true;opening.current?.cancel();};
 },[]);

 useEffect(()=>{
  input.current?.focus();
  const offOutside=window.pet.on('outside',()=>{requestClose();});
  const onResize=()=>{requestAnimationFrame(syncGlassRects);};
  window.addEventListener('resize',onResize);
  const offVisibility=window.pet.on('visibility',(visible:boolean)=>{
   if(!visible){reportGlassRects([]);return;}
   restoreInteractive();
   void run('mini-layout',{mode:liveRef.current.mode,height:liveRef.current.height})
    .then(()=>requestAnimationFrame(syncGlassRects))
    .catch(()=>{});
   requestAnimationFrame(syncGlassRects);
  });
  return ()=>{window.removeEventListener('resize',onResize);offOutside();offVisibility();reportGlassRects([]);};
 },[]);

 useEffect(()=>{
  const opened=Boolean(data.miniOpen);
  if(opened&&!wasMiniOpen.current)restoreInteractive();
  wasMiniOpen.current=opened;
 },[data.miniOpen]);

 useEffect(()=>window.pet.onFileTransfer((source,hasText)=>transferPlan({
  source,hasText,slots:pending.current?0:transferCapacity.current(source),
 }),event=>{
  setImporting(event.busy);
  if(event.busy)return;
  setItems(previous=>[...previous,...event.items]);
  setMessage(event.code?attachmentMessage(event.code):'');
 }),[data.bridgeGeneration]);

 // A draft belongs to one conversation. It is set aside before the composer is
 // shown for another one, and returns with its own.
 useLayoutEffect(()=>{
  const before=composer.current,now={target:data.miniTarget as string|undefined,receipt};
  composer.current=now;
  if(!draftBelongsElsewhere(before,now))return;
  if(hasDraft)otherDrafts.current.set(before.target??'new',{text,items,project});
  // The same words can fail again for the next conversation.
  appliedMiniDraft.current=undefined;
  const kept=otherDrafts.current.get(now.target??'new');
  otherDrafts.current.delete(now.target??'new');
  setText(kept?.text??'');setItems(kept?.items??[]);setProject(kept?.project??null);
  setMessage('');setMenu(null);setPrompt(undefined);setQuery('');trigger.current=null;
 },[data.miniTarget,receipt?.operationId,receipt?.status]);

 useLayoutEffect(()=>{
  if(generation.current===data.bridgeGeneration)return;
  generation.current=data.bridgeGeneration;
  if(items.length||prompt||importing)setMessage(attachmentMessage('attachment-reconnect'));
  setItems([]);setPrompt(undefined);setMenu(null);setResults(undefined);setImporting(false);trigger.current=null;
  for(const [key,draft] of otherDrafts.current){
   draft.items=[];
   if(!draft.text&&!draft.project)otherDrafts.current.delete(key);
  }
 },[data.bridgeGeneration]);

 useEffect(()=>{
  const draft=receipt&&unconfirmedDrafts.current.get(receipt.operationId);
  if(!draft||receipt.status==='pending'||receipt.status==='unknown'&&!receipt.dismissed)return;
  unconfirmedDrafts.current.delete(receipt.operationId);
  if(receipt.status!=='confirmed')return;
  setText(value=>value===draft.text?'':value);
  setItems(old=>old.filter(item=>!draft.attached.includes(item.id)));
  setProject(null);setMessage('已送達 Antigravity');
 },[receipt?.operationId,receipt?.status,receipt?.dismissed]);

 const updateFade=(field:HTMLTextAreaElement)=>setFadeBelow(field.scrollHeight-field.clientHeight-field.scrollTop>1);
 useLayoutEffect(()=>{
  const field=input.current;
  if(!field||mode!=='compact')return;
  const previousHeight=field.style.height,previousScroll=field.scrollTop;
  // Measuring at zero height otherwise adds a scrollbar and wraps a fitting line.
  field.style.overflowY='hidden';
  field.style.height='0px';
  const nextHeight=text?Math.max(miniDraftMinHeight,Math.min(maxDraftHeight,field.scrollHeight)):miniDraftMinHeight;
  field.style.height=previousHeight;
  field.style.overflowY='';
  field.scrollTop=previousScroll;
  setDraftHeight(nextHeight);
 },[mode,text,width,maxDraftHeight,inlineItems.length,availableEntries.length,data.state.settings.fontSize]);

 useLayoutEffect(()=>{
  if(mode==='compact'&&input.current)updateFade(input.current);
 },[mode,text,width,draftHeight,inlineItems.length]);

 useEffect(()=>{
  void run('mini-layout',{mode,height})
   .then(()=>requestAnimationFrame(syncGlassRects))
   .catch(()=>{});
 },[mode,height]);

 useLayoutEffect(()=>{
  if(!isDcompMaterial())return;
  const node=panel.current;
  if(!node)return;
  syncGlassRects();
  const observer=new ResizeObserver(syncGlassRects);
  observer.observe(node);
  const frame=requestAnimationFrame(syncGlassRects);
  return ()=>{
   cancelAnimationFrame(frame);
   observer.disconnect();
  };
 },[mode,height,menu,data.miniOpen]);

 useEffect(()=>{
  setResults(undefined);setHighlight(-1);
  if(!menu||menu==='plus'||menu==='prompt')return;
  let canceled=false;
  const timer=setTimeout(async()=>{
   let rows:Row[]=[],failed=false;
   try{
    if(canQuery){
     const response=menu==='project'?await run('projects'):await run('context-candidates',{kind:menu,query,projectId:project?.id});
     if(Array.isArray(response))rows=response;
    }
   }catch{failed=true;}
   if(canceled)return;
   if(menu==='project')rows=(rows as Project[]).filter(p=>p.kind!=='outside'&&p.name.toLowerCase().includes(query.toLowerCase())).map(p=>({...p,disabled:p.canApply!==true}));
   if(menu==='mention'&&canProject&&canListProjects&&(!query||/^(?:project|專案)$/i.test(query)))rows=[{id:'select-project',label:'專案',projectCategory:true,disabled:false},...rows];
   setResults({key:queryKey,rows,failed});setHighlight(rows.findIndex(row=>!('disabled' in row&&row.disabled)));
  },query?85:0);
  return()=>{canceled=true;clearTimeout(timer);};
 },[queryKey]);

 useEffect(()=>{list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});},[highlight]);

 const moveHighlight=(direction:number)=>setHighlight(current=>{if(!candidates.length)return -1;const start=current<0&&direction<0?0:current;for(let step=1;step<=candidates.length;step++){const index=(start+direction*step+candidates.length*2)%candidates.length,row=candidates[index];if(!('disabled' in row&&row.disabled))return index;}return -1;});
 const finishChoice=()=>{const at=trigger.current;if(at){setText(value=>value.slice(0,at.start)+value.slice(at.end));trigger.current=null;}setPrompt(undefined);setMenu(null);setQuery('');input.current?.focus();};
 const addContext=(item:ContextItem)=>{setItems(old=>old.some(x=>x.id===item.id)?old:[...old,item]);finishChoice();};
 const removeContext=(item:ContextItem)=>{
  release([item]);setItems(old=>old.filter(x=>x.id!==item.id));input.current?.focus();
 };
 const cancelPrompt=()=>{trigger.current=null;finishChoice();};
 const choose=(item:Row)=>{
  if('disabled' in item&&item.disabled)return;
  if('projectCategory' in item){setQuery('');setMenu('project');return;}
  if('category' in item&&item.category){setQuery(item.category);return;}
  if('promptArguments' in item&&item.promptArguments?.length){setPrompt(item);setMenu('prompt');return;}
  if(menu==='project'){setProject(item as Project);finishChoice();return;}
  addContext(item as ContextItem);
 };

 const submit=async()=>{
  if(menuHolds||pending.current||importing||data.miniUnknown||!canSend||!text.trim()&&!items.length)return;
  const sent=text,attached=items.map(item=>item.id);
  trigger.current=null;
  pending.current=true;setBusy(true);setMenu(null);setInFlightNotice(false);setMessage('傳送中…');
  try{
   const result=await run('send',{text:sent,contextIds:attached,projectId:project?.id,bridgeGeneration:generation.current});
   if(result.status==='confirmed'){
    release(items);
    setText(value=>value===sent?'':value);setItems(old=>old.filter(item=>!attached.includes(item.id)));
    setProject(null);setMessage('已送達 Antigravity');
   }else if(result.status==='unknown'){
    unconfirmedDrafts.current.set(result.id,{text:sent,attached});
    setMessage('');
   }
   else if(result.code==='mcp-prompt-changed')setMessage('MCP 提示已變更，請移除後重新選取');
   else if(result.code==='mcp-prompt-unavailable'||result.code==='invalid-prompt-result')setMessage('無法取得 MCP 提示，草稿已保留');
   else if(result.code==='mcp-prompt-unverified')setMessage('這個 MCP 提示尚未開放，草稿已保留');
   else if(result.code==='system-command-unavailable'||result.code==='system-command-unverified')setMessage('內建指令目前不可用，請移除後重新選取');
   else if(result.code==='browser-chrome-not-ready')setMessage('請先在 Chrome 的 chrome://inspect/#remote-debugging 啟用遠端偵錯，再重試');
   else if(result.code==='browser-command-unavailable')setMessage('瀏覽器指令已變更，請移除後重新選取');
   else if(result.code?.startsWith('browser-'))setMessage('目前對話無法使用瀏覽器，草稿已保留');
   else if(['media-limit','media-type-unverified','model-media-unavailable','media-artifact-unavailable','context-expired'].includes(result.code))setMessage(attachmentMessage(result.code));
   else setMessage('傳送失敗，文字已保留');
  }catch{setMessage('傳送失敗，文字已保留');}
  finally{pending.current=false;setBusy(false);input.current?.focus();}
 };

 const entry=async(kind:typeof entries[number][0])=>{
  trigger.current=null;setQuery('');
  if(kind!=='file'&&kind!=='folder'){setMenu(kind);return;}
  if(importing||pending.current)return;
  if(kind==='file'&&remaining<=0){setMessage(attachmentMessage('media-limit'));return;}
  setMenu(null);setImporting(true);
  const openedAt=generation.current;
  try{
   const result=await run('attach',{kind});
   if(openedAt!==generation.current)return;
   if(result?.item){setItems(old=>[...old,result.item]);setMessage('');}
   else if(result?.code)setMessage(attachmentMessage(result.code));
  }catch{if(openedAt===generation.current)setMessage(kind==='file'?'無法附加所選檔案':'無法附加所選資料夾');}
  finally{if(openedAt===generation.current){setImporting(false);input.current?.focus();}}
 };

 const receiptAction=async(op:'check-receipt'|'open-receipt'|'dismiss-receipt')=>{
  if(!receipt||checking)return;
  setChecking(true);
  try{await run(op,{id:receipt.operationId});}
  catch{setMessage('目前無法核對傳送結果');}
  finally{setChecking(false);}
 };

 const title=data.miniTarget?conversationTitle(data.miniTarget,data.state.conversations[data.miniTarget]?.title)??'未命名對話':'新對話 · '+(project?.name??'無專案');
 const status=busy?'傳送中…':importing?'加入附件中…':data.miniPreviousSend?'上一筆傳送仍在處理':
  data.miniUnknown?receipt?.status==='pending'?'正在等待 Antigravity 回執':'上一筆傳送結果未確認':
  unavailable||message||(showReceipt?'上一筆已由 Antigravity 接受':'');
 const sendDisabled=!!(menuHolds||busy||importing||data.miniUnknown||!canSend||!text.trim()&&!items.length);
 const sendHint=menuHolds?'請先完成選取':busy||importing||data.miniPreviousSend||data.miniUnknown||unavailable?status:
  sendDisabled?'請先輸入訊息':'傳送訊息 ('+(data.state.settings.sendKey==='ctrl-enter'?'Ctrl + Enter':'Enter')+')';
 const emptyHint=!canQuery?'目前無法使用這項功能':results?.key!==queryKey?'搜尋中…':
  results.failed?'未能載入，請稍後再試':query?'找不到符合的項目':'目前沒有可選項目';
 const closeButton=<button type="button" className="mini-close" aria-label={hasDraft?'收合並保留草稿':'關閉迷你聊天'}
  disabled={importing} onClick={requestClose}><Icon name="close" size={15}/></button>;

 const selectByKey=(e:React.KeyboardEvent)=>{
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   e.preventDefault();moveHighlight(e.key==='ArrowDown'?1:-1);
  }else if((e.key==='Enter'||e.key==='Tab'&&!e.shiftKey)&&candidates[highlight]){
   e.preventDefault();if(!e.repeat)choose(candidates[highlight]);
  }else if(e.key==='Enter')e.preventDefault();
 };
 const cancelMenu=()=>{composing.current=false;cancelPrompt();};

 const acrylic=isAcrylicMaterial();
 const dcomp=isDcompMaterial();
 const shellStyle:React.CSSProperties=acrylic||dcomp?{width:'100%',height:'100%'}:{width,height};

 return <section ref={panel} className={'mini-shell mini-input codex-glass glass '+mode} data-reduced-motion={reduced.current||undefined} style={shellStyle} aria-label={title}
  onKeyDown={e=>{
   if(e.key!=='Escape'||e.defaultPrevented||e.nativeEvent.isComposing||composing.current||e.keyCode===229)return;
   e.preventDefault();
   if(e.repeat)return;
   if(menu)cancelMenu();
   else requestClose();
  }}>
 {mode!=='compact'&&<header><span title={title}>{title}</span>{closeButton}</header>}
 {(project||attachments.length>0)&&<div className="context-chips">
  {project&&<button type="button" className="context-chip" disabled={busy} onClick={()=>setProject(null)} aria-label="移除專案">
   <Icon name="folder" size={15}/><span>{project.name}</span><Icon name="close" size={14}/>
  </button>}
  {attachments.map(item=><button type="button" key={item.id} className="context-chip" disabled={busy} onClick={()=>removeContext(item)} aria-label={'移除 '+item.label} title={item.label}>
   <Icon name={item.kind==='folder'?'folder':'file'} size={15}/><span>{item.label}</span><Icon name="close" size={14}/>
  </button>)}
 </div>}
 <div className="mini-composer">
 {(!availableEntries.length&&!menu)?null:<button type="button" className="round" aria-label={menu?'關閉選單':'加入內容'} aria-expanded={!!menu}
  disabled={busy||importing}
  onClick={()=>menu?cancelMenu():setMenu('plus')}><Icon name={menu?'down':'plus'} size={16}/></button>}
 {inlineItems.length>0&&<div className="inline-context">{inlineItems.map(item=><button type="button" key={item.id} className="inline-context-item"
  disabled={busy} onClick={()=>removeContext(item)} aria-label={'移除 '+item.label} title={item.label}>
  <span aria-hidden="true">{item.kind==='mention'?'@':'/'}</span><span>{item.label}</span><Icon name="close" size={13}/>
 </button>)}</div>}
 <textarea ref={input} style={mode==='compact'?{height:draftHeight}:undefined}
  data-fade-below={mode==='compact'&&fadeBelow?'true':undefined} onScroll={e=>updateFade(e.currentTarget)}
  autoFocus readOnly={menu==='prompt'} maxLength={16000} aria-label="訊息" aria-describedby={status?'mini-status':undefined}
  placeholder={unavailable||(data.miniTarget?'回覆「'+title+'」…':'開始新對話…')} value={text}
  onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
  onChange={e=>{
   const value=e.target.value;setText(value);
   const end=e.target.selectionStart,prefix=value.slice(0,end),match=/(?:^|\s)([@/])([^\n]*)$/.exec(prefix);
   const kind=match?.[1]==='@'?'mention':'operation';
   if(match&&data.capabilities.nativePlus[kind]&&!busy&&!importing){
    trigger.current={start:end-match[2].length-1,end};setMenu(kind);setQuery(match[2]);
   }else if(trigger.current||menu){trigger.current=null;setMenu(null);}
  }}
  onKeyDown={e=>{
   if(e.nativeEvent.isComposing||composing.current||e.keyCode===229)return;
   if(menuHolds){selectByKey(e);return;}
   if(e.key==='Enter'&&!e.shiftKey&&!e.altKey&&!e.metaKey&&(data.state.settings.sendKey==='ctrl-enter'?e.ctrlKey:!e.ctrlKey)){
    e.preventDefault();if(!e.repeat)void submit();
   }
  }}/>
 {hasDraft&&!inFlight&&!importing&&<button type="button" className="mini-clear-draft" aria-label="清空草稿" onClick={clearDraft}>
  <Icon name="trash" size={14}/>
 </button>}
 <button type="button" className="primary" aria-label="傳送訊息" disabled={sendDisabled} onClick={()=>void submit()}>
  <Icon name={busy?'wait':'send'} size={16}/>
 </button>
 {mode==='compact'&&closeButton}
 </div>
 {menu&&<div className="mini-candidates" role="dialog" aria-label={menu==='prompt'?'MCP 提示參數':'加入內容'}>
 {menu==='prompt'&&prompt?<PromptFields key={prompt.id} item={prompt} onCancel={cancelMenu} onAttached={addContext}/>:
 menu==='plus'?availableEntries.map(([kind,label],index)=><button type="button" className="menu-item" key={kind} autoFocus={index===0} onClick={()=>void entry(kind)}>
  {kind==='operation'||kind==='mention'?<b aria-hidden="true">{kind==='mention'?'@':'/'}</b>:<Icon name={kind==='browser'?'globe':kind} size={16}/>}
  {label}
 </button>):
 <>
  <label className="candidate-search"><Icon name="search" size={16}/>
   <input className="candidate-query" aria-label="搜尋候選" placeholder={'搜尋'+(menu==='project'?'專案':menu==='mention'?'提及':menu==='browser'?'瀏覽器':'操作')} value={query} autoFocus={!trigger.current}
    onChange={e=>setQuery(e.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
    onKeyDown={e=>{if(!e.nativeEvent.isComposing&&!composing.current&&e.keyCode!==229)selectByKey(e);}}/>
  </label>
  <div ref={list} className="candidate-list" role="listbox">
   {candidates.map((item,i)=><button type="button" key={item.id} className={'menu-item '+(i===highlight?'selected':'')} role="option"
    disabled={'disabled' in item&&item.disabled===true} aria-selected={i===highlight}
    onMouseEnter={()=>setHighlight(i)} onClick={()=>choose(item)}>{'label' in item?item.label:item.name}</button>)}
  </div>
  {!candidates.length&&<p role="status" className="candidate-hint">{emptyHint}</p>}
 </>}
 </div>}
 {status&&<span id="mini-status" className="send-status" role="status">{status}</span>}
 {inFlight&&inFlightNotice&&<div className="mini-inflight-banner" aria-live="polite">
  <span style={{display:'inline-flex',alignItems:'center',gap:'6px'}}><Icon name="wait" size={14}/>訊息傳送中，請稍候完成以保留回執</span>
 </div>}
 {showReceipt&&receipt&&!busy&&!data.miniPreviousSend&&<div className="receipt-actions">
  {data.miniUnknown&&<button type="button" disabled={checking||!data.health.bridge?.ok} onClick={()=>void receiptAction('check-receipt')}>查詢結果</button>}
  {receipt.cid&&<button type="button" disabled={checking||!data.health.bridge?.ok} onClick={()=>void receiptAction('open-receipt')}>開啟原對話</button>}
  {receipt.status==='unknown'&&<button type="button" disabled={checking} onClick={()=>void receiptAction('dismiss-receipt')}>已核對，解除限制…</button>}
 </div>}
 </section>;
}

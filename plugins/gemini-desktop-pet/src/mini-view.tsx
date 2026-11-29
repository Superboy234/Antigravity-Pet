import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ContextItem,FileTransferSource,Project} from './bridge';
import {PromptFields} from './prompt-fields';
import {conversationTitle} from './core';
import type {ChatReceipt} from './chat-receipts';
import {miniComposerChromeHeight,miniComposerMaxHeight,miniDraftMinHeight,notificationWidth,type Rect} from './geometry';
const run=(op:string,p?:unknown)=>window.pet.invoke(op,p);
const entries=[['file','檔案'],['folder','Folder'],['mention','提及（@）'],['operation','操作（/）'],['browser','瀏覽器']] as const;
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
const fullComposer='inset(0px round 16px)';
function toolbarClip(panel:HTMLElement,anchor:Rect){
 const {width,height}=panel.getBoundingClientRect();
 const left=Math.max(0,anchor.x),top=Math.max(0,anchor.y);
 const right=Math.max(0,width-anchor.x-anchor.width),bottom=Math.max(0,height-anchor.y-anchor.height);
 return `inset(${top}px ${right}px ${bottom}px ${left}px round 16px)`;
}
export function MiniView({data}:{data:any}){
 const [text,setText]=useState(''),[items,setItems]=useState<ContextItem[]>([]),[project,setProject]=useState<Project|null>(null),[menu,setMenu]=useState<Menu>(null),[query,setQuery]=useState(''),[results,setResults]=useState<{key:string;rows:Row[]}>(),[highlight,setHighlight]=useState(-1),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [prompt,setPrompt]=useState<ContextItem>();
 const [importing,setImporting]=useState(false);
 const [draftHeight,setDraftHeight]=useState(miniDraftMinHeight),[fadeBelow,setFadeBelow]=useState(false);
 const list=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null),pending=useRef(false),composing=useRef(false),content=useRef(false),trigger=useRef<{start:number;end:number}|null>(null);
 const unconfirmedDraft=useRef<{id:string;text:string;attached:string[]}|undefined>(undefined);
 const generation=useRef(data.bridgeGeneration);
 const [checking,setChecking]=useState(false);
 const receipt=data.receipt as ChatReceipt|undefined;
 const panel=useRef<HTMLElement>(null),opening=useRef<Animation|undefined>(undefined),closing=useRef(false);
 const reduced=useRef(false);
 reduced.current=data.state.settings.reducedMotion||matchMedia('(prefers-reduced-motion: reduce)').matches;
 content.current=!!(text.trim()||items.length||project||menu==='prompt'||importing);
 const state=data.miniTarget?data.state.conversations[data.miniTarget]?.state:undefined,active=['working','thinking','waiting','unknown'].includes(state),canProject=!active&&(data.miniTarget?data.capabilities.projectRouter.move:data.capabilities.projectRouter.apply),canSend=!data.miniPreviousSend&&(data.miniTarget?data.capabilities.send:data.capabilities.createWithoutProject);
 const canListProjects=data.capabilities.projectRouter.list;
 const canBrowser=!!data.miniTarget&&data.capabilities.nativePlus.browser;
 const canQuery=menu==='project'?canProject&&canListProjects:menu==='browser'?canBrowser:menu&&menu!=='plus'&&menu!=='prompt'&&data.capabilities.nativePlus[menu];
 const queryKey=JSON.stringify([menu,query,project?.id,data.miniTarget,canQuery,canProject,canListProjects]);
 const candidates=results?.key===queryKey?results.rows:[];
 const remaining=5-items.filter(item=>item.kind==='file').length;
 const transferCapacity=useRef<(source:FileTransferSource)=>number>(()=>0);
 transferCapacity.current=source=>canSend&&!busy&&!importing&&menu!=='prompt'&&data.capabilities.fileTransfers?.includes(source)?remaining:0;
 const closeIfEmpty=async()=>{
  const node=panel.current;
  if(!node||closing.current||content.current||pending.current)return;
  closing.current=true;
  node.inert=true;
  try{
   if(!reduced.current){
    const anchor=await run('mini-motion-origin',{exit:true}) as Rect;
    const start=getComputedStyle(node).clipPath;
    opening.current?.cancel();
    node.querySelector('.mini-composer')?.animate({opacity:[1,0]},{duration:110,fill:'forwards'});
    await node.animate({clipPath:[start==='none'?fullComposer:start,toolbarClip(node,anchor)]},
     {duration:160,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'}).finished;
   }
  }finally{await run('mini-close');}
 };
 useLayoutEffect(()=>{
  const node=panel.current;
  if(!node)return;
  let disposed=false;
  const enter=async()=>{
   const anchor=reduced.current?undefined:await run('mini-motion-origin') as Rect;
   if(disposed)return;
   const clip=anchor&&node.animate({clipPath:[toolbarClip(node,anchor),fullComposer]},
    {duration:200,easing:'cubic-bezier(.2,.75,.25,1)'});
   const controls=clip&&node.querySelector('.mini-composer')?.animate(
    [{opacity:0},{opacity:0,offset:.18},{opacity:1}],{duration:200});
   for(const motion of [clip,controls])if(motion){motion.pause();motion.currentTime=0;}
   opening.current=clip||undefined;
   await run('mini-ready');
   if(disposed||closing.current){controls?.cancel();return;}
   clip?.play();controls?.play();
  };
  void enter().catch(()=>run('mini-close'));
  return ()=>{disposed=true;opening.current?.cancel();};
 },[]);
 useEffect(()=>{
  input.current?.focus();
  return window.pet.on('outside',()=>{void closeIfEmpty().catch(()=>{});});
 },[]);
 useEffect(()=>window.pet.onFileTransfer(source=>pending.current?0:transferCapacity.current(source),event=>{
  setImporting(event.busy);
  if(event.busy)return;
  setItems(previous=>[...previous,...event.items]);
  setMessage(event.code?attachmentMessage(event.code):'');
 }),[data.bridgeGeneration]);
 useLayoutEffect(()=>{
  if(generation.current===data.bridgeGeneration)return;
  generation.current=data.bridgeGeneration;
  if(items.length||prompt||importing)setMessage(attachmentMessage('attachment-reconnect'));
  setItems([]);setPrompt(undefined);setMenu(null);setResults(undefined);setImporting(false);trigger.current=null;
 },[data.bridgeGeneration]);
 useEffect(()=>{
  const draft=unconfirmedDraft.current;
  if(!draft||receipt?.operationId!==draft.id||receipt.status==='pending'||receipt.status==='unknown'&&!receipt.dismissed)return;
  unconfirmedDraft.current=undefined;
  if(receipt.status!=='confirmed')return;
  setText(value=>value===draft.text?'':value);
  setItems(old=>old.filter(item=>!draft.attached.includes(item.id)));
  setProject(null);setMessage('已送達 Antigravity');
 },[receipt?.operationId,receipt?.status,receipt?.dismissed]);
 const {area,scaleFactor}=data.layout;
 const width=notificationWidth(area.width,scaleFactor);
 const inlineItems=items.filter(inlineContext),attachments=items.filter(item=>!inlineContext(item));
 const showReceipt=!!receipt&&!receipt.dismissed&&(receipt.status==='confirmed'||data.miniUnknown);
 const mode=menu?'menu':attachments.length||project||message||busy||data.miniPreviousSend||showReceipt?'details':'compact';
 const maxDraftHeight=Math.max(miniDraftMinHeight,Math.min(miniComposerMaxHeight,area.height)-miniComposerChromeHeight);
 const height=mode==='compact'?Math.min(draftHeight+miniComposerChromeHeight,area.height):undefined;
 const updateFade=(field:HTMLTextAreaElement)=>setFadeBelow(field.scrollHeight-field.clientHeight-field.scrollTop>1);
 useLayoutEffect(()=>{
  const field=input.current;
  if(!field||mode!=='compact')return;
  const previousHeight=field.style.height,previousScroll=field.scrollTop;
  field.style.height='0px';
  const height=Math.max(miniDraftMinHeight,Math.min(maxDraftHeight,field.scrollHeight));
  field.style.height=previousHeight;
  field.scrollTop=previousScroll;
  setDraftHeight(height);
 },[mode,text,width,maxDraftHeight,inlineItems.length]);
 useLayoutEffect(()=>{
  if(mode==='compact'&&input.current)updateFade(input.current);
 },[mode,text,width,draftHeight,inlineItems.length]);
 useEffect(()=>{void run('mini-layout',{mode,height});},[mode,height]);
 useEffect(()=>{
  setResults(undefined);setHighlight(-1);
  if(!menu||menu==='plus'||menu==='prompt')return;
  let canceled=false;
  const timer=setTimeout(async()=>{
   let rows:Row[]=[];
   try{
    if(canQuery){
     const response=menu==='project'?await run('projects'):await run('context-candidates',{kind:menu,query,projectId:project?.id});
     if(Array.isArray(response))rows=response;
    }
   }catch{}
   if(canceled)return;
   if(menu==='project')rows=(rows as Project[]).filter(p=>p.kind!=='outside'&&p.name.toLowerCase().includes(query.toLowerCase())).map(p=>({...p,disabled:p.canApply!==true}));
   if(menu==='mention'&&(!query||/^(?:project|專案)$/i.test(query)))rows=[{id:'select-project',label:'專案',projectCategory:true,disabled:!canProject||!canListProjects},...rows];
   setResults({key:queryKey,rows});setHighlight(rows.findIndex(row=>!('disabled' in row&&row.disabled)));
  },120);
  return()=>{canceled=true;clearTimeout(timer);};
 },[queryKey]);
 useEffect(()=>{list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});},[highlight]);
 const moveHighlight=(direction:number)=>setHighlight(current=>{if(!candidates.length)return -1;const start=current<0&&direction<0?0:current;for(let step=1;step<=candidates.length;step++){const index=(start+direction*step+candidates.length*2)%candidates.length,row=candidates[index];if(!('disabled' in row&&row.disabled))return index;}return -1;});
 const clear=()=>{if(pending.current||importing)return;release(items);setText('');setItems([]);setProject(null);setMessage('');trigger.current=null;};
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
  if(menu==='prompt'||pending.current||importing||data.miniUnknown||!canSend||!text.trim()&&!items.length)return;
  const sent=text,attached=items.map(item=>item.id);
  pending.current=true;setBusy(true);setMenu(null);setMessage('傳送中…');
  try{
   const result=await run('send',{text:sent,contextIds:attached,projectId:project?.id,bridgeGeneration:generation.current});
   if(result.status==='confirmed'){
    release(items);
    setText(value=>value===sent?'':value);setItems(old=>old.filter(item=>!attached.includes(item.id)));
    setProject(null);setMessage('已送達 Antigravity');
   }else if(result.status==='unknown')unconfirmedDraft.current={id:result.id,text:sent,attached};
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
 return <section ref={panel} className={'mini-input '+mode} style={{width,height}} aria-label={title} onClick={e=>{if(e.target===e.currentTarget)void closeIfEmpty().catch(()=>{});}}>
 {mode!=='compact'&&<header><span>{title}</span></header>}
 {(project||attachments.length>0)&&<div className="context-chips">{project&&<button className="context-chip" onClick={()=>setProject(null)} aria-label="移除專案">▣ {project.name} ×</button>}{attachments.map(item=><button key={item.id} className="context-chip" disabled={busy} onClick={()=>removeContext(item)} aria-label={'移除 '+item.label}>{item.label} ×</button>)}</div>}
 <div className="mini-composer">
 <button className="round" aria-label="加入內容" disabled={busy||importing} onClick={()=>{if(menu==='prompt'){cancelPrompt();return;}trigger.current=null;setMenu(value=>value?null:'plus');}}>＋</button>
 {inlineItems.length>0&&<div className="inline-context">{inlineItems.map(item=><button key={item.id} className="inline-context-item"
  disabled={busy} onClick={()=>removeContext(item)} aria-label={'移除 '+item.label} title={item.label}>
  <span aria-hidden="true">{item.kind==='mention'?'@':'/'}</span><span>{item.label}</span>
 </button>)}</div>}
 <textarea ref={input} style={mode==='compact'?{height:draftHeight}:undefined} data-fade-below={mode==='compact'&&fadeBelow?'true':undefined} onScroll={e=>updateFade(e.currentTarget)} autoFocus readOnly={menu==='prompt'} maxLength={16000} aria-label="訊息" placeholder={data.miniTarget?'回覆對話…':'開始新對話…'} value={text}
 onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
 onChange={e=>{const value=e.target.value;setText(value);const end=e.target.selectionStart,prefix=value.slice(0,end),match=/(?:^|\s)([@/])([^\n]*)$/.exec(prefix);if(match){const start=end-match[2].length-1;trigger.current={start,end};setMenu(match[1]==='@'?'mention':'operation');setQuery(match[2]);}else if(trigger.current){trigger.current=null;setMenu(null);}}}
 onKeyDown={e=>{if(e.nativeEvent.isComposing||composing.current||e.keyCode===229)return;if(e.key==='Escape'){e.preventDefault();if(menu){setMenu(null);trigger.current=null;}else clear();return;}if(menu){if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();moveHighlight(e.key==='ArrowDown'?1:-1);}else if((e.key==='Enter'||e.key==='Tab')&&candidates[highlight]){e.preventDefault();choose(candidates[highlight]);}else if(e.key==='Enter')e.preventDefault();return;}if(e.key==='Enter'){const exact=!e.shiftKey&&!e.altKey&&!e.metaKey;const send=exact&&(data.state.settings.sendKey==='ctrl-enter'?e.ctrlKey:!e.ctrlKey);if(send){e.preventDefault();if(!e.repeat)void submit();}}}}/>
 <button className="primary" aria-label="傳送訊息" disabled={menu==='prompt'||busy||importing||data.miniUnknown||!canSend||!text.trim()&&!items.length} onClick={()=>void submit()}>{busy?'…':'↑'}</button>
 </div>
 {menu&&<div className="mini-candidates menu" role="dialog" aria-label={menu==='prompt'?'MCP 提示參數':'加入內容'}>
 {menu==='prompt'&&prompt?<PromptFields key={prompt.id} item={prompt} onCancel={cancelPrompt} onAttached={addContext}/>:
 menu==='plus'?entries.map(([kind,label])=><button className="menu-item" key={kind} disabled={kind==='browser'?!canBrowser:!data.capabilities.nativePlus[kind]} onClick={()=>void entry(kind)}>{label}</button>):
 <><div className="candidate-heading"><span>{menu==='project'?'專案':menu==='mention'?'提及':menu==='browser'?'瀏覽器':'操作'}</span><button aria-label="關閉候選" onClick={()=>setMenu(null)}>×</button></div><input className="candidate-query" aria-label="搜尋候選" value={query} onChange={e=>setQuery(e.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={e=>{if(e.nativeEvent.isComposing||composing.current||e.keyCode===229)return;if(e.key==='Escape'){e.preventDefault();setMenu(null);input.current?.focus();}else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();moveHighlight(e.key==='ArrowDown'?1:-1);}else if((e.key==='Enter'||e.key==='Tab')&&candidates[highlight]){e.preventDefault();choose(candidates[highlight]);}}}/><div ref={list} className="candidate-list" role="listbox">{candidates.map((item,i)=><button key={item.id} className={'menu-item '+(i===highlight?'selected':'')} role="option" disabled={'disabled' in item&&item.disabled===true} aria-selected={i===highlight} onMouseEnter={()=>setHighlight(i)} onClick={()=>choose(item)}>{'label' in item?item.label:item.name}</button>)}</div></>}</div>}
 {mode!=='compact'&&<span className="send-status" role="status">{busy?'傳送中…':data.miniPreviousSend?'上一筆傳送仍在處理':data.miniUnknown?receipt?.status==='pending'?'正在等待 Antigravity 回執':'上一筆傳送結果未確認':message||showReceipt&&'上一筆已由 Antigravity 接受'}</span>}
 {showReceipt&&receipt&&!busy&&!data.miniPreviousSend&&<div className="receipt-actions">
  {data.miniUnknown&&<button disabled={checking||!data.health.bridge?.ok} onClick={()=>void receiptAction('check-receipt')}>查詢結果</button>}
  {receipt.cid&&<button disabled={checking||!data.health.bridge?.ok} onClick={()=>void receiptAction('open-receipt')}>開啟原對話</button>}
  {receipt.status==='unknown'&&<button disabled={checking} onClick={()=>void receiptAction('dismiss-receipt')}>已核對，解除限制…</button>}
 </div>}</section>;
}

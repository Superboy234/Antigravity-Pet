import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import {PetView,characterMask,usePetDrag} from './pet-view';
import {MiniView,type TransferState} from './mini-view';
import type {FileTransferSource,QuestionView} from './bridge';
import {SettingsView} from './settings-view';
import {CompanionView} from './companion-view';
import {noticeTitle,Character,Notice} from './core';
import {notificationWidth,physicalCard,questionCardHeight,scaleRect,type NoticeSide,type Rect} from './geometry';
declare global {interface Window {pet:{invoke:(op:string,p?:any)=>Promise<any>;on:(name:string,cb:(p:any)=>void)=>()=>void;onFileTransfer:(capacity:(source:FileTransferSource)=>number,report:(value:TransferState)=>void)=>()=>void}}}
const api=window.pet,view=new URLSearchParams(location.search).get('view');
const labels:Record<string,string>={idle:'待命',thinking:'思考中',working:'工作中',waiting:'需要處理',done:'完成',error:'錯誤',unknown:'狀態待確認',dragging:'拖曳',wave:'揮手',celebrate:'慶祝',stretch:'伸懶腰',look:'張望'};
const plus=[['file','檔案'],['folder','Folder'],['mention','提及（@）'],['operation','操作（/）'],['browser','瀏覽器']];
const run=(op:string,p?:any)=>api.invoke(op,p);
interface ActivityCardView {cid:string;status:string;title:string;count:number;tool?:string;question?:QuestionView;answering:boolean;opening:boolean;}
const permissionSubmitting='正在核准永久授權…';
const permissionApproved='已永久允許';
const permissionChanged='此權限提示已變更，請查看原對話';
const permissionUnknown='核准結果待確認，請在 Antigravity 查看';
const permissionFailed='永久授權未完成，請查看原對話';
function Overlay({data,onError}:{data:any;onError:(e:any)=>void}){
 const [hover,setHover]=useState(false),[dragging,setDragging]=useState(false),[mask,setMask]=useState<{id:string;rows:Rect[]}>(),regions=useRef<HTMLDivElement>(null),leave=useRef<number|undefined>(undefined);
 const [permissionFeedback,setPermissionFeedback]=useState<{id:string;cid:string;text:string}>();
 const d=data.layout,p=d.pet,area=d.area,cards=physicalCard(d.scaleFactor),notices:Notice[]=data.state.settings.notifications?data.state.notices:[],activity:ActivityCardView|undefined=data.activity,count=data.activeCount??0;
 const controlsOnly=data.state.settings.mini;
 const reduced=data.state.settings.reducedMotion||matchMedia('(prefers-reduced-motion: reduce)').matches;
 const wasMiniOpen=useRef(false),noticePane=useRef<HTMLElement>(null);
 const syncNoticeRegions=useRef<()=>void>(()=>{});
 const flipStart=useRef<number|undefined>(undefined);
 const [panelSide,setPanelSide]=useState<NoticeSide>(d.noticeSide);
 const [panelVisible,setPanelVisible]=useState(false);
 const desiredSide:NoticeSide=d.noticeSide,panelsAbove=panelSide==='above';
 const toolbarDrag=usePetDrag<HTMLSpanElement>(controlsOnly&&!data.miniOpen&&!data.contextMenu,onError);
 useEffect(()=>{const a=api.on('proximity',(inside:boolean)=>{clearTimeout(leave.current);if(inside)setHover(true);else leave.current=window.setTimeout(()=>setHover(false),600);}),b=api.on('dragging',setDragging);return()=>{a();b();clearTimeout(leave.current);};},[]);
 useLayoutEffect(()=>{
  if(wasMiniOpen.current&&!data.miniOpen){
   clearTimeout(leave.current);
   setHover(true);leave.current=window.setTimeout(()=>setHover(false),600);
  }
  wasMiniOpen.current=data.miniOpen;
 },[data.miniOpen]);
 useEffect(()=>{
  let canceled=false;
  const character:Character=data.character;
  async function measure(){
   const {bounds,rows}=await characterMask(character).catch(error=>{
    if(!canceled)onError(error);
    return {bounds:null,rows:[]};
   });
   if(canceled)return;
   await run('character-bounds',{id:character.id,bounds});
   if(!canceled)setMask({id:character.id,rows});
  }
  void measure().catch(error=>{if(!canceled)onError(error);});
  return()=>{canceled=true;};
 },[data.character.id]);
 useLayoutEffect(()=>{
  const sync=()=>{
   const rects:Rect[]=[];
   if(!controlsOnly&&mask&&mask.id===data.character.id){
    rects.push(...mask.rows.map(row=>scaleRect(p,row)));
   }
   for(const node of regions.current?.querySelectorAll('[data-region]')??[]){
    const {x,y,width,height}=node.getBoundingClientRect();
    if(width&&height)rects.push({x,y,width,height});
   }
   run('regions',rects).catch(onError);
  };
  syncNoticeRegions.current=sync;
  sync();
  const observer=new ResizeObserver(sync);
  if(noticePane.current)observer.observe(noticePane.current);
  return ()=>observer.disconnect();
 },[data,hover,mask,panelSide]);
 useEffect(()=>{if(!data.state.settings.idleActions||data.state.settings.reducedMotion)return;const timer=setInterval(()=>{if(document.hidden||count||!data.state.settings.visible)return;const ids=['wave','stretch','look'].filter(id=>data.character.actions[id]);if(ids.length)run('action',{id:ids[Math.floor(Math.random()*ids.length)]}).catch(()=>{});},Math.max(15,data.state.settings.idleFrequency??45)*1000);return()=>clearInterval(timer);},[data.state.settings.idleFrequency,count,data.state.settings.idleActions,data.state.settings.reducedMotion,data.state.settings.visible]);
 const {toolbar,activityTop,activityHeight,noticeTop,noticeBottom,space}=d.placement;
 const center=p.x+p.width/2;
 const cardWidth=notificationWidth(area.width,d.scaleFactor);
 const cardLeft=Math.max(area.x+6,Math.min(center-cardWidth/2,area.x+area.width-cardWidth-6));
 const activityLeftEdge=Math.max(0,area.x)+6,activityRightEdge=Math.min(innerWidth,area.x+area.width)-6;
 const activityWidth=Math.min(320,activityRightEdge-activityLeftEdge);
 const activityLeft=Math.max(activityLeftEdge,Math.min(center-activityWidth/2,activityRightEdge-activityWidth));
 const question=activity?.question&&activityHeight>=questionCardHeight(activity.question.options.length,activity.question.permissionTarget!==undefined)?activity.question:undefined;
 const feedback=permissionFeedback&&permissionFeedback.cid===activity?.cid&&(!question||question.id===permissionFeedback.id)?permissionFeedback.text:undefined;
 const activeCaption=feedback??(activity?.answering?'正在提交回答…':activity?.opening?'正在開啟對話…':question?.question??(activity?.question?'需要處理':activity?.tool??labels[activity?.status??'']));
 async function selectOption(question:QuestionView,optionId:string){
  const payload={cid:question.cid,id:question.id,optionId};
  if(question.permissionTarget===undefined||optionId!=='allow-always')return run('answer-activity',payload).catch(onError);
  const update=(text:string)=>setPermissionFeedback({cid:question.cid,id:question.id,text});
  update(permissionSubmitting);
  try{
   const result=await run('answer-activity',payload);
   update(result?.status==='confirmed'?permissionApproved:result?.status==='unknown'?permissionUnknown:
    !result||result.code==='permission-changed'?permissionChanged:permissionFailed);
  }catch{update(permissionFailed);}
 }
 const listHeight=Math.min(cards.height*3+16,notices.length*(cards.height+6));
 const panelAvailable=Math.max(0,space[panelSide]);
 const showPanel=data.noticeExpanded&&notices.length>0&&space[desiredSide]>=cards.height;
 const panelHeight=showPanel&&panelSide===desiredSide?listHeight:0;
 const showNoticeArrow=data.noticeExpanded||panelVisible;
 useLayoutEffect(()=>{
  const node=noticePane.current;
  if(!node)return;
  const bounds=node.getBoundingClientRect();
  const start=bounds.height;
  if(showPanel&&panelSide!==desiredSide){
   flipStart.current=!reduced&&panelVisible?bounds.top:undefined;
   node.style.transform='';
   setPanelSide(desiredSide);
   return;
  }
  const origin=flipStart.current;
  flipStart.current=undefined;
  const offset=origin===undefined?0:origin-bounds.top;
  const flip=Math.abs(offset)>=1;
  const startTransform=flip?`translateY(${offset}px)`:getComputedStyle(node).transform;
  const finish=()=>{
   node.style.height=panelHeight+'px';
   node.style.opacity=panelHeight?'1':'0';
   node.style.transform='';
   delete node.dataset.transit;
   setPanelVisible(panelHeight>0);
   if(panelSide!==desiredSide)setPanelSide(desiredSide);
  };
  const moves=flip||startTransform!=='none';
  if(reduced||!moves&&Math.abs(start-panelHeight)<.5){finish();return;}
  if(panelHeight>0)setPanelVisible(true);
  if(moves)node.dataset.transit='';
  const motion=node.animate({
   height:[start+'px',panelHeight+'px'],
   opacity:flip?[1,1]:[start>0?getComputedStyle(node).opacity:'0',panelHeight?'1':'0'],
   ...(moves?{transform:[startTransform,'translateY(0px)']}:{})
  },{duration:flip?150:panelHeight>0?190:145,easing:'cubic-bezier(.3,.7,.25,1)',fill:'both'});
  let frame=0;
  const sample=()=>{syncNoticeRegions.current();frame=requestAnimationFrame(sample);};
  if(moves){motion.currentTime=0;sample();}
  let current=true;
  void motion.finished.then(()=>{
   if(current){
    finish();motion.cancel();cancelAnimationFrame(frame);
    if(moves)syncNoticeRegions.current();
   }
  },()=>{});
  return ()=>{
   current=false;
   cancelAnimationFrame(frame);
   const height=node.getBoundingClientRect().height,{opacity,transform}=getComputedStyle(node);
   motion.cancel();
   node.style.height=height+'px';
   node.style.opacity=opacity;
   node.style.transform=transform;
   delete node.dataset.transit;
  };
 },[panelHeight,panelSide,desiredSide,reduced,showPanel]);
 return <div className="stage" data-reduced-motion={reduced||undefined} ref={regions} onClickCapture={e=>{
  if(!data.contextMenu||!(e.target instanceof Element)||e.target.closest('.context-menu'))return;
  e.preventDefault();e.stopPropagation();run('menu-close').catch(onError);
 }}>{!data.state.settings.mini&&<PetView data={data} dragging={dragging} onError={onError}/>}
 {!data.miniOpen&&(hover||controlsOnly||data.contextMenu||notices.length>0)&&<nav className="toolbar" data-companion={data.companionEnabled||undefined} data-region style={{left:toolbar.x,top:toolbar.y,width:toolbar.width,height:toolbar.height}}>
  {controlsOnly&&<span className="toolbar-grip" title="拖曳移動" aria-hidden="true" {...toolbarDrag.handlers}>⠿</span>}
  <button aria-label="新對話" onClick={()=>run('new').catch(onError)}>＋</button>
  {notices.length>0&&<button aria-label={data.noticeExpanded?(panelsAbove?'收合上方通知':'收合下方通知'):'通知'} aria-expanded={data.noticeExpanded} onClick={()=>run('toggle-notifications').catch(onError)}>
   {showNoticeArrow?<svg className="notice-chevron" data-side={panelSide} aria-hidden="true" viewBox="0 0 24 24"><path d="M5 9l7 7 7-7"/></svg>:<>▤<i className="unread-dot"/></>}
  </button>}
  {data.companionEnabled&&<button aria-label="開啟 Antigravity" title="開啟 Antigravity" onClick={()=>run('foreground').catch(onError)}>↗</button>}
  <button aria-label="選單" onClick={()=>run('menu').catch(onError)}>⋯</button>
 </nav>}
 {data.companionEnabled&&data.companionBubble&&!activity&&!showPanel&&!dragging&&<aside className="pet-caption" role="status" data-region
  style={{left:Math.max(area.x+6,Math.min(center-110,area.x+area.width-226)),bottom:Math.max(0,innerHeight-p.y+5)}}>
  {data.companionBubble}
 </aside>}
 {activity&&activityHeight>0&&activityWidth>0&&<section className="activity" data-region data-active-count={activity.count}
  style={{left:activityLeft,top:activityTop,width:activityWidth,height:activityHeight}}>
  <button type="button" className="activity-open" aria-label={`開啟對話：${activity.title}`} aria-busy={activity.opening}
   disabled={!!data.openingActivityCid||!!data.openingNoticeId} onClick={()=>run('navigate-activity',{cid:activity.cid}).catch(onError)}>
   <div><strong title={activity.title}>{activity.title}</strong>{activity.count>1&&<small>{activity.count} 個任務</small>}</div>
   <span title={activeCaption} role="status">{activeCaption}</span>
  </button>
  {question?.permissionTarget&&<code className="activity-permission-command" aria-label="待審查指令">
   {question.permissionRule&&<><span aria-label="全域永久規則">全域規則 {question.permissionRule}</span>{'\n'}</>}{question.permissionTarget}
  </code>}
  {question&&<div className="activity-options" aria-label={question.permissionTarget?'權限快捷選項':'快捷選項'}>{question.options.map(option=>
   <button key={option.id} type="button" title={option.title??option.text} disabled={activity.answering||activity.opening||feedback===permissionSubmitting}
    onClick={()=>void selectOption(question,option.id)}>{option.text}</button>
  )}</div>}
 </section>}
 <section ref={noticePane} data-region data-side={panelSide} className="notice-motion" inert={!panelHeight}
  style={{left:cardLeft,width:cardWidth,maxHeight:panelAvailable,top:panelsAbove?undefined:noticeTop,bottom:panelsAbove?innerHeight-noticeBottom:undefined}}>
  <div className="cards expanded" style={{height:Math.min(listHeight,panelAvailable)}}>
  {notices.slice().reverse().map(n=>{
   const opening=data.openingNoticeId===n.id;
   const title=noticeTitle(data.state,n)??'未命名對話';
   return <article className="card" key={n.id} style={{height:cards.height}}>
    <button className="dismiss-notice" aria-label="關閉這則通知" onClick={()=>run('dismiss',{id:n.id}).catch(onError)}>×</button>
    <button className="card-main" aria-label="開啟對話" aria-busy={opening} disabled={!!data.openingNoticeId||!!data.openingActivityCid}
     onClick={()=>run('navigate',{id:n.id}).catch(onError)}>
     <strong><i className="unread-dot"/>{title}</strong><span>{opening?'正在開啟對話…':n.caption}</span>
    </button>
    <button className="follow" aria-label="跟進" onClick={()=>run('chat',{cid:n.cid}).catch(onError)}>↗</button>
   </article>;
  })}
  </div>
 </section>
 {!data.miniOpen&&data.contextMenu&&<div data-region className="menu context-menu" role="menu"
   style={{left:Math.max(area.x,0,Math.min(toolbar.x,area.x+area.width-160,innerWidth-160)),top:Math.max(area.y,0,Math.min(noticeTop,area.y+area.height-88,innerHeight-120))}}>
  <div role="none" style={{display:'flex'}}>
   <button role="menuitem" onClick={()=>run('settings').catch(onError)}>設定…</button>
   <button role="menuitem" aria-label="關閉選單" title="關閉選單"
     style={{width:34,flexShrink:0,textAlign:'center',paddingInline:0}}
     onClick={()=>run('menu-close').catch(onError)}>×</button>
  </div>
  <button role="menuitem" onClick={()=>run('companion-open').catch(onError)}>碎碎念…</button>
  <button role="menuitem" onClick={()=>run('hide').catch(onError)}>隱藏</button>
 </div>}
 </div>;
}
function App(){const [data,setData]=useState<any>(),[error,setError]=useState('');useEffect(()=>{const off=api.on('state',setData),layout=api.on('layout',v=>setData((d:any)=>d?{...d,layout:v}:d));void run('snapshot').then(initial=>setData((current:any)=>current??initial)).catch(()=>setError('無法讀取桌寵狀態'));return()=>{off();layout();};},[]);
 const font=data?.fonts?.font??data?.state.settings.font,fontSize=data?.state.settings.fontSize,version=data?.version;
 useEffect(()=>{if(!version)return;if(!view)document.title='Gemini Pet · '+version;document.documentElement.style.setProperty('--font',font);document.documentElement.style.setProperty('--size',fontSize+'px');},[version,font,fontSize]);
 if(!data)return null;const onError=(e:any)=>setError(e.message??'操作失敗');return <>{view==='mini'?<MiniView data={data}/>:view==='settings'?<SettingsView data={data} onError={onError}/>:view==='companion'?<CompanionView data={data.companion} sendKey={data.state.settings.sendKey}/>:<Overlay data={data} onError={onError}/>} {error&&<div className="error" role="alert" onClick={()=>setError('')}>{error}</div>}</>;}
document.title=view==='mini'?'Gemini · 迷你聊天':view==='settings'?'Gemini · 設定':view==='companion'?'Gemini · 碎碎念':'Gemini Pet';
createRoot(document.getElementById('app')!).render(<App/>);

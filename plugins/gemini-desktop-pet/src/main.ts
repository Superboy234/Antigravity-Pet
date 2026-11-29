import {markUnconfirmed,reconcileActivity,markNativeUnconfirmed,reconcileNativeActivity} from './core';
import {NativeObserver} from './native-observer';
import {disconnectBridgeForTest} from './bridge';
import {VisibilityGate} from './visibility';
import {profileResources} from './resource-profile';
import {recordCharacterWindow} from './character-window-review';
import {ChatReceipts} from './chat-receipts';
import {CompanionHost,companionWindowOps} from './companion/host';
import {hitPart,responseAction,touchAction} from './companion/presentation';
import {app,BrowserWindow,Menu,Tray,nativeImage,screen,ipcMain,Notification,powerMonitor,dialog,protocol,net} from 'electron';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {initial,migrate,apply,activities,preferred,PetState,Character,validateCharacter,ActionScheduler,UUID,defaults,acknowledge,noticeDestination,noticeTitle,reconcileNoticeMetadata,conversationTitle,pruneConversations,type NativeActivityObservation,type Notice,type PetEvent} from './core';
import {DATA,atomic,read,diagnostic,pruneDiagnostics} from './io';import {navigate,windowsNoticeXml} from './navigation';import {fontPresentation} from './fonts';import {DESKTOP_TYPEFACES,request,startBridge,stopBridge,type DesktopTypeface,type FileTransferSource,type QuestionView} from './bridge';
import {foreground,ForegroundTracker} from './foreground';
import {randomUUID} from 'node:crypto';
import {DragController,activityCardHeight,questionCardHeight,clampOrigin,miniComposerMaxHeight,notificationSide,notificationWidth,overlayPlacement,petRect,physicalCard,scaleRect,toolbarRect,type NoticeSide,type Rect} from './geometry';import {capabilities} from './capabilities';
import {characterAssetPath,characters,importCharacter,type CharacterPack} from './characters';
const retentionTimer=setInterval(pruneDiagnostics,3600000);retentionTimer.unref();pruneDiagnostics();
const VERSION:string=require('../plugin.json').version;
const launchedAt=Date.now();
const ROOT=path.resolve(__dirname,'..');const statePath=path.join(DATA,'state.json');
const resourceProfile=!!process.env.GEMINI_PET_TEST&&process.argv.includes('--resource-profile');
const liveActivityReview=!!process.env.GEMINI_PET_TEST&&process.argv.includes('--observe-live-activity');
const pointerProfile=!!process.env.GEMINI_PET_TEST&&process.argv.includes('--measure-pointer');
const measureResources=resourceProfile||liveActivityReview||pointerProfile;
const resourceCounters={atlasRequests:0,stateCommits:0,hoverSamples:0,dragSamples:0};
const scopedTestCids=process.env.GEMINI_PET_TEST?(process.env.GEMINI_PET_TEST_CIDS??process.env.GEMINI_PET_TEST_CID??'').split(',').filter(Boolean):[];
const testEventFloor=liveActivityReview?Number(process.env.GEMINI_PET_TEST_EVENT_FLOOR):0;
if(liveActivityReview&&(!scopedTestCids.length||scopedTestCids.length>2||new Set(scopedTestCids).size!==scopedTestCids.length||scopedTestCids.some(cid=>!UUID.test(cid))||!Number.isSafeInteger(testEventFloor)||testEventFloor<=0))throw Error('isolated-live-review-scope-required');
function withinTestScope(event:{cid:string;at:number}){
 return (!scopedTestCids.length||scopedTestCids.includes(event.cid))&&(!testEventFloor||event.at>=testEventFloor);
}
const visibility=new VisibilityGate<BrowserWindow>();
let nativeObserver:NativeObserver|undefined;
let openingNoticeId:string|undefined;
let companion:CompanionHost|undefined;
let panelView:'settings'|'companion'='settings';
let bubble:string|undefined;
let bubbleTimer:NodeJS.Timeout|undefined;
let companionActionInstance:number|undefined;
let externalAction:{id:string;instance:number;acknowledged:boolean;timer:NodeJS.Timeout}|undefined;
function clearCompanionBubble(){
 clearTimeout(bubbleTimer);bubbleTimer=undefined;bubble=undefined;
}
function actionBlock(){
 if(visibility.active||!win?.isVisible()||state.settings.mini)return '角色目前未顯示';
 if(pointer.armed)return '正在拖曳角色';
 if(state.settings.reducedMotion)return '已開啟減少動畫';
 if(activities(state).some(row=>row.state==='waiting'||row.state==='error'))return '優先顯示待處理狀態';
}
function playCompanionAction(id:string){
 if(actionBlock())return;
 if(!Object.hasOwn(scheduler.character.actions,id))return;
 try {scheduler.playAction(id);} catch {return;}
 companionActionInstance=scheduler.current?.instance;
 broadcast();
}
function cancelCompanionAction(){
 if(companionActionInstance===undefined)return;
 if(scheduler.current?.instance===companionActionInstance)scheduler.current=undefined;
 companionActionInstance=undefined;
}
function actionResult(id:string,result:{ok:true;actionId:string}|{ok:false;error:string}){
 atomic(path.join(DATA,'action-results',id+'.json'),result);
}
function cancelExternalAction(reason:string){
 const action=externalAction;
 if(!action)return;
 clearTimeout(action.timer);
 externalAction=undefined;
 if(scheduler.current?.instance===action.instance)scheduler.current=undefined;
 if(!action.acknowledged)actionResult(action.id,{ok:false,error:reason});
}
function queueExternalAction(event:{id:string;at:number;actionId:string}){
 const now=Date.now();
 scheduler.resolve(now);
 if(externalAction&&scheduler.current?.instance!==externalAction.instance)cancelExternalAction('動作已結束');
 try {
  // Leave room for renderer confirmation within the existing MCP three-second wait.
  if(!Number.isSafeInteger(event.at)||event.at>now||now-event.at>1750)throw Error('過期動作');
  const block=actionBlock();
  if(block)throw Error(block);
  scheduler.playAction(event.actionId,now);
 }catch(error){actionResult(event.id,{ok:false,error:(error as Error).message});return;}
 externalAction={id:event.id,instance:scheduler.current!.instance,acknowledged:false,timer:setTimeout(()=>{
  cancelExternalAction('桌寵未繪出動作');broadcast();
 },1000).unref()};
 broadcast();
}
function companionIdle(){
 return {visible:!!win?.isVisible()&&!visibility.active,
  blocked:pointer.armed||!!mini||contextMenu||activities(state).some(row=>['working','thinking','waiting','error'].includes(row.state))};
}
let openingActivityCid:string|undefined;
let questions=new Map<string,QuestionView>();
const answeringQuestions=new Set<string>();
const attemptedQuestions=new Map<string,string>();
const completedTools=new Map<string,string>();
const titleReads=new Map<string,number>();
let state:PetState;let win:BrowserWindow;let tray:Tray;let panel:BrowserWindow|undefined;let scheduler:ActionScheduler;let receipts:ChatReceipts;
let desktopTypeface:DesktopTypeface|undefined;let fontSyncRevision=0;
let saveTimer:NodeJS.Timeout|undefined;let captureTimer:NodeJS.Timeout|undefined;let actionTimer:NodeJS.Timeout|undefined;
let inboxWatcher:fs.FSWatcher|undefined;let inboxTimer:NodeJS.Timeout|undefined;let inboxPoll:NodeJS.Timeout|undefined;let fontTimer:NodeJS.Timeout|undefined;let parentTimer:NodeJS.Timeout|undefined;
let requestedRects:Electron.Rectangle[]=[];let lastHover=false;let inFlight=new Set<string>();let quitting=false;let processed=0;let lastDirty=0;
let lastShape='';const pointer=new DragController();let contextMenu=false;let mini:BrowserWindow|undefined;let miniReady=false;let miniClosing=false;let miniTarget:string|undefined;let miniSelecting=false;let miniBusy=false;const foregroundView=new ForegroundTracker();let noticeExpanded=false;
const miniMedia=new WeakMap<BrowserWindow,Set<string>>();
const receiptChecks=new Map<string,Promise<void>>();
let bridgeGeneration=0;let bridgeTransport=false;let nativeBridgeReady=false;
const overlayOperations=new Set(['foreground','regions','character-bounds','menu','menu-close','hide','settings','chat','new','toggle-notifications','navigate','navigate-activity','answer-activity','dismiss','action','action-painted','drag-start','drag-end','configure','companion-open','companion-touch']);
const miniOperations=new Set(['mini-ready','mini-motion-origin','mini-close','mini-layout','context-candidates','configure-prompt','projects','attach-transfer','release-media','attach','send','check-receipt','open-receipt','dismiss-receipt']);
const settingsOperations=new Set(['new','configure','fonts','import-character','export-diagnostics']);
const companionOperations=new Set<string>(companionWindowOps);
let pointerTimer:NodeJS.Timeout|undefined;
let pointerMode:'off'|'hover'|'drag'='off';
let viewportSize={width:440,height:650};
let characterSilhouette:Rect|null|undefined;
let expandedNoticeSide:NoticeSide='below';
function viewportPet(){return petRect(viewportSize.width,viewportSize.height,state.settings.size);}
function positionViewport(origin:{x:number;y:number}){
 // Windows can round a reported size up at fractional DPI. Feeding that
 // size back via setPosition grows the window on successive moves.
 win.setBounds({...origin,...viewportSize});
}
function setProximity(inside:boolean){
 if(inside===lastHover)return;
 lastHover=inside;
 if(!quitting&&!win.isDestroyed())win.webContents.send('pet:proximity',inside);
}
function sampleProximity(){
 if(measureResources)resourceCounters.hoverSamples++;
 const cursor=screen.getCursorScreenPoint(),bounds=win.getBounds();
 const x=cursor.x-bounds.x,y=cursor.y-bounds.y;
 setProximity(requestedRects.some(r=>x>=r.x&&x<=r.x+r.width&&y>=r.y&&y<=r.y+r.height));
}
function refreshPointerSampling(){
 const next=quitting||win.isDestroyed()||!win.isVisible()||mini?'off':pointer.armed?'drag':requestedRects.length?'hover':'off';
 if(next===pointerMode)return;
 clearInterval(pointerTimer);pointerTimer=undefined;pointerMode=next;
 if(next==='off'){setProximity(false);return;}
 if(next==='hover')sampleProximity();
 pointerTimer=setInterval(next==='drag'?sampleDrag:sampleProximity,next==='drag'?16:50).unref();
}
function overlayCenter(bounds:Electron.Rectangle,pet:Electron.Rectangle){
 const anchor=state.settings.mini?toolbarRect(pet,true):characterSilhouette?scaleRect(pet,characterSilhouette):pet;
 return {x:Math.round(bounds.x+anchor.x+anchor.width/2),y:Math.round(bounds.y+anchor.y+anchor.height/2)};
}
function activityCard(){
 if(mini)return;
 const active=activities(state).filter(c=>['thinking','working','waiting','unknown'].includes(c.state));
 const cap=capabilities(),isAvailable=(question:QuestionView)=>question.permissionTarget!==undefined?cap.permissionAnswer:cap.questionAnswer;
 const questionCid=active.find(c=>{const pending=questions.get(c.cid);return pending&&isAvailable(pending);})?.cid;
 const preferredCid=preferred(state)?.cid;
 const conversation=active.find(c=>c.cid===(questionCid||preferredCid))??active[0];
 if(!conversation)return;
 const {cid,state:status}=conversation;
 const offered=questions.get(cid);
 const question=offered&&isAvailable(offered)&&status!=='unknown'&&attemptedQuestions.get(cid)!==offered.id?offered:undefined;
 return {cid,status,title:conversationTitle(cid,conversation.title)??'未命名對話',count:active.length,
  tool:status==='thinking'||status==='working'?completedTools.get(cid):undefined,
  question,answering:answeringQuestions.has(cid),opening:openingActivityCid===cid};
}
function layout(card=activityCard()){
 const b=win.getBounds(),pet=viewportPet(),d=screen.getDisplayNearestPoint(overlayCenter(b,pet)),a=d.workArea;
 const area={x:a.x-b.x,y:a.y-b.y,width:a.width,height:a.height};
 const activityHeight=card?(card.question?questionCardHeight(card.question.options.length,card.question.permissionTarget!==undefined):activityCardHeight):0;
 const placement=overlayPlacement(pet,area,viewportSize.height,state.settings.mini,activityHeight);
 const noticeSide=notificationSide(placement,physicalCard(d.scaleFactor).height,state.notices.length,expandedNoticeSide);
 expandedNoticeSide=noticeExpanded?noticeSide:'below';
 return {pet,area,scaleFactor:d.scaleFactor,noticeSide,placement};
}
function sampleDrag(){
 if(!pointer.armed||!win||win.isDestroyed())return;
 if(measureResources)resourceCounters.dragSamples++;
 const cursor=screen.getCursorScreenPoint(),bounds=win.getBounds(),wasActive=pointer.active;
 const position=pointer.move(cursor,viewportPet(),screen.getDisplayNearestPoint(cursor).workArea,state.settings.mini,characterSilhouette);
 if(!position)return;
 if(position.x!==bounds.x||position.y!==bounds.y)positionViewport(position);
 if(!wasActive){
  if(process.platform==='win32')win.moveTop();
  shape();win.webContents.send('pet:dragging',true);
  if(bubble)broadcast();
 }
}
function endDrag({released=false, notifyRenderer=true}={}){
 if(!pointer.armed)return pointer.finish();
 // Capture loss, a menu and window hiding keep the last accepted position.
 if(released)sampleDrag();
 const result=pointer.finish(released);
 refreshPointerSampling();
 if(result.moved){constrain();saveBounds();}
 if(win&&!win.isDestroyed()){
  if(result.moved)shape();
  if(notifyRenderer)win.webContents.send('pet:drag-cancel');
  if(result.moved)win.webContents.send('pet:dragging',false);
 }
 return result;
}
let characterCatalog:Map<string,CharacterPack>;
protocol.registerSchemesAsPrivileged([{scheme:'pet-asset',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}}]);
if(process.env.GEMINI_PET_TEST&&!process.env.GEMINI_PET_DATA)throw Error('隔離測試必須明確指定資料目錄');
const health:Record<string,{ok:boolean;at:number;code:string}>={};
function setHealth(source:string,ok:boolean,code:string){health[source]={ok,at:Date.now(),code};}
function flush(){if(saveTimer)clearTimeout(saveTimer);saveTimer=undefined;pruneConversations(state);atomic(statePath,state);if(measureResources)resourceCounters.stateCommits++;lastDirty=0;}
function dirty(){if(quitting)return;lastDirty=Date.now();if(!saveTimer)saveTimer=setTimeout(flush,500);}
const windowReview=!!process.env.GEMINI_PET_TEST&&process.argv.includes('--record-character-window');
function previousSendPending(){return !!mini&&!miniBusy&&inFlight.has(miniTarget??'new');}
let miniCreateOperation:string|undefined;
function miniReceipt(){return mini&&receipts.latest(miniTarget);}
function miniUnknown(){const receipt=miniReceipt();return !!receipt&&!receipt.dismissed&&['pending','unknown'].includes(receipt.status);}
function checkReceipt(operationId:string){
 const current=receiptChecks.get(operationId);
 if(current)return current;
 const receipt=receipts.pending().find(r=>r.operationId===operationId);
 if(!receipt||!bridgeTransport||quitting||inFlight.has(receipt.target??'new'))return;
 const read=async()=>{
  const response=await request('chat.receipt',{operationId},undefined,6000);
  if(quitting)return;
  const recovered=receipts.reconcile(operationId,response);
  if(mini&&miniCreateOperation===operationId&&recovered?.status==='confirmed')miniTarget=recovered.cid;
  broadcast();
 };
 const checking=read().finally(()=>receiptChecks.delete(operationId));
 receiptChecks.set(operationId,checking);
 return checking;
}
function snapshot(includeActivity=true,includeMini=false,includeCompanion=false){
 const activity=activityCard(),summary=activities(state),cid=miniTarget;
 const relevant=includeActivity?new Set(state.notices.flatMap(n=>[n.cid,noticeDestination(n)])):new Set(includeMini&&cid?[cid]:[]);
 const conversations=Object.fromEntries([...relevant].flatMap(id=>{const c=state.conversations[id];return c?[[id,{title:c.title,state:c.state}]]:[];}));
 const action=scheduler.resolve();
 const actionRequest=includeActivity&&externalAction&&!externalAction.acknowledged&&externalAction.instance===scheduler.current?.instance?externalAction.id:undefined;
 return {companionEnabled:companion?.enabled===true,companion:includeCompanion?companion?.view():undefined,companionBubble:includeActivity?bubble:undefined,state:{settings:state.settings,conversations,notices:includeActivity?state.notices:[]},activity:includeActivity?activity:undefined,activeCount:summary.filter(c=>['working','thinking','waiting'].includes(c.state)).length,openingActivityCid,character:scheduler.character,characters:[...characterCatalog.values()].map(p=>({id:p.manifest.id,name:p.manifest.name})),action,actionRequest,actionInstance:scheduler.current?.instance??0,profile:measureResources,windowReview,fonts:fontPresentation(state.settings,desktopTypeface),health,capabilities:capabilities(),layout:win?layout(activity):undefined,contextMenu,miniOpen:mini?.isVisible()===true,miniTarget,miniBusy,miniUnknown:miniUnknown(),miniPreviousSend:previousSendPending(),receipt:includeMini?miniReceipt():undefined,bridgeGeneration,noticeExpanded,openingNoticeId,primary:preferred(state)?.cid,managed:!!process.env.ANTIGRAVITY_LS_ADDRESS,version:VERSION};
}
function broadcast(){
 if(quitting||!win||win.isDestroyed())return;
 if(externalAction){
  scheduler.resolve();
  const blocked=actionBlock();
  if(blocked||scheduler.current?.instance!==externalAction.instance)cancelExternalAction(blocked??'動作已結束');
 }
 if(companionActionInstance!==undefined){
  scheduler.resolve();
  if(!companion?.enabled||actionBlock()||scheduler.current?.instance!==companionActionInstance)cancelCompanionAction();
 }
 if(bubble&&(!companion?.enabled||!companionIdle().visible||companionIdle().blocked))clearCompanionBubble();
 for(const w of [win,panel,mini])if(w&&!w.isDestroyed()&&!w.webContents.isDestroyed())w.webContents.send('pet:state',snapshot(w===win,w===mini,w===panel&&panelView==='companion'));
 clearTimeout(actionTimer);actionTimer=undefined;
 const deadline=scheduler.current?.until;
 if(deadline!==undefined)actionTimer=setTimeout(broadcast,Math.max(1,Math.ceil(deadline-Date.now()))).unref();
}
function constrain(){
 if(!state.settings.mini&&characterSilhouette===undefined)return;
 const bounds=win.getBounds(),pet=viewportPet(),display=screen.getDisplayNearestPoint(overlayCenter(bounds,pet));
 const origin=clampOrigin(bounds,pet,display.workArea,state.settings.mini,characterSilhouette);
 if(origin.x!==bounds.x||origin.y!==bounds.y)positionViewport(origin);
}
function shape(){
 if(win.isDestroyed())return;
 refreshPointerSampling();
 try{
  if(mini)win.setIgnoreMouseEvents(true,{forward:true});
  else win.setIgnoreMouseEvents(false);
  const bounds=win.getBounds();
  // Windows uses the region for both hit testing and drawing. During
  // capture keep the entire animation canvas in the drawing region.
  const regions=pointer.active&&!state.settings.mini?[...requestedRects,viewportPet()]:requestedRects;
  const rects=regions.map(r=>{
   const x=Math.max(0,Math.floor(r.x)),y=Math.max(0,Math.floor(r.y));
   return {x,y,width:Math.min(bounds.width,Math.ceil(r.x+r.width))-x,height:Math.min(bounds.height,Math.ceil(r.y+r.height))-y};
  }).filter(r=>r.width>0&&r.height>0);
  const key=JSON.stringify(rects);
  if(key===lastShape)return;
  win.setShape(rects.length?rects:[{x:0,y:0,width:1,height:1}]);
  lastShape=key;
  setHealth('hit-region',true,'standard-electron-setShape');
 }catch{
  lastShape='';
  setHealth('hit-region',false,'shape-unavailable');
  win.setIgnoreMouseEvents(true,{forward:true});
 }
}
async function syncFonts(){
 const revision=++fontSyncRevision;
 let next:DesktopTypeface|undefined;
 if(!state.settings.fontOverride&&capabilities().typefaceSync){
  const result=await request<DesktopTypeface>('appearance.typeface');
  if(result.status==='confirmed'&&capabilities().typefaceSync)next=DESKTOP_TYPEFACES.find(value=>value===result.value);
 }
 if(quitting||revision!==fontSyncRevision||next===desktopTypeface)return;
 desktopTypeface=next;
 broadcast();
}
function updateActivityDetails(e:PetEvent){
 if(e.source!=='hook'||e.lateTerminal||e.recovered)return;
 if(e.turnStarted||e.event==='SessionStart'||e.error||e.event==='Stop'&&e.fullyIdle){
  completedTools.delete(e.cid);questions.delete(e.cid);attemptedQuestions.delete(e.cid);
 }
 if(e.event==='PostToolUse'&&e.tool&&!e.error){
  const name=e.tool.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,70);
  if(name)completedTools.set(e.cid,name.toLowerCase()==='run_command'?'已執行命令':`已執行 ${name}`);
 }
}
function consumeActivity(e:any){if(!e||!withinTestScope(e))return;const known=!!state.conversations[e.cid];if(apply(state,e,foregroundView.current())){updateActivityDetails(e);processed++;dirty();const notice=state.notices.at(-1);if(notice&&notice.id===e.id){queueSystemNotice(notice);titleReads.delete(notice.cid);void nativeObserver?.refresh();}else if(!known)void nativeObserver?.refresh();scheduler.setActivity(preferred(state)?.state??'idle');broadcast();}}
async function openNoticeConversation(id:string,fallback?:Notice){
 if(openingNoticeId||openingActivityCid)return;
 const notice=state.notices.find(n=>n.id===id)??fallback;
 if(!notice)return;
 const {cid}=notice;
 openingNoticeId=id;broadcast();
 try{
  if(notice&&!notice.target&&capabilities().activityRead){
   const response=await request<NativeActivityObservation[]>('activity.inspect',{cids:[cid],includeTitles:true});
   const item=response.status==='confirmed'&&Array.isArray(response.value)?response.value.find(e=>e.cid===cid):undefined;
   if(item&&!notice.target&&reconcileNoticeMetadata(state,item)){dirty();broadcast();}
  }
  const target=noticeDestination(notice);
  const observedAt=await navigate(target);
  foregroundView.accept({cid:target,observedAt,ok:true,foreground:true});
  acknowledge(state,cid,[id]);dirty();
 }finally{openingNoticeId=undefined;broadcast();}
}
const pendingSystemNotices=new Map<string,NodeJS.Timeout>();
function queueSystemNotice(notice:Notice){
 if(!state.settings.systemNotifications||!Notification.isSupported())return;
 if((foregroundView.confirmedAt()??0)>=notice.at){showSystemNotice(notice.id);return;}
 // Give the next foreground sample time to acknowledge a card before showing a toast.
 pendingSystemNotices.set(notice.id,setTimeout(()=>showSystemNotice(notice.id),4500).unref());
}
function showSystemNotice(id:string){
 clearTimeout(pendingSystemNotices.get(id));pendingSystemNotices.delete(id);
 const notice=state.notices.find(n=>n.id===id);
 if(quitting||!notice||!state.settings.notifications||!state.settings.systemNotifications||!state.settings.notificationTypes.includes(notice.kind))return;
 const target=noticeDestination(notice);
 if((foregroundView.confirmedAt()??0)>=notice.at&&foregroundView.current()===target)return;
 const body=notice.kind==='waiting'?'有工作需要你處理':notice.kind==='error'?'有工作發生錯誤':'有工作已完成';
 const title=(target!==notice.cid?noticeTitle(state,notice):undefined)??'Gemini 工作通知';
 let toastXml:string|undefined;
 if(process.platform==='win32'&&!process.env.GEMINI_PET_TEST){
  const configRoot=path.join(os.homedir(),'.gemini','config'),links='local-conversation-links';
  const settings=read<any>(path.join(configRoot,'config.json'),{});
  if(settings?.plugins?.[links]?.enabled!==false&&settings?.sidecars?.[links+'/broker']?.enabled!==false&&
    fs.existsSync(path.join(configRoot,'plugins',links,'plugin.json')))toastXml=windowsNoticeXml(target,title,body);
 }
 const toast=new Notification({title,body,silent:true,...(toastXml?{toastXml}:{})});
 toast.on('failed',()=>setHealth('notifications',false,'windows-notification-unavailable'));
 if(!toastXml)toast.on('click',()=>{if(!quitting)void openNoticeConversation(notice.id,notice).catch(()=>setHealth('navigation',false,'open-failed'));});
 toast.show();
}
function pollInbox(){try{ingest();}catch{setHealth('inbox',false,'unavailable');}}
function scheduleIngest(ms:number){if(!quitting&&!inboxTimer)inboxTimer=setTimeout(()=>{inboxTimer=undefined;pollInbox();},ms).unref();}
function ingest(){if(quitting)return;let removed=0;const dir=path.join(DATA,'inbox');fs.mkdirSync(dir,{recursive:true});for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json')).slice(0,200)){
  const file=path.join(dir,name);const e=read<any>(file,null);try{fs.unlinkSync(file);removed++;}catch{continue;}if(!e)continue;
  if(process.env.GEMINI_PET_TEST&&e.event==='test-disconnect-bridge'){disconnectBridgeForTest();continue;}
  if(process.env.GEMINI_PET_TEST&&e.event==='test-inspect'){
   const inspected=mini;
   const geometry=e.inspectGeometry===true?{layout:layout(),displays:screen.getAllDisplays().map(d=>({workArea:d.workArea,scaleFactor:d.scaleFactor})),armed:pointer.armed,dragging:pointer.active,
    ...(pointerProfile?{pointerSampling:{mode:pointerMode,hover:resourceCounters.hoverSamples,drag:resourceCounters.dragSamples}}:{})}:undefined;
   const observation={at:Date.now(),connection:health.bridge,action:scheduler.resolve(),primary:preferred(state)?.cid,main:{bounds:win.getBounds(),visible:win.isVisible(),focused:win.isFocused()},mini:inspected&&!inspected.isDestroyed()?{bounds:inspected.getBounds(),visible:inspected.isVisible(),focused:inspected.isFocused(),loading:inspected.webContents.isLoading(),title:inspected.getTitle()}:null,contextMenu,miniBusy,miniUnknown:miniUnknown(),miniTarget:miniTarget??null,miniPreviousSend:previousSendPending(),shapeRows:requestedRects.length,geometry};
   const report=path.join(DATA,'ui-test-observation.json');
   if(liveActivityReview&&e.inspectLive===true){
    const cid=foregroundView.current();
    const live={foregroundCid:scopedTestCids.includes(cid??'')?cid:undefined,
     states:scopedTestCids.map(cid=>({cid,state:state.conversations[cid]?.state,notices:state.notices.filter(n=>n.cid===cid&&n.kind==='done').length,waitingNotices:state.notices.filter(n=>n.cid===cid&&n.kind==='waiting').length})),
     counters:{...resourceCounters},processes:app.getAppMetrics().map(p=>({type:p.type,cpuPercent:p.cpu.percentCPUUsage,memory:p.memory}))};
    void win.webContents.executeJavaScript(`({active:Number(document.querySelector('.activity')?.dataset.activeCount??0),profile:window.__petProfile})`)
     .then(rendered=>atomic(report,{...observation,live:{...live,rendered}})).catch(()=>atomic(report,{...observation,live}));
   }else if(e.inspectDraft===true&&inspected&&!inspected.isDestroyed()){
    // QA-only metadata. The editable text never leaves its renderer.
    void inspected.webContents.executeJavaScript(`(()=>{const field=document.querySelector('textarea');return {inputFocused:document.activeElement===field,length:field?.value.length??0,lines:field?.value.split('\\n').length??0,sendDisabled:document.querySelector('button[aria-label="傳送訊息"]')?.disabled===true}})()`).then(draft=>atomic(report,{...observation,draft})).catch(()=>atomic(report,observation));
   }else atomic(report,observation);
   continue;
  }
  if(e.event==='quit'){
   if(e.pid===undefined||e.pid===process.pid&&e.hostPid===Number(process.env.GEMINI_PET_HOST_PID)&&Number.isFinite(e.at)&&e.at>=launchedAt&&Date.now()-e.at<15000){app.quit();return;}
   continue;
  }
  if(e.event==='open'){state.settings.visible=true;showMain();broadcast();continue;}
  if(e.event==='settings'){openSettings();continue;}if(e.event==='chat'){openMini();continue;}
  if(e.event==='capture') {const seconds=Math.min(5,Math.max(1,e.seconds||3));suppressWindows('capture');atomic(path.join(DATA,'capture-ack.json'),{id:e.id,at:Date.now()/1000});if(captureTimer)clearTimeout(captureTimer);captureTimer=setTimeout(()=>restoreWindows('capture'),seconds*1000);continue;}
  if(e.event==='action') {if(UUID.test(e.id))queueExternalAction(e);continue;}
  // This inbox accepts cosmetic controls only; App events arrive via bridge IPC.

}if(fs.readdirSync(dir).some(n=>n.endsWith('.json')))scheduleIngest(removed?0:1000);}
function suppressWindows(reason:'capture'|'lock'){
 const visibleMini=!miniClosing&&mini?.isVisible()?mini:undefined;
 visibility.suppress(reason,{main:win.isVisible(),panel:panel?.isVisible()?panel:undefined,mini:visibleMini,
  focusedMini:visibleMini?.isFocused()?visibleMini:undefined});
 companion?.interact();clearCompanionBubble();cancelCompanionAction();
 endDrag();win.hide();panel?.hide();mini?.hide();
}
function restoreWindows(reason:'capture'|'lock'){
 const before=visibility.resume(reason);
 if(!before)return;
 companion?.interact();
 if(before.main&&state.settings.visible)win.showInactive();
 if(before.panel===panel&&panel&&!panel.isDestroyed())panel.showInactive();
 if(before.mini===mini&&mini&&!miniClosing&&!mini.isDestroyed()){
  if(before.focusedMini===mini)mini.show();
  else mini.showInactive();
 }
 shape();broadcast();
}
function showMain(){if(!visibility.deferMain())win.showInactive();}
function showAuxiliary(window:BrowserWindow,kind:'panel'|'mini'){if(window.isDestroyed()||visibility.defer(kind,window))return;window.show();window.moveTop();window.focus();}
function setContextMenu(open:boolean){
 if(contextMenu===open)return;
 contextMenu=open;
 win.setFocusable(open);
 // On Windows setFocusable(true) also clears the taskbar exclusion.
 if(process.platform==='win32'&&open)win.setSkipTaskbar(true);
 if(open)win.focus();
 else if(win.isFocused())win.blur();
}
function dismissContextMenu(){if(contextMenu){setContextMenu(false);broadcast();}}
function miniBounds(mode?:string,composerHeight?:number){
 const bounds=win.getBounds(),{area,scaleFactor,placement:{toolbar}}=layout();
 const width=notificationWidth(area.width,scaleFactor);
 const compactHeight=typeof composerHeight==='number'&&Number.isInteger(composerHeight)
  ?Math.max(toolbar.height,Math.min(miniComposerMaxHeight,composerHeight)):toolbar.height;
 const height=Math.min(mode==='menu'?360:mode==='details'?170:compactHeight,area.height);
 const x=Math.max(area.x,Math.min(Math.round(toolbar.x+(toolbar.width-width)/2),area.x+area.width-width));
 const y=Math.max(area.y,Math.min(toolbar.y+toolbar.height-height,area.y+area.height-height));
 return {x:bounds.x+x,y:bounds.y+y,width,height};
}
function openMini(cid?:string){
 if(mini&&!mini.isDestroyed()){if(miniReady&&!miniClosing)showAuxiliary(mini,'mini');return;}
 if(cid&&!UUID.test(cid))throw Error('Invalid conversation');
 endDrag();panel?.hide();setContextMenu(false);
 miniTarget=cid;miniCreateOperation=undefined;miniBusy=false;
 const opened=mini=new BrowserWindow({...miniBounds(),movable:false,resizable:false,frame:false,transparent:true,roundedCorners:false,hasShadow:false,alwaysOnTop:true,skipTaskbar:true,show:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 miniMedia.set(opened,new Set());
 shape();secure(opened);opened.setContentProtection(!process.env.GEMINI_PET_TEST);
 if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','created');
 const readyTimeout=setTimeout(()=>{if(mini===opened&&!miniReady)opened.close();},5000).unref();
 opened.loadFile(path.join(ROOT,'ui/index.html'),{query:{view:'mini'}}).then(()=>{
  if(opened.isDestroyed()||mini!==opened)return;
  if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','loaded');
 }).catch(()=>{setHealth('mini',false,'load-failed');if(!opened.isDestroyed())opened.close();broadcast();});
 opened.webContents.on('render-process-gone',()=>{if(!opened.isDestroyed())opened.close();});
 opened.on('focus',()=>{if(mini===opened&&!opened.isDestroyed())opened.moveTop();});
 opened.on('blur',()=>{if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','blur');if(mini===opened&&!miniSelecting&&!visibility.active)opened.webContents.send('pet:outside');});
 opened.on('closed',()=>{
  clearTimeout(readyTimeout);
  if(mini!==opened)return;
  if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','closed');
  if(!miniBusy)releaseMiniMedia(opened);
  mini=undefined;miniReady=false;miniClosing=false;miniTarget=undefined;miniBusy=false;miniSelecting=false;shape();broadcast();
 });
 broadcast();
 const receipt=miniReceipt();
 if(receipt)void checkReceipt(receipt.operationId)?.catch(()=>setHealth('chat-receipts',false,'write-failed'));
}
function openSettings(){openPanel('settings');}
function openPanel(view:'settings'|'companion'){
 dismissContextMenu();
 if(panel&&!panel.isDestroyed()&&panelView!==view)panel.close();
 if(panel&&!panel.isDestroyed()){
  if(!panel.webContents.isLoadingMainFrame())showAuxiliary(panel,'panel');
  return;
 }
 const opened=new BrowserWindow({width:600,height:680,minWidth:440,minHeight:450,title:view==='companion'?'Gemini · 碎碎念':'Gemini · 設定',backgroundColor:'#19171d',
  show:false,skipTaskbar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 panel=opened;panelView=view;
 secure(opened);
 if(view==='companion')opened.on('blur',()=>companion?.closeView());
 if(view==='companion')opened.setContentProtection(!process.env.GEMINI_PET_TEST);
 opened.webContents.on('render-process-gone',()=>{if(!opened.isDestroyed())opened.destroy();});
 opened.on('closed',()=>{if(panel===opened){panel=undefined;if(view==='companion')companion?.closeView();}});
 void opened.loadFile(path.join(ROOT,'ui/index.html'),{query:{view}}).then(()=>{
  if(panel!==opened||opened.isDestroyed())return;
  showAuxiliary(opened,'panel');broadcast();
  if(view==='companion')void companion?.start();
 }).catch(()=>{
  if(opened.isDestroyed())return;
  setHealth('panel',false,'load-failed');opened.close();
 });
}
function releaseMiniMedia(owner:BrowserWindow,ids?:unknown){
 const owned=miniMedia.get(owner);
 if(!owned)return;
 const released=ids===undefined?[...owned]:Array.isArray(ids)?ids.filter(id=>owned.has(id)):[];
 for(const id of released)owned.delete(id);
 if(released.length&&!quitting&&bridgeTransport)void request('context.release',{ids:released});
}
async function attachMiniFile(owner:BrowserWindow,kind:'file'|'folder',file:string,source?:FileTransferSource){
 const generation=bridgeGeneration;
 const reply=await request('context.attach',{kind,path:file,source});
 if(generation!==bridgeGeneration)return {code:'attachment-reconnect'};
 if(reply.status!=='confirmed')return {code:reply.code};
 if(kind==='file'&&typeof reply.value?.id==='string'){
  if(mini!==owner||owner.isDestroyed()){
   void request('context.release',{ids:[reply.value.id]});
   return {code:'attachment-unavailable'};
  }
  miniMedia.get(owner)?.add(reply.value.id);
 }
 return {item:reply.value};
}
async function attachTransfer(owner:BrowserWindow,value:{source?:FileTransferSource;path?:unknown;name?:unknown;mimeType?:unknown;bytes?:unknown}){
 const {fileExtensions,fileTransfers}=capabilities();
 const source=value?.source;
 if(!source||!fileTransfers.includes(source))return {code:'file-transfer-unverified'};
 if(!fileExtensions.length)return {code:'media-type-unverified'};
 const attach=(file:string)=>{
  if(mini!==owner||owner.isDestroyed())return {code:'attachment-unavailable'};
  return attachMiniFile(owner,'file',file,source);
 };
 if(typeof value.path==='string')return attach(value.path);
 if(!(value.bytes instanceof Uint8Array)||!value.bytes.length||value.bytes.length>20*1024*1024)
  return {code:'file-too-large'};
 const name=typeof value.name==='string'?path.basename(value.name):'';
 const imageExtension=value.mimeType==='image/png'?'png':value.mimeType==='image/jpeg'?'jpeg':value.mimeType==='image/webp'?'webp':'';
 const extension=path.extname(name).slice(1).toLowerCase()||imageExtension;
 if(!fileExtensions.includes(extension))return {code:'media-type-unverified'};
 const stem=path.basename(name,path.extname(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100);
 const scratch=await fs.promises.mkdtemp(path.join(os.tmpdir(),'agy-paste-'));
 const file=path.join(scratch,'clipboard'+(stem?'-'+stem:'')+'.'+extension);
 try{
  await fs.promises.writeFile(file,value.bytes,{flag:'wx',mode:0o600});
  return await attach(file);
 }finally{
  await fs.promises.unlink(file).catch(()=>{});
  await fs.promises.rmdir(scratch).catch(()=>{});
 }
}
function secure(w:BrowserWindow){w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());w.webContents.session.setPermissionRequestHandler((_,__,callback)=>callback(false));}
function saveBounds(){const b=win.getBounds();if(b.x===state.settings.x&&b.y===state.settings.y)return;state.settings.x=b.x;state.settings.y=b.y;dirty();}
function resizeViewport(preservePosition=true){
 if(!win||win.isDestroyed())return;
 endDrag();
 const bounds=win.getBounds(),before=viewportPet();
 const area=screen.getDisplayNearestPoint(overlayCenter(bounds,before)).workArea;
 const width=Math.min(600,area.width),height=Math.min(780,area.height);
 const after=petRect(width,height,state.settings.size);
 const position=preservePosition?{x:bounds.x+before.x-after.x,y:bounds.y+before.y-after.y}:bounds;
 const boundsReady=state.settings.mini||characterSilhouette!==undefined;
 const origin=boundsReady?clampOrigin(position,after,area,state.settings.mini,characterSilhouette):position;
 viewportSize={width,height};positionViewport(origin);
 if(boundsReady)saveBounds();
 shape();broadcast();
}
function selectCharacter(pack:CharacterPack){
 endDrag();
 characterSilhouette=undefined;
 state.settings.character=pack.manifest.id;
 scheduler=new ActionScheduler(pack.manifest,state.settings.animationSpeed);
 scheduler.setActivity(preferred(state)?.state??'idle');
}
async function serveCharacterAsset(request:Request){
 const file=characterAssetPath(characterCatalog,new URL(request.url));
 if(request.method!=='GET'||!file)return new Response(null,{status:404});
 try{
  if(await fs.promises.realpath(file)!==file)return new Response(null,{status:404});
  if(measureResources)resourceCounters.atlasRequests++;
  const response=await net.fetch(pathToFileURL(file).href);
  if(response.ok)return new Response(response.body,{headers:{'Content-Type':path.extname(file).toLowerCase()==='.webp'?'image/webp':'image/png','Access-Control-Allow-Origin':'*'}});
 }catch{}
 return new Response(null,{status:404});
}
async function main(){app.setAppUserModelId('Gemini.DesktopPet');app.setAccessibilitySupportEnabled(true);Menu.setApplicationMenu(null);fs.mkdirSync(DATA,{recursive:true});
  receipts=new ChatReceipts(path.join(DATA,'chat-receipts.json'));
  const raw=read<any>(statePath,undefined);
  if(raw===undefined?fs.existsSync(statePath):!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('無法讀取既有桌寵資料，資料檔已保留');
  const migrated=migrate(raw);
  if(raw&&raw.schemaVersion!==3){const backup=path.join(DATA,'migration-backups',Date.now()+'.json');atomic(backup,raw);atomic(statePath,migrated);}
  state=migrated;const packs=characters();characterCatalog=new Map(packs.map(pack=>[pack.manifest.id,pack]));selectCharacter(characterCatalog.get(state.settings.character)??packs[0]);
  companion=new CompanionHost(DATA,{
   changed:broadcast, idle:companionIdle, visible:()=>panelView==='companion'&&panel?.isVisible()===true,
   report:()=>diagnostic('error','companion','companion-unavailable'),
   reaction:turn=>{
    if(!companion?.enabled||!companionIdle().visible||companionIdle().blocked)return;
    clearCompanionBubble();
    bubble=turn.reply.slice(0,140);
    bubbleTimer=setTimeout(()=>{clearCompanionBubble();broadcast();},6500).unref();
    playCompanionAction(responseAction(turn));broadcast();
   },
  });
  protocol.handle('pet-asset',serveCharacterAsset);
  setHealth('bridge',false,'connecting');
  const isWindows=process.platform==='win32';
  win=new BrowserWindow({...viewportSize,x:state.settings.x,y:state.settings.y,transparent:true,frame:false,alwaysOnTop:!isWindows,hasShadow:false,skipTaskbar:true,resizable:false,show:false,focusable:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:true}});
  // Electron's default floating level puts the overlay behind the Windows taskbar.
  if(isWindows)win.setAlwaysOnTop(true,'pop-up-menu');
  secure(win);win.webContents.on('console-message',event=>{if(event.level==='error')console.error('Renderer:',event.message);});resizeViewport(false);
  win.on('blur',()=>{endDrag();dismissContextMenu();});win.on('resize',shape);win.on('move',()=>{shape();win.webContents.send('pet:layout',layout());});
  win.on('hide',()=>{companion?.interact();clearCompanionBubble();cancelCompanionAction();cancelExternalAction('角色目前未顯示');endDrag();dismissContextMenu();refreshPointerSampling();win.webContents.send('pet:visibility',false);});
  win.on('show',()=>{
    companion?.interact();
   if(isWindows)win.moveTop();
   lastShape='';shape();win.webContents.send('pet:visibility',true);
  });
  win.on('closed',refreshPointerSampling);win.webContents.on('did-finish-load',()=>broadcast());
  let lastRendererCrash=0;
  win.webContents.on('render-process-gone',()=>{
   if(quitting||win.isDestroyed())return;
   if(Date.now()-lastRendererCrash<10000){process.exitCode=1;app.quit();return;}
   lastRendererCrash=Date.now();endDrag();dismissContextMenu();requestedRects=[];characterSilhouette=undefined;shape();
   win.webContents.reload();
  });
  const icon=nativeImage.createFromPath(path.join(ROOT,'assets/preview.png')).resize({width:24,height:24});tray=new Tray(icon);tray.setToolTip('Gemini 桌寵');tray.setContextMenu(Menu.buildFromTemplate([{label:'顯示',click:()=>{state.settings.visible=true;dirty();showMain();broadcast();}},{label:'碎碎念…',click:()=>openPanel('companion')},{label:'設定…',click:()=>openSettings()},{type:'separator'},{label:'結束',click:()=>app.quit()}]));tray.on('click',()=>{state.settings.visible=true;showMain();dirty();broadcast();});
  // Electron can deliver queued invokes while exiting. Keep the quit guard reachable.
  ipcMain.handle('pet:invoke',async(event,op:string,p:any)=>{
    if(quitting)return;
    if(!event.senderFrame||event.senderFrame!==event.sender.mainFrame)throw Error('Invalid sender');
    const source=[win,panel,mini].find(w=>w&&!w.isDestroyed()&&event.sender===w.webContents);
    const allowed=source===win?overlayOperations:source===mini?miniOperations:panelView==='companion'?companionOperations:settingsOperations;
    if(!source||op!=='snapshot'&&!allowed.has(op))throw Error('Unsupported operation');
    if(op==='configure'&&source===win&&(!p||Object.keys(p).length!==1||!Number.isFinite(p.size)))throw Error('Unsupported setting');
    if(op==='foreground'){await foreground();return;}
    if(op==='snapshot')return snapshot(source===win,source===mini,source===panel&&panelView==='companion');
    if(source===panel&&panelView==='companion')return companion?.invoke(op,p);
    if(op==='companion-open'){openPanel('companion');return;}
    if(op==='companion-touch'){
     if(!companion?.enabled||visibility.active||!win.isVisible()||pointer.armed)return;
     const part=hitPart(p?.x,p?.y,scheduler.character.hitRegions);
     if(part){playCompanionAction(touchAction(part));companion.touch(part);}
     return;
    }
    if(op==='regions'){if(event.sender.id!==win.webContents.id||!Array.isArray(p)||p.length>300)return;requestedRects=p.filter((r:any)=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite));shape();return;}
    if(op==='character-bounds'){
      if(event.sender.id!==win.webContents.id||p?.id!==scheduler.character.id||characterSilhouette!==undefined)return;
      const bounds=p.bounds;
      if(bounds!==null&&(!bounds||![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||
        bounds.x<0||bounds.y<0||bounds.width<=0||bounds.height<=0||
        bounds.x+bounds.width>1+Number.EPSILON||bounds.y+bounds.height>1+Number.EPSILON))return;
      characterSilhouette=bounds;
      constrain();saveBounds();return;
    }
    if(op==='menu'){if(event.sender.id!==win.webContents.id||mini||!win.isVisible())return;endDrag();setContextMenu(!contextMenu);broadcast();return;}
    if(op==='menu-close'){if(event.sender.id===win.webContents.id)dismissContextMenu();return;}
    if(op==='hide'){companion?.interact();endDrag();setContextMenu(false);state.settings.visible=false;dirty();win.hide();broadcast();return;}
    if(op==='settings'){endDrag();setContextMenu(false);openSettings();broadcast();return;}
    if(op==='chat'||op==='new'){openMini(p?.cid);return;}
    if(op==='toggle-notifications'){if(!mini){noticeExpanded=!noticeExpanded;broadcast();}return;}
    if(op==='navigate'){if(typeof p?.id!=='string')throw Error('Invalid notification');await openNoticeConversation(p.id);return;}
    if(op==='navigate-activity'){
     if(event.sender.id!==win.webContents.id||visibility.active||contextMenu||!win.isVisible()||openingActivityCid||openingNoticeId)return;
     const card=activityCard();
     if(!card||p?.cid!==card.cid)return;
     openingActivityCid=card.cid;broadcast();
     try{await navigate(card.cid);}finally{openingActivityCid=undefined;broadcast();}
     return;
    }
    if(op==='answer-activity'){
     if(event.sender.id!==win.webContents.id||visibility.active||contextMenu||!win.isVisible())return;
     const question=activityCard()?.question;
     if(!question||p?.id!==question.id||p.cid!==question.cid||!question.options.some(option=>option.id===p.optionId)||answeringQuestions.has(question.cid)||openingActivityCid)return;
     answeringQuestions.add(question.cid);broadcast();
     try{
      const permission=question.permissionTarget!==undefined;
      const reply=await request(permission?'permission.answer':'question.answer',{cid:question.cid,id:question.id,optionId:p.optionId});
      if(reply.status!=='failed'||reply.code==='question-changed'||reply.code==='permission-changed'){
       attemptedQuestions.set(question.cid,question.id);
       if(questions.get(question.cid)?.id===question.id)questions.delete(question.cid);
      }
      if(permission&&p.optionId==='allow-always')return {status:reply.status,code:reply.code};
      if(reply.status==='unknown')throw Error('處理結果待確認，請開啟原對話查看');
      if(reply.status!=='confirmed')throw Error('請求已變更或無法處理，請開啟原對話查看');
     }finally{
      answeringQuestions.delete(question.cid);
      void nativeObserver?.refresh();broadcast();
     }
     return;
    }
    if(op==='dismiss'){
      const notice=state.notices.find(n=>n.id===p?.id);
      if(notice){acknowledge(state,notice.cid,[notice.id]);dirty();broadcast();}
      return;
    }
    if(op==='mini-ready'){
      if(event.sender.id!==mini?.webContents.id||miniReady)return;
      miniReady=true;showAuxiliary(mini,'mini');broadcast();return;
    }
    if(op==='mini-motion-origin'){
      if(event.sender.id!==mini?.webContents.id)return;
      if(p?.exit===true){
        miniClosing=true;
        mini.setIgnoreMouseEvents(true);
      }
      const base=win.getBounds(),bounds=mini.getBounds(),{toolbar}=layout().placement;
      return {...toolbar,x:base.x+toolbar.x-bounds.x,y:base.y+toolbar.y-bounds.y};
    }
    if(op==='mini-close'){if(event.sender.id!==mini?.webContents.id)return;mini.close();return;}
    if(op==='mini-layout'){
      if(event.sender.id!==mini?.webContents.id||!mini||miniClosing)return;
      const current=mini.getBounds(),next=miniBounds(p?.mode,p?.height);
      if(current.x!==next.x||current.y!==next.y||current.width!==next.width||current.height!==next.height)mini.setBounds(next);
      return;
    }
    if(op==='context-candidates'){if(event.sender.id!==mini?.webContents.id)throw Error('Invalid sender');const generation=bridgeGeneration;const r=await request('context.candidates',{...p,cid:miniTarget});if(r.status!=='confirmed'||mini!==source||generation!==bridgeGeneration)return [];return r.value;}
    if(op==='configure-prompt'){
      if(event.sender.id!==mini?.webContents.id||miniBusy)throw Error('Invalid sender');
      const generation=bridgeGeneration;
      const r=await request('context.configurePrompt',{id:p?.id,values:p?.values});
      if(r.status!=='confirmed'||mini!==source||generation!==bridgeGeneration)throw Error('無法加入 MCP 提示');
      return r.value;
    }
    if(op==='projects'){if(event.sender.id!==mini?.webContents.id)throw Error('Invalid sender');const c=miniTarget?state.conversations[miniTarget]:undefined;if(c&&['working','thinking','waiting','unknown'].includes(c.state))return [];const r=await request('projects.list');return r.status==='confirmed'?r.value:[];}
    if(op==='attach-transfer'){
      const owner=mini;
      if(!owner||event.sender.id!==owner.webContents.id||miniBusy||miniSelecting)return {code:'attachment-unavailable'};
      return attachTransfer(owner,p);
    }
    if(op==='release-media'){
      if(!mini||event.sender.id!==mini.webContents.id||!Array.isArray(p?.ids))return;
      releaseMiniMedia(mini,p.ids);return;
    }
    if(op==='attach'){
      if(event.sender.id!==mini?.webContents.id||!['file','folder'].includes(p?.kind))throw Error('Invalid attachment');
      const owner=mini;
      if(!owner||miniSelecting)throw Error('Attachment picker is busy');
      const folder=p.kind==='folder';
      const current=capabilities();
      if(folder?!current.nativePlus.folder:!current.fileExtensions.length)throw Error('Attachment type unavailable');
      const generation=bridgeGeneration;
      miniSelecting=true;
      let pick:Electron.OpenDialogReturnValue;
      try{pick=await dialog.showOpenDialog(owner,folder
        ?{title:'選取 Folder',properties:['openDirectory']}
        :{title:'選取附件',properties:['openFile'],filters:[{name:'支援的附件',extensions:current.fileExtensions}]});
      }finally{
        if(mini===owner)miniSelecting=false;
        if(mini===owner&&!owner.isDestroyed()&&owner.isVisible()&&!visibility.active)showAuxiliary(owner,'mini');
      }
      if(pick.canceled||mini!==owner||owner.isDestroyed())return null;
      if(generation!==bridgeGeneration)return {code:'attachment-reconnect'};
      return attachMiniFile(owner,p.kind,pick.filePaths[0]);
    }
    if(op==='check-receipt'||op==='open-receipt'||op==='dismiss-receipt'){
      const receipt=miniReceipt();
      if(!receipt||p?.id!==receipt.operationId)return;
      if(op==='check-receipt')await checkReceipt(receipt.operationId);
      else if(op==='open-receipt'&&receipt.cid)await navigate(receipt.cid);
      else if(op==='dismiss-receipt'&&receipt.status==='unknown'&&!miniSelecting&&!inFlight.has(receipt.target??'new')){
       miniSelecting=true;
       try{
        const answer=await dialog.showMessageBox(source,{type:'warning',message:'你已核對上一筆傳送結果？',
         detail:'如果 Antigravity 已收到上一筆訊息，再傳送相同內容會新增一筆訊息。',
         buttons:['繼續保留待確認','已核對，解除限制'],defaultId:0,cancelId:0});
        if(answer.response===1&&mini===source&&miniReceipt()?.operationId===receipt.operationId){
         receipts.dismiss(receipt.operationId);broadcast();
        }
       }finally{if(mini===source)miniSelecting=false;}
      }
      return;
    }
    if(op==='send'){
      if(event.sender.id!==mini?.webContents.id||miniBusy||miniUnknown()||!bridgeTransport)throw Error('傳送目標不可用');
      if(typeof p?.text!=='string'||(!p.text.trim()&&!p.contextIds?.length)||p.text.length>16000)throw Error('訊息格式不合法');
      const target=miniTarget,session=mini,key=target||'new';
      if(inFlight.has(key))throw Error('正在傳送');
      if(Array.isArray(p.contextIds)&&p.contextIds.length&&p.bridgeGeneration!==bridgeGeneration)
       return {status:'failed',code:'context-expired'};
      const receipt=receipts.begin(target);
      if(!target)miniCreateOperation=receipt.operationId;
      miniBusy=true;inFlight.add(key);broadcast();
      try{
       const reply=await request(target?'chat.send':'chat.create',{cid:target,text:p.text,contextIds:p.contextIds,projectId:p.projectId},receipt.operationId);
       const cid=reply.value?.cid;
       const confirmed=typeof cid==='string'&&UUID.test(cid)&&(!target||target===cid);
       const result=reply.status==='confirmed'&&!confirmed?{...reply,status:'unknown',code:'send-target-unconfirmed'}:reply;
       try{receipts.complete(receipt.operationId,result);}
       catch{setHealth('chat-receipts',false,'write-failed');return {...result,status:'unknown',code:'journal-result-unknown'};}
       if(mini===session){
        if(!target&&result.status==='confirmed')miniTarget=cid;
       }
       return result;
      }finally{
       inFlight.delete(key);
       if(mini===session)miniBusy=false;
       else if(session)releaseMiniMedia(session);
       broadcast();
      }
    }
    if(op==='action-painted'){
     const active=externalAction;
     const id=scheduler.resolve();
     if(!active||active.acknowledged||p!==active.id||scheduler.current?.instance!==active.instance||actionBlock())return;
     actionResult(active.id,{ok:true,actionId:id});
     active.acknowledged=true;
     clearTimeout(active.timer);
     return;
    }
    if(op==='action'){scheduler.playAction(String(p?.id));broadcast();return;}
    if(op==='fonts'){await syncFonts();return;}
    if(op==='import-character'){const pick=await dialog.showOpenDialog({title:'匯入角色 manifest',properties:['openFile'],filters:[{name:'角色 manifest',extensions:['json']}]});if(!pick.canceled){const pack=importCharacter(pick.filePaths[0]);characterCatalog.set(pack.manifest.id,pack);selectCharacter(pack);dirty();broadcast();}return;}
    if(op==='drag-start'){if(event.sender.id!==win.webContents.id||mini||contextMenu||!win.isVisible()||visibility.active)return;const b=win.getBounds();if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.y<0||p.x>b.width||p.y>b.height)throw Error('Invalid drag origin');companion?.interact();pointer.arm({x:b.x+p.x,y:b.y+p.y},b);refreshPointerSampling();if(externalAction||companionActionInstance!==undefined||bubble)broadcast();return;}
    if(op==='drag-end'){
      if(event.sender.id!==win.webContents.id)return {moved:false,click:false};
      // The renderer has already released capture and may be handling the next press.
      return endDrag({released:p?.released===true,notifyRenderer:false});
    }
    if(op==='export-diagnostics'){const target=await dialog.showSaveDialog({title:'匯出去識別診斷',defaultPath:'gemini-pet-diagnostics.json'});if(!target.canceled&&target.filePath)atomic(target.filePath,{version:VERSION,health,processed,fonts:{source:fontPresentation(state.settings,desktopTypeface).source},runtime:process.versions,logs:fs.existsSync(path.join(DATA,'diagnostics'))?fs.readdirSync(path.join(DATA,'diagnostics')).filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).flatMap(n=>fs.readFileSync(path.join(DATA,'diagnostics',n),'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x))):[]});return;}
    if(op==='configure'){
      if(!p||typeof p!=='object')throw Error('Invalid settings');
      for(const key of ['notifications','systemNotifications','reducedMotion','clickSquish','clickParticles','fontOverride','mini','idleActions'] as const)if(typeof p[key]==='boolean')state.settings[key]=p[key];
      if(Number.isFinite(p.size))state.settings.size=Math.max(100,Math.min(300,p.size));
      if(Number.isFinite(p.idleFrequency))state.settings.idleFrequency=Math.max(15,Math.min(180,p.idleFrequency));
      if(Number.isFinite(p.animationSpeed)){state.settings.animationSpeed=Math.max(.5,Math.min(1.5,p.animationSpeed));scheduler.setSpeed(state.settings.animationSpeed);}
      if(Number.isFinite(p.fontSize))state.settings.fontSize=Math.max(10,Math.min(28,p.fontSize));
      for(const key of ['font','mono'] as const)if(typeof p[key]==='string'&&p[key].length<250)state.settings[key]=p[key];
      if(Array.isArray(p.excluded)&&p.excluded.every((x:any)=>typeof x==='string'&&UUID.test(x)))state.settings.excluded=p.excluded;
      if(typeof p.character==='string'&&p.character!==state.settings.character){const pack=characterCatalog.get(p.character);if(!pack)throw Error('找不到角色');selectCharacter(pack);}
      if(['enter','ctrl-enter'].includes(p.sendKey))state.settings.sendKey=p.sendKey;
      if(Array.isArray(p.notificationTypes))state.settings.notificationTypes=p.notificationTypes.filter((x:any)=>['waiting','error','done'].includes(x));
      if(typeof p.fontOverride==='boolean')void syncFonts();
      constrain();dirty();broadcast();return {saved:true};
    }
    throw Error('Unsupported operation');
  });
  powerMonitor.on('lock-screen',()=>suppressWindows('lock'));
  powerMonitor.on('unlock-screen',()=>restoreWindows('lock'));
  // A process launched during an existing lock has no previous lock-screen event.
  if(isWindows&&powerMonitor.getSystemIdleState(60)==='locked')suppressWindows('lock');
  await win.loadFile(path.join(ROOT,'ui/index.html'));
  const inbox=path.join(DATA,'inbox');fs.mkdirSync(inbox,{recursive:true});
  try{
   inboxWatcher=fs.watch(inbox,()=>scheduleIngest(30));
   inboxWatcher.on('error',()=>{inboxWatcher?.close();inboxWatcher=undefined;setHealth('inbox-watch',false,'polling-fallback');});
  }catch{setHealth('inbox-watch',false,'polling-fallback');}
  inboxPoll=setInterval(pollInbox,1500).unref();pollInbox();
  const onDisplaysChanged=()=>resizeViewport();
  screen.on('display-added',onDisplaysChanged);screen.on('display-removed',onDisplaysChanged);screen.on('display-metrics-changed',onDisplaysChanged);
  powerMonitor.on('resume',()=>{companion?.interact();constrain();shape();broadcast();});
  // Managed Electron launchers can be short-lived; they are not the App host.
  // Antigravity owns managed termination; standalone developer runs follow parent.
  const supervisor=Number(process.env.GEMINI_PET_HOST_PID);
  const parent=Number.isSafeInteger(supervisor)&&supervisor>0?supervisor:!process.env.ANTIGRAVITY_LS_ADDRESS?process.ppid:undefined;
  if(!process.env.GEMINI_PET_TEST&&parent)parentTimer=setInterval(()=>{try{process.kill(parent,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')app.quit();}},1500).unref();
  nativeObserver=new NativeObserver({enabled:()=>bridgeTransport&&capabilities().activityRead,
   known:()=>{
    const now=Date.now();
    for(const [cid,at] of titleReads)if(now-at>=30000)titleReads.delete(cid);
    const active=Object.values(state.conversations).filter(c=>!state.settings.excluded.includes(c.cid)&&(['unknown','thinking','working','waiting'].includes(c.state)||c.source==='native-summary'&&now-c.at<30000)).sort((a,b)=>b.at-a.at).map(c=>c.cid);
    const unresolved=state.notices.slice().reverse().filter(n=>!state.settings.excluded.includes(n.cid)&&!titleReads.has(n.cid)&&(!n.target||!noticeTitle(state,n))).map(n=>n.cid);
    return [...active,...unresolved];
   },
   read:cids=>{
    for(const cid of cids)titleReads.set(cid,Date.now());
    const cap=capabilities();
    return request('activity.inspect',{cids,includeTitles:true,includeQuestions:cap.questionAnswer,includePermissions:cap.permissionAnswer},undefined,6500);
   },accept:(items,requested)=>{
    let changed=false;
    let detailsChanged=false;
    const foreground=foregroundView.current();
    const pending=new Map(questions);
    for(const cid of requested)pending.delete(cid);
    for(const e of items){
     const c=state.conversations[e.cid];
     if(c&&!state.settings.excluded.includes(e.cid)&&e.observedAt>=Math.max(c.lifecycleAt??0,c.visibleAt??0,c.nativeObservedAt??0)){
      if(e.question&&e.question.cid===e.cid&&attemptedQuestions.get(e.cid)!==e.question.id)pending.set(e.cid,e.question);
      if(!['working','thinking'].includes(e.state))detailsChanged=completedTools.delete(e.cid)||detailsChanged;
      if(e.question&&attemptedQuestions.has(e.cid)&&attemptedQuestions.get(e.cid)!==e.question.id)attemptedQuestions.delete(e.cid);
      if(e.state==='idle'||e.state==='error')attemptedQuestions.delete(e.cid);
     }
     const prior=state.notices.at(-1)?.id;
     if(!reconcileNativeActivity(state,e,foreground))continue;
     changed=true;
     const notice=state.notices.at(-1);
     if(notice&&notice.id!==prior)queueSystemNotice(notice);
    }
    const questionsChanged=questions.size!==pending.size||[...pending].some(([cid,question])=>questions.get(cid)?.id!==question.id);
    questions=pending;
    if(changed){dirty();scheduler.setActivity(preferred(state)?.state??'idle');}
    if(changed||detailsChanged||questionsChanged)broadcast();
   },health:ok=>{
    setHealth('native-activity',ok,ok?'summary-snapshot':'state-unconfirmed');
    if(ok)return;
    const hadDetails=questions.size>0||completedTools.size>0;questions.clear();completedTools.clear();
    if(markNativeUnconfirmed(state)){dirty();scheduler.setActivity(preferred(state)?.state??'idle');broadcast();}
    else if(hadDetails)broadcast();
   }});nativeObserver.start();
  startBridge(event=>{
   if(quitting)return;
   if(event.kind==='activity')consumeActivity(event.value);
   else if(event.kind==='foreground'){
    const view=foregroundView.accept(event.value);
    if(view){
     const seen=new Map<string,string[]>();
     for(const notice of state.notices)if(noticeDestination(notice)===view.cid&&notice.at<=view.at){
      const ids=seen.get(notice.cid)??[];
      ids.push(notice.id);seen.set(notice.cid,ids);
     }
     if(seen.size){for(const [cid,ids] of seen)acknowledge(state,cid,ids);dirty();broadcast();}
    }
    const confirmedAt=foregroundView.confirmedAt();
    if(confirmedAt!==undefined){
     for(const notice of state.notices)if(notice.at<=confirmedAt&&pendingSystemNotices.has(notice.id))showSystemNotice(notice.id);
    }
   }else if(event.kind==='health'){
    const v=event.value as any;
    for(const [source,h] of Object.entries(v.sources??{}) as any){
     setHealth('bridge.'+source,h.ok,h.code);
     if(source==='inbox'&&h.ok===false){questions.clear();completedTools.clear();if(markUnconfirmed(state)){dirty();scheduler.setActivity(preferred(state)?.state??'idle');}}
    }
    broadcast();
   }
  },connected=>{
   if(quitting)return;
   const wasConnected=bridgeTransport,wasNativeReady=nativeBridgeReady;
   bridgeTransport=connected;nativeBridgeReady=connected&&capabilities().evidence.connected===true;
   setHealth('bridge',connected,connected?'connected':'state-unconfirmed');
   setHealth('bridge-native',nativeBridgeReady,nativeBridgeReady?'ready':'unavailable');
   if(wasConnected!==connected||wasNativeReady!==nativeBridgeReady)nativeObserver?.reset();
   void syncFonts();
   if(!connected){
    if(wasConnected){bridgeGeneration++;if(mini)miniMedia.get(mini)?.clear();}
    foregroundView.reset();questions.clear();completedTools.clear();if(markUnconfirmed(state))dirty();
   }else if(!wasConnected){
    const receipt=miniReceipt();
    if(receipt)void checkReceipt(receipt.operationId)?.catch(()=>setHealth('chat-receipts',false,'write-failed'));
   }
   scheduler.setActivity(preferred(state)?.state??'idle');broadcast();
  },values=>{
   if(quitting)return;
   let changed=false;
   for(const e of values){
    if(!withinTestScope(e))continue;
    if(reconcileActivity(state,e,foregroundView.current())){
     updateActivityDetails(e);changed=true;
     const notice=state.notices.at(-1);
     if(notice?.id===e.id)queueSystemNotice(notice);
    }
   }
   if(changed){dirty();scheduler.setActivity(preferred(state)?.state??'idle');broadcast();}
  });
  fontTimer=setInterval(()=>{if(!quitting&&!state.settings.fontOverride&&capabilities().typefaceSync)void syncFonts();},15000).unref();
  atomic(path.join(DATA,'runtime.json'),{pid:process.pid,started:Date.now(),version:VERSION,managed:!!process.env.ANTIGRAVITY_LS_ADDRESS});diagnostic('start','electron','ready');broadcast();if(state.settings.visible)showMain();
  if(resourceProfile)void profileResources(win,phase=>{state.settings.reducedMotion=phase==='reduced';scheduler.setActivity(phase==='working'?'working':'idle');if(phase==='hidden')win.hide();else win.showInactive();if(phase==='settings')openSettings();broadcast();},()=>({...resourceCounters}),()=>app.quit()).catch(error=>{console.error(error.message);app.exit(2);});
  if(windowReview)void recordCharacterWindow(win,()=>layout().pet,id=>{scheduler.playAction(id);broadcast();})
   .then(()=>app.quit()).catch(error=>{console.error(error.message);app.exit(2);});
  if(process.argv.includes('--smoke'))setTimeout(async()=>{try{const report=await win.webContents.executeJavaScript(`({title:document.title,pet:!!document.querySelector('.pet'),cards:document.querySelectorAll('.card').length,buttons:[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')),size:{w:innerWidth,h:innerHeight},text:document.body.innerText,painted:document.querySelector('canvas')?[...document.querySelector('canvas').getContext('2d').getImageData(0,0,document.querySelector('canvas').width,document.querySelector('canvas').height).data].some((x,i)=>i%4===3&&x>0):false})`);fs.writeFileSync(path.join(DATA,'overlay-preview.png'),(await win.webContents.capturePage()).toPNG());atomic(path.join(DATA,'smoke-report.json'),{...report,health,layout:layout(),versions:process.versions});openSettings();setTimeout(async()=>{try{if(panel){fs.writeFileSync(path.join(DATA,'settings-preview.png'),(await panel.webContents.capturePage()).toPNG());}}catch(e){console.error('Settings capture unavailable');}finally{flush();atomic(path.join(DATA,'runtime.json'),{pid:null,stopped:Date.now(),version:VERSION});app.exit(0);}},2500);}catch(e){console.error(e);atomic(path.join(DATA,'runtime.json'),{pid:null,stopped:Date.now(),version:VERSION});app.exit(2);}},1800);
}
// Isolate Electron cache from the maintained user state directory.
app.setPath('userData',path.join(DATA,'electron'));if(!app.requestSingleInstanceLock()){app.quit();}else{
  app.on('second-instance',()=>{if(win){showMain();broadcast();}});app.whenReady().then(main).catch(err=>{diagnostic('error','startup',String(err.name||'startup-failed').toLowerCase());console.error(err);app.exit(1);});
}
if(process.env.GEMINI_PET_TEST)process.on('uncaughtException',err=>{diagnostic('error','test',String(err.name||'uncaught-error').toLowerCase());console.error(err);app.exit(2);});
app.on('window-all-closed',()=>{});
app.on('before-quit',()=>{
 if(quitting)return;
 quitting=true;
 cancelExternalAction('桌寵已關閉');
 for(const timer of [retentionTimer,pointerTimer,inboxPoll,fontTimer,parentTimer])clearInterval(timer);
 for(const timer of [actionTimer,captureTimer,inboxTimer,...pendingSystemNotices.values()])clearTimeout(timer);
 pendingSystemNotices.clear();clearTimeout(bubbleTimer);companion?.dispose();inboxWatcher?.close();nativeObserver?.close();stopBridge();
 if(app.isReady())protocol.unhandle('pet-asset');
 if(state)flush();
 if(tray)tray.destroy();
 const runtime=path.join(DATA,'runtime.json');
 if(read<any>(runtime,{}).pid===process.pid)atomic(runtime,{pid:null,stopped:Date.now(),version:VERSION});
});

import {activitySummary,alreadyApplied,markUnconfirmed,reconcileActivity,markNativeUnconfirmed,reconcileNativeActivity} from './core';
import {NativeObserver,observedIds,UnknownBackoff} from './native-observer';
import {NEAR_MS,hoverSample} from './pointer-sampling';
import {applyGlass,available,dcompAvailable,detectGlassEngine,type GlassEngine} from './windows-glass';
import {DcompGlassManager,type GlassRectInput} from './dcomp-glass';
import {DEFAULT_GLASS_PRESET,DEFAULT_GLASS_TRANSPARENCY,GLASS_PRESETS,clampGlassTransparency,glassBlurSigma,isGlassPresetId,resolveGlassPreset,type GlassPresetChoice} from './glass';
import {checkUpdate,computeBuildHash,countPendingReceipts,hasRollbackBackup,readUpdaterPrefs,sourceDirPolicyError,writeUpdaterPrefs} from './hot-updater';
import {disconnectBridgeForTest} from './bridge';
import {VisibilityGate} from './visibility';
import {acquireInstanceLock,crashReloadDelay} from './window-lifecycle';
import {profileResources} from './resource-profile';
import {recordCharacterWindow} from './character-window-review';
import {ChatReceipts} from './chat-receipts';
import {CompanionHost,companionWindowOps} from './companion/host';
import {hitPart,responseAction,touchAction} from './companion/presentation';
import {app,BrowserWindow,Menu,Tray,clipboard,nativeImage,nativeTheme,screen,ipcMain,Notification,powerMonitor,dialog,protocol,net} from 'electron';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {initial,apply,activities,preferred,PetState,Character,validateCharacter,ActionScheduler,UUID,defaults,acknowledge,acknowledgeViewed,activityAt,attentionNeeded,dismissActivity,dismissalEnds,errorExpiry,expireStaleActivity,pruneByConversation,ERROR_TTL,type ActivityDismissal,noticeDestination,noticeTitle,reconcileNoticeMetadata,conversationTitle,pruneConversations,toastExpired,type Activity,type NativeActivityObservation,type Notice,type PetEvent} from './core';
import {DATA,atomic,read,diagnostic,pruneDiagnostics,inboxBatch,UnreadableData} from './io';import {StateStore,UiStateWriter,loadState,pruneResults,pruneTemporary,type StateRecovery,type Urgency} from './state-store';import {FrameSender,windowConstants,windowFrame,type FrameRole} from './frames';import {navigate,windowsNoticeXml} from './navigation';import {fontPresentation} from './fonts';import {DESKTOP_TYPEFACES,request,startBridge,stopBridge,type DesktopTypeface,type FileTransferSource,type QuestionView} from './bridge';
import {foreground,ForegroundTracker} from './foreground';
import {activityDestination,addedNotice,composerTarget,replyMayUseComposer,requestedConversation} from './main-rules';
import {randomUUID} from 'node:crypto';
import {DragController,activityCardHeight,cardWindowBounds,menuWindowBounds,questionCardHeight,clampOrigin,miniCompactHeight,miniComposerMaxHeight,notificationSide,notificationWidth,overlayPlacement,petRect,physicalCard,scaleRect,toolbarRect,type NoticeSide,type Rect} from './geometry';import {capabilities} from './capabilities';
import {characterAssetPath,characters,importCharacter,type CharacterPack} from './characters';
const retentionTimer=setInterval(()=>{pruneDiagnostics();pruneData();},3600000);retentionTimer.unref();pruneDiagnostics();
const VERSION:string=require('../plugin.json').version;
const launchedAt=Date.now();
const ROOT=path.resolve(__dirname,'..');const glassPrefsPath=path.join(DATA,'glass-prefs.json');const uiStatePath=path.join(DATA,'ui-state.json');const commandResultsDir=path.join(DATA,'command-results');const actionResultsDir=path.join(DATA,'action-results');const hostControlDir=path.join(DATA,'host-control');const hostControlResultsDir=path.join(DATA,'host-control-results');
// Display and diagnostics only: empty until the first window is up.
let buildHash='';
const BOOT_ID=process.env.GEMINI_PET_BOOT_ID||`standalone-${process.pid}`;
const dcomp=new DcompGlassManager(path.join(ROOT,'platform/win/dcomp-underlay.exe'));
let useDcomp=false;
// Windows transparency or contrast settings can switch the glass off while the pet runs.
let glassPaused=false;
let currentGlassEngine:GlassEngine='css';
let floatingMaterial:'dcomp'|'css'='css';
let appIcon:Electron.NativeImage|undefined;
let trayIcon:Electron.NativeImage|undefined;
let avatarDataUri='';
const lastGlassRects=new Map<'win'|'card'|'mini',{rects:GlassRectInput[];sigma:number}>();
const dismissedActivityTurns=new Map<string,ActivityDismissal>();
const activityTargets=new Map<string,string>();
let glassPreset:GlassPresetChoice=DEFAULT_GLASS_PRESET;
let glassTransparency=DEFAULT_GLASS_TRANSPARENCY;
let uiStateTimer:NodeJS.Timeout|undefined;
function currentGlassSigma(){return glassBlurSigma(glassPreset,glassTransparency);}
function loadAppAssets(){
 // Restore the legacy transparent-background preview icon (adapted for light & dark taskbars/titlebars).
 for(const rel of ['assets/preview.png','assets/app-icon.ico','assets/app-avatar.png']){
  const abs=path.join(ROOT,rel);
  if(!fs.existsSync(abs))continue;
  try{
   const img=nativeImage.createFromPath(abs);
   if(!img.isEmpty()){
    appIcon=img;
    trayIcon=img.resize({width:24,height:24});
    break;
   }
  }catch{}
 }
 for(const rel of ['assets/app-avatar-64.png','assets/app-avatar.png']){
  const abs=path.join(ROOT,rel);
  if(!fs.existsSync(abs))continue;
  try{
   avatarDataUri='data:image/png;base64,'+fs.readFileSync(abs).toString('base64');
   break;
  }catch{}
 }
}
function applyWindowIcon(w:BrowserWindow){
 if(appIcon&&!appIcon.isEmpty()){
  try{w.setIcon(appIcon);}catch{}
 }
}
function syncDcompFor(prefix:'win'|'card'|'mini'){
 if(!useDcomp)return;
 if(quitting||glassPaused||visibility.active){dcomp.hidePrefix(prefix);return;}
 const target=prefix==='win'?win:prefix==='card'?cardWin:mini;
 if(!target||target.isDestroyed()||!target.isVisible()){dcomp.hidePrefix(prefix);return;}
 if(prefix==='card'&&miniActive()){dcomp.hidePrefix(prefix);return;}
 const entry=lastGlassRects.get(prefix);
 if(!entry||!entry.rects.length){dcomp.hidePrefix(prefix);return;}
 dcomp.syncWindow(prefix,target,entry.rects,entry.sigma);
}
function updateGlassAvailability(){
 const paused=!dcompAvailable(dcomp.supported);
 if(quitting||!useDcomp||paused===glassPaused)return;
 glassPaused=paused;
 for(const prefix of ['win','card','mini'] as const)syncDcompFor(prefix);
}
async function invokeHostControl(action:string,payload?:Record<string,unknown>):Promise<any>{
 const managed=Number.isSafeInteger(Number(process.env.GEMINI_PET_HOST_PID))&&Number(process.env.GEMINI_PET_HOST_PID)>0;
 const fallback=()=>{
  if(action==='host-status'){
   return {
    ok:true,hostPid:null,childPid:process.pid,running:true,restarting:false,
    bootId:BOOT_ID,version:VERSION,buildHash,glassEngine:currentGlassEngine,
    avatarDataUri,pluginDir:ROOT,dataDir:DATA,sourceDir:readUpdaterPrefs(DATA).sourceDir,
    hasRollback:hasRollbackBackup(DATA),pendingReceipts:countPendingReceipts(DATA),managed:false,
    uiState:buildUiState(),
   };
  }
  if(action==='check-update'){
   const src=typeof payload?.sourceDir==='string'&&payload.sourceDir.trim()?payload.sourceDir.trim():readUpdaterPrefs(DATA).sourceDir;
   return checkUpdate(ROOT,src);
  }
  if(action==='set-source-dir'){
   const trimmed=typeof payload?.sourceDir==='string'?payload.sourceDir.trim():'';
   if(trimmed){
    const denied=sourceDirPolicyError(trimmed);
    if(denied)return {ok:false,sourceDir:trimmed,error:denied};
    try{if(!fs.statSync(trimmed).isDirectory())return {ok:false,sourceDir:trimmed,error:'來源路徑不是有效目錄'};}
    catch{return {ok:false,sourceDir:trimmed,error:'來源目錄不存在'};}
   }
   const saved=writeUpdaterPrefs(DATA,{sourceDir:trimmed});
   return {ok:true,sourceDir:saved.sourceDir};
  }
  return {ok:false,error:'目前非受管模式，請透過 Antigravity 啟動桌寵以使用背景熱重啟'};
 };
 if(!managed)return fallback();
 const id=randomUUID();
 const reqPath=path.join(hostControlDir,`${id}.json`);
 const resPath=path.join(hostControlResultsDir,`${id}.json`);
 try{atomic(reqPath,{id,action,payload:payload??{},at:Date.now()});}
 catch(err){return {ok:false,error:`寫入主管指令失敗：${(err as Error).message}`};}
 // An update may wait 45 s for the new pet and then still has to roll back.
 const timeoutMs=action==='hot-update'?90000:['hot-restart','rollback'].includes(action)?60000:3500;
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
  if(fs.existsSync(resPath)){
   const outcome=read<any>(resPath,null);
   if(outcome&&typeof outcome==='object'){
    try{fs.unlinkSync(resPath);}catch{}
    return outcome;
   }
  }
  await new Promise(resolve=>setTimeout(resolve,40).unref());
 }
 try{fs.unlinkSync(reqPath);}catch{/* The host has taken it; its own age check covers a late start. */}
 if(['host-status','check-update','set-source-dir'].includes(action))return fallback();
 return {ok:false,error:'背景熱操作逾時，請稍後再試'};
}
let sourceDirPrompt:AbortController|undefined;
/** The host asks before a page in the IDE may change what gets installed. Anything but a clear yes counts as no. */
async function confirmSourceDir(e:any){
 if(!UUID.test(e.id??'')||e.pid!==process.pid||e.hostPid!==Number(process.env.GEMINI_PET_HOST_PID)||typeof e.sourceDir!=='string')return;
 const left=Number(e.expires)-Date.now();
 if(sourceDirPrompt||!(left>0&&left<=60000)){writeCommandResult(e.id,{ok:false});return;}
 const prompt=sourceDirPrompt=new AbortController(),timer=setTimeout(()=>prompt.abort(),left).unref();
 const options:Electron.MessageBoxOptions={type:'warning',title:'Gemini 桌寵',
  message:e.sourceDir?'要變更熱更新的來源目錄嗎？':'要清除熱更新的來源目錄嗎？',
  detail:(e.sourceDir?e.sourceDir+'\n\n之後的熱更新會安裝並執行這個目錄裡的程式。':'之後會改用預設目錄。')+'如果不是你剛才在設定頁操作的，請選「取消」。',
  buttons:['取消','確認變更'],defaultId:0,cancelId:0,noLink:true,signal:prompt.signal};
 try{
  const answer=await(win&&!win.isDestroyed()&&win.isVisible()?dialog.showMessageBox(win,options):dialog.showMessageBox(options));
  writeCommandResult(e.id,{ok:true,result:{accepted:answer.response===1&&!prompt.signal.aborted}});
 }catch{writeCommandResult(e.id,{ok:false});}
 finally{clearTimeout(timer);sourceDirPrompt=undefined;}
}
function saveGlassPrefs(){
 try{atomic(glassPrefsPath,{glassTransparency,glassPreset});if(health['glass-prefs']?.ok===false)setHealth('glass-prefs',true,'saved');}
 catch{setHealth('glass-prefs',false,'write-failed');}
}
function pruneData(){
 pruneResults(commandResultsDir);pruneResults(actionResultsDir);
 pruneTemporary([DATA,path.join(DATA,'inbox'),commandResultsDir,actionResultsDir,hostControlDir,hostControlResultsDir]);
}
function writeCommandResult(id:string,outcome:{ok:boolean;result?:unknown;error?:string}){
 if(!/^[a-zA-Z0-9._-]{1,100}$/.test(id))return;
 try{atomic(path.join(commandResultsDir,id+'.json'),{id,...outcome,at:Date.now()});}catch{}
 pruneResults(commandResultsDir);
}
function buildUiState(){
 return {
  version:VERSION,
  buildHash,
  bootId:BOOT_ID,
  glassEngine:currentGlassEngine,
  avatarDataUri,
  pid:process.pid,
  settings:{...state.settings},
  glassTransparency,
  glassPreset,
  compactBar:state.settings.mini,
  visible:state.settings.visible,
  characters:[...characterCatalog.values()].map(p=>({id:p.manifest.id,name:p.manifest.name})),
  characterActions:Object.keys(scheduler.character.actions),
  health:{...health},
  capabilities:capabilities(),
  companionEnabled:companion?.enabled===true,
  updatedAt:Date.now(),
 };
}
const uiStateWriter=new UiStateWriter(uiStatePath);
function writeUiStateNow(){
 if(quitting||!state||!scheduler||!characterCatalog)return;
 try{uiStateWriter.write(buildUiState());}catch{}
}
function scheduleUiStateWrite(immediate=false){
 if(quitting||!state||!scheduler||!characterCatalog)return;
 if(immediate){clearTimeout(uiStateTimer);uiStateTimer=undefined;writeUiStateNow();return;}
 if(!uiStateTimer)uiStateTimer=setTimeout(()=>{uiStateTimer=undefined;writeUiStateNow();},120).unref();
}
pruneData();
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
const auxVisibility=new VisibilityGate<BrowserWindow>();
let nativeObserver:NativeObserver|undefined;const unknownReads=new UnknownBackoff();
let openingNoticeId:string|undefined;
let companion:CompanionHost|undefined;
let bubble:string|undefined;
let bubbleTimer:NodeJS.Timeout|undefined;
let companionActionInstance:number|undefined;
let externalAction:{id:string;instance:number;acknowledged:boolean;timer:NodeJS.Timeout}|undefined;
function clearCompanionBubble(){
 clearTimeout(bubbleTimer);bubbleTimer=undefined;bubble=undefined;
}
function actionBlock(summary?:ReturnType<typeof activitySummary>){
 if(visibility.active||!win?.isVisible()||state.settings.mini)return '角色目前未顯示';
 if(pointer.armed)return '正在拖曳角色';
 if(state.settings.reducedMotion)return '已開啟減少動畫';
 if(summary?.needsAttention??activities(state).some(row=>attentionNeeded(row)))return '優先顯示待處理狀態';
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
 // Called from timers and before-quit; the waiting MCP caller times out without a retry.
 try{atomic(path.join(actionResultsDir,id+'.json'),result);if(health['action-results']?.ok===false)setHealth('action-results',true,'saved');}
 catch{setHealth('action-results',false,'write-failed');}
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
function companionIdle(summary?:ReturnType<typeof activitySummary>){
 return {visible:!!win?.isVisible()&&!visibility.active,
  blocked:pointer.armed||miniActive()||menuOpen||(summary?summary.activeCount>0||summary.needsAttention:
   activities(state).some(row=>['working','thinking'].includes(row.state)||attentionNeeded(row)))};
}
let openingActivityCid:string|undefined;
let questions=new Map<string,QuestionView>();
const answeringQuestions=new Set<string>();
const attemptedQuestions=new Map<string,string>();
const completedTools=new Map<string,string>();
const titleReads=new Map<string,number>();
let state:PetState;let win:BrowserWindow;let cardWin:BrowserWindow|undefined;let tray:Tray;let settingsWin:BrowserWindow|undefined;let companionWin:BrowserWindow|undefined;let scheduler:ActionScheduler;let receipts:ChatReceipts;
let cardMaterial:'dcomp'|'acrylic'|'css'='css';
let cardLayoutState={visible:false,width:0,height:0,radius:32,menu:false};
let cardFocusRequested=false;
let selectedActivityCid:string|undefined;
let desktopTypeface:DesktopTypeface|undefined;let fontSyncRevision=0;
let captureTimer:NodeJS.Timeout|undefined;let actionTimer:NodeJS.Timeout|undefined;
let inboxWatcher:fs.FSWatcher|undefined;let inboxTimer:NodeJS.Timeout|undefined;let inboxPoll:NodeJS.Timeout|undefined;let fontTimer:NodeJS.Timeout|undefined;let staleTimer:NodeJS.Timeout|undefined;let errorTimer:NodeJS.Timeout|undefined;let parentTimer:NodeJS.Timeout|undefined;
let requestedRects:Electron.Rectangle[]=[];let lastHover=false;let inFlight=new Set<string>();let quitting=false;let processed=0;
let lastShape='';const pointer=new DragController();let menuOpen=false;let menuOpenedAt=0;let mini:BrowserWindow|undefined;let miniLastMode:string|undefined;let miniLastHeight:number|undefined;let miniFallbackDraft:string|undefined;let miniReady=false;let miniClosing=false;let miniTarget:string|undefined;let miniSelecting=false;let miniBusy=false;let miniHidden=false;let miniRequest:{cid?:string;fresh:boolean}|undefined;let miniOpened:((ready:boolean)=>void)|undefined;const foregroundView=new ForegroundTracker();let noticeExpanded=false;
const miniMedia=new WeakMap<BrowserWindow,Set<string>>();
/** Collapsed composers that hold a draft for another conversation. The draft lives only in its own renderer. */
interface ParkedMini {window:BrowserWindow;target?:string;createOperation?:string;fallbackDraft?:string;mode?:string;height?:number;}
const parkedMinis:ParkedMini[]=[];
const receiptChecks=new Map<string,Promise<void>>();
let bridgeGeneration=0;let bridgeTransport=false;let nativeBridgeReady=false;
const overlayOperations=new Set(['foreground','regions','glass-rects','character-bounds','menu','menu-close','hide','settings','chat','new','toggle-notifications','navigate','navigate-activity','answer-activity','dismiss','dismiss-activity','dismiss-all','select-activity','copy-text','action','action-painted','drag-start','drag-end','configure','companion-open','companion-touch']);
const cardOperations=new Set(['snapshot','card-layout','card-focus','glass-rects','inline-reply','dismiss','dismiss-activity','dismiss-all','select-activity','copy-text','toggle-notifications','menu','menu-close','hide','settings','chat','new','navigate','navigate-activity','answer-activity','companion-open','configure']);
const miniOperations=new Set(['mini-ready','mini-motion-origin','mini-close','mini-layout','glass-rects','context-candidates','configure-prompt','projects','attach-transfer','release-media','attach','send','check-receipt','open-receipt','dismiss-receipt']);
const settingsOperations=new Set(['new','chat','configure','fonts','import-character','export-diagnostics','companion-open','host-status','check-update','set-source-dir','hot-restart','hot-update','rollback']);
const companionOperations=new Set<string>(companionWindowOps);
function miniVisible(){return !!mini&&!mini.isDestroyed()&&mini.isVisible();}
function miniActive(){return !!mini&&!mini.isDestroyed()&&(mini.isVisible()||!miniReady);}
let pointerTimer:NodeJS.Timeout|undefined;
let pointerMode:'off'|'hover'|'drag'='off';
let viewportSize={width:440,height:650};
let characterSilhouette:Rect|null|undefined,silhouetteComplete=false;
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
 const {inside,delay}=hoverSample(requestedRects,cursor.x-bounds.x,cursor.y-bounds.y);
 setProximity(inside);
 return delay;
}
let hoverDelay=NEAR_MS;
function sampleHover(){
 clearTimeout(pointerTimer);pointerTimer=undefined;
 if(quitting||pointerMode!=='hover'||win.isDestroyed())return;
 try{hoverDelay=sampleProximity();}
 finally{pointerTimer=setTimeout(sampleHover,hoverDelay).unref();}
}
function refreshPointerSampling(){
 const next=quitting||win.isDestroyed()||!win.isVisible()||miniActive()?'off':pointer.armed?'drag':requestedRects.length?'hover':'off';
 if(next===pointerMode){
  // The regions or the window may have moved towards a pointer that was far away.
  if(next==='hover'&&hoverDelay>NEAR_MS)sampleHover();
  return;
 }
 clearInterval(pointerTimer);pointerTimer=undefined;pointerMode=next;
 if(next==='off'){setProximity(false);return;}
 if(next==='hover')sampleHover();
 // Windows timers wake on a coarse grid, so 16ms often lasts two steps. Moving the windows from here takes longer than 8ms.
 else pointerTimer=setInterval(sampleDrag,useDcomp&&!glassPaused?8:16).unref();
}
function overlayCenter(bounds:Electron.Rectangle,pet:Electron.Rectangle){
 const anchor=state.settings.mini?toolbarRect(pet,true):characterSilhouette?scaleRect(pet,characterSilhouette):pet;
 return {x:Math.round(bounds.x+anchor.x+anchor.width/2),y:Math.round(bounds.y+anchor.y+anchor.height/2)};
}
interface ActivityItem {
 cid:string;status:Activity;title:string;caption:string;count:number;tool?:string;question?:QuestionView;answering:boolean;opening:boolean;
}
function activityList(summary=activitySummary(state),cap=capabilities()):ActivityItem[]{
 if(miniActive())return [];
 const now=Date.now();
 const WAITING_TTL=24*3600*1000;
 const REVIEW_TTL=7*24*3600*1000;
 const all=activities(state);
 if(!all.length)return [];
 const isAvailable=(question:QuestionView)=>question.permissionTarget!==undefined?cap.permissionAnswer:cap.questionAnswer;
 const preferredCid=summary.primary?.cid;
 const validQuestion=(cid:string,status:Activity)=>{
  const offered=questions.get(cid);
  return offered&&isAvailable(offered)&&status!=='unknown'&&attemptedQuestions.get(cid)!==offered.id?offered:undefined;
 };
 const unreadNoticeCids=new Set(state.notices.map(n=>n.cid));
 // Match Codex activity filtering: keep only waiting (permission/question), active running,
 // recent errors, and unread completions; drop all historical idle and stale unknown conversations.
 const candidates:Array<{conversation:typeof all[number];priority:number;question?:QuestionView}>=[];
 for(const c of all){
  if(c.state==='idle')continue;
  const q=validQuestion(c.cid,c.state);
  if(!q&&dismissedActivityTurns.has(c.cid))continue;
  if(q?.permissionTarget!==undefined){
   candidates.push({conversation:c,priority:0,question:q});
  }else if(q){
   candidates.push({conversation:c,priority:1,question:q});
  }else if(c.state==='waiting'&&now-activityAt(c)<=WAITING_TTL){
   candidates.push({conversation:c,priority:1});
  }else if(c.state==='error'&&now-c.at<=ERROR_TTL&&((c.attentionAt??c.at)>(c.handledAt??0)||c.unread||unreadNoticeCids.has(c.cid))){
   candidates.push({conversation:c,priority:2});
  }else if(c.state==='working'||c.state==='thinking'){
   candidates.push({conversation:c,priority:3});
  }else if(c.state==='done'&&(c.unread||unreadNoticeCids.has(c.cid))&&now-c.at<=REVIEW_TTL){
   candidates.push({conversation:c,priority:4});
  }
 }
 candidates.sort((a,b)=>{
  if(a.priority!==b.priority)return a.priority-b.priority;
  if(a.conversation.cid===preferredCid&&b.conversation.cid!==preferredCid)return -1;
  if(b.conversation.cid===preferredCid&&a.conversation.cid!==preferredCid)return 1;
  return b.conversation.at-a.conversation.at;
 });
 const count=candidates.length;
 return candidates.map(({conversation,question})=>{
  const {cid,state:status}=conversation;
  return {cid,status,title:conversationTitle(cid,conversation.title)??'未命名對話',caption:conversation.caption,count,
   tool:status==='thinking'||status==='working'?completedTools.get(cid):undefined,
   question,answering:answeringQuestions.has(cid),opening:openingActivityCid===cid};
 });
}
function resolveActivityIndex(list:ActivityItem[]){
 if(!list.length){selectedActivityCid=undefined;return 0;}
 if(selectedActivityCid){
  const idx=list.findIndex(item=>item.cid===selectedActivityCid);
  if(idx>=0)return idx;
  selectedActivityCid=undefined;
 }
 return 0;
}
function activityCard(summary=activitySummary(state),cap=capabilities()){
 const list=activityList(summary,cap);
 return list[resolveActivityIndex(list)];
}
// While the glass helper drags the windows, getBounds() trails the position already asked for.
let dragOrigin:{x:number;y:number}|undefined;
function viewportBounds(){return {...win.getBounds(),...dragOrigin};}
function petScreenAnchor(){
 const bounds=viewportBounds(),l=layout(),pet=l.pet,display=screen.getDisplayNearestPoint(overlayCenter(bounds,pet));
 const visible=characterSilhouette?scaleRect(pet,characterSilhouette):pet;
 let localAnchor=state.settings.mini?toolbarRect(pet,true):visible;
 // If the toolbar flipped above the pet at the physical display bottom, lift the card anchor above it.
 if(!state.settings.mini&&l.placement.toolbarSide==='above'){
  const topY=Math.min(visible.y,l.placement.toolbar.y);
  localAnchor={x:visible.x,y:topY,width:visible.width,height:visible.y+visible.height-topY};
 }
 return {
  anchor:{x:bounds.x+localAnchor.x,y:bounds.y+localAnchor.y,width:localAnchor.width,height:localAnchor.height},
  workArea:display.workArea,
 };
}
/** Where the menu was asked for. */
let menuPoint:{x:number;y:number}|undefined;
function cardShouldShow(){
 // The menu opens elsewhere than the cards, so the window waits until its content matches the place.
 return cardLayoutState.menu===menuOpen&&!quitting&&!visibility.active&&state.settings.visible&&win?.isVisible()===true&&!miniActive()&&
  cardLayoutState.visible&&cardLayoutState.width>0&&cardLayoutState.height>0;
}
function nextCardBounds(){
 if(menuOpen&&menuPoint)return menuWindowBounds(menuPoint,screen.getDisplayNearestPoint(menuPoint).workArea,cardLayoutState);
 const {anchor,workArea}=petScreenAnchor();
 return cardWindowBounds(anchor,workArea,{width:cardLayoutState.width,height:cardLayoutState.height},state.settings.mini);
}
// At fractional DPI a window reports up to a pixel more than it was given, so its size only counts as changed
// when another one is wanted or it no longer reports what it did after the last resize.
let cardSize:{asked:Electron.Rectangle;got:Electron.Rectangle}|undefined;
function cardSizeMatches(next:Electron.Rectangle,current:Electron.Rectangle){
 const same=(a:Electron.Rectangle,b:Electron.Rectangle)=>a.width===b.width&&a.height===b.height;
 if(same(next,current))return true;
 return !!cardSize&&same(next,cardSize.asked)&&Math.abs(current.width-cardSize.got.width)<=1&&Math.abs(current.height-cardSize.got.height)<=1;
}
function syncCardWindow(fastMove=false){
 if(!cardWin||cardWin.isDestroyed())return;
 if(!cardShouldShow()){
  dcomp.hidePrefix('card');
  if(cardWin.isVisible()){
   if(cardFocusRequested||menuOpen)cardWin.setFocusable(false);
   cardWin.hide();
  }
  return;
 }
 const isWindows=process.platform==='win32';
 const next=nextCardBounds();
 const current=cardWin.getBounds();
 const wasVisible=cardWin.isVisible();
 const sized=cardSizeMatches(next,current);
 if(fastMove&&wasVisible&&sized){
  if(current.x!==next.x||current.y!==next.y)cardWin.setPosition(next.x,next.y,false);
  if(useDcomp&&!dcomp.moveWindow('card',cardWin))syncDcompFor('card');
  return;
 }
 if(current.x!==next.x||current.y!==next.y||!sized){cardWin.setBounds(next);cardSize={asked:next,got:cardWin.getBounds()};}
 const wantsFocus=menuOpen||cardFocusRequested;
 if(wantsFocus){
  cardWin.setFocusable(true);
  if(isWindows)cardWin.setSkipTaskbar(true);
  if(!wasVisible)cardWin.show();
  if(isWindows)cardWin.setAlwaysOnTop(true,'pop-up-menu');
  cardWin.moveTop();
  if(!wasVisible||!cardWin.isFocused())cardWin.focus();
 }else{
  cardWin.setFocusable(false);
  if(!wasVisible)cardWin.showInactive();
  if(isWindows)cardWin.setAlwaysOnTop(true,'pop-up-menu');
 }
 syncDcompFor('card');
}
// Position changes only need the height already sent to the overlay. Actions always
// rebuild the current card and recheck capability and question identity.
let displayedActivityHeight=0;
function layout(activityHeight=displayedActivityHeight){
 const b=viewportBounds(),pet=viewportPet(),d=screen.getDisplayNearestPoint(overlayCenter(b,pet)),a=d.workArea,full=d.bounds;
 const area={x:a.x-b.x,y:a.y-b.y,width:a.width,height:a.height};
 const displayArea={x:full.x-b.x,y:full.y-b.y,width:full.width,height:full.height};
 const cardHeight=physicalCard(d.scaleFactor).height;
 const reserve=noticeExpanded&&state.settings.notifications&&state.notices.length?cardHeight:0;
 const placement=overlayPlacement(pet,area,viewportSize.height,state.settings.mini,activityHeight,reserve,undefined,{displayArea,silhouette:characterSilhouette});
 const noticeSide=notificationSide(placement,cardHeight,state.notices.length,expandedNoticeSide);
 expandedNoticeSide=noticeExpanded?noticeSide:'below';
 return {pet,area,displayArea,scaleFactor:d.scaleFactor,noticeSide,placement};
}
function sendLayout(){win.webContents.send('pet:layout',layout());frames.invalidate(win.webContents);}
let draggingViewport=false;
/** Moves the pet, its card and their glass in one step. False when they have to be moved one by one. */
function dragTogether(position:{x:number;y:number}){
 // Moved from here instead, positions come from the windows again.
 const separately=()=>{dragOrigin=undefined;dcomp.settle();return false;};
 if(!useDcomp||glassPaused)return separately();
 const moves=[{prefix:'win',win,...position}];
 if(cardWin&&!cardWin.isDestroyed()){
  const shown=cardWin.isVisible();
  if(shown!==cardShouldShow())return separately();
  if(shown){
   dragOrigin=position;
   const next=nextCardBounds(),current=cardWin.getBounds();
   if(!cardSizeMatches(next,current))return separately();
   moves.push({prefix:'card',win:cardWin,x:next.x,y:next.y});
  }
 }
 if(!dcomp.moveTogether(moves))return separately();
 dragOrigin=position;
 return true;
}
/** Puts the pet where the drag left it, also if the helper has not got there yet. */
function settleDrag(){
 const last=dragOrigin;
 dragOrigin=undefined;dcomp.settle();
 if(!last||win.isDestroyed())return;
 const {x,y}=win.getBounds();
 if(x!==last.x||y!==last.y){draggingViewport=true;try{positionViewport(last);}finally{draggingViewport=false;}}
}
function sampleDrag(){
 if(!pointer.armed||!win||win.isDestroyed())return;
 if(measureResources)resourceCounters.dragSamples++;
 const cursor=screen.getCursorScreenPoint(),bounds=viewportBounds(),wasActive=pointer.active;
 const position=pointer.move(cursor,viewportPet(),screen.getDisplayNearestPoint(cursor).workArea,state.settings.mini,characterSilhouette);
 if(!position)return;
 const moved=position.x!==bounds.x||position.y!==bounds.y;
 const together=(moved||!wasActive)&&dragTogether(position);
 // The move event would repeat the card and glass sync done below.
 if(moved&&!together){draggingViewport=true;try{positionViewport(position);}finally{draggingViewport=false;}}
 if(!wasActive){
  if(process.platform==='win32')win.moveTop();
  if(!together){
   syncCardWindow(true);
   if(useDcomp&&!dcomp.moveWindow('win',win))syncDcompFor('win');
  }
  shape();win.webContents.send('pet:dragging',true);
  if(bubble)broadcast();
 }else if(moved&&!together){
  syncCardWindow(true);
  if(useDcomp&&!dcomp.moveWindow('win',win))syncDcompFor('win');
 }
}
function endDrag({released=false, notifyRenderer=true}={}){
 if(!pointer.armed)return pointer.finish();
 // Capture loss, a menu and window hiding keep the last accepted position.
 if(released)sampleDrag();
 const result=pointer.finish(released);
 settleDrag();
 refreshPointerSampling();
 if(result.moved){constrain();saveBounds();}
 syncCardWindow();
 syncDcompFor('win');
 if(win&&!win.isDestroyed()){
  if(result.moved){shape();sendLayout();}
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
let store:StateStore|undefined;
function openStore(){
 store=new StateStore({dir:DATA,snapshot:()=>{
   pruneConversations(state);pruneByConversation(state,dismissedActivityTurns,completedTools,activityTargets);
   return state;
  },
  committed:()=>{if(measureResources)resourceCounters.stateCommits++;},
  health:ok=>{
   setHealth('state',ok,ok?'saved':'write-failed');
   if(!ok)try{diagnostic('error','state','write-failed');}catch{}
   broadcast();
  }});
}
// Urgent: something a person did, or a notice that appeared or was cleared. Activity: anything the Bridge can replay.
function dirty(urgency:Urgency){if(!quitting)store?.mark(urgency);}
const windowReview=!!process.env.GEMINI_PET_TEST&&process.argv.includes('--record-character-window');
function previousSendPending(){return !!mini&&!miniBusy&&inFlight.has(miniTarget??'new');}
let miniCreateOperation:string|undefined;
function miniReceipt(){return mini&&receipts.latest(miniTarget);}
function miniUnknown(receipt=miniReceipt()){return !!receipt&&!receipt.dismissed&&['pending','unknown'].includes(receipt.status);}
function checkReceipt(operationId:string){
 const current=receiptChecks.get(operationId);
 if(current)return current;
 const receipt=receipts.pending().find(r=>r.operationId===operationId);
 if(!receipt||!bridgeTransport||quitting||inFlight.has(receipt.target??'new'))return;
 const read=async()=>{
  const response=await request('chat.receipt',{operationId},undefined,6000);
  if(quitting)return;
  const recovered=receipts.reconcile(operationId,response);
  if(recovered?.status==='confirmed'){
   if(mini&&miniCreateOperation===operationId)miniTarget=recovered.cid;
   for(const parked of parkedMinis)if(parked.createOperation===operationId)parked.target=recovered.cid;
  }
  broadcast();
 };
 const checking=read().finally(()=>receiptChecks.delete(operationId));
 receiptChecks.set(operationId,checking);
 return checking;
}
function snapshotFrame(summary=activitySummary(state)){
 const cap=capabilities(),list=activityList(summary,cap),activityIndex=resolveActivityIndex(list),activity=list[activityIndex];
 const question=activity?.question;
 const height=question?questionCardHeight(question.options.length,question.permissionTarget!==undefined):activity?activityCardHeight:0;
 const action=scheduler.resolve();
 const actionRequest=externalAction&&!externalAction.acknowledged&&externalAction.instance===scheduler.current?.instance?externalAction.id:undefined;
 const receipt=miniReceipt();
 const common={
  companionEnabled:companion?.enabled===true,activeCount:summary.activeCount,openingActivityCid,
  action,actionInstance:scheduler.current?.instance??0,actionBlocked:scheduler.refusal()!==undefined,profile:measureResources,windowReview,
  fonts:fontPresentation(state.settings,desktopTypeface),health,capabilities:cap,layout:win?layout(height):undefined,
  contextMenu:menuOpen,menuOpen,compactBar:state.settings.mini,glassTransparency,glassPreset,
  miniOpen:miniVisible(),miniTarget,miniBusy,miniUnknown:miniUnknown(receipt),
  miniPreviousSend:previousSendPending(),bridgeGeneration,
  noticeExpanded,notificationsOpen:noticeExpanded,openingNoticeId,
  primary:summary.primary?.cid,managed:!!process.env.ANTIGRAVITY_LS_ADDRESS,
 };
 return {common,activity,activities:list,activityIndex,actionRequest,receipt,height};
}
function frameConstants(role:FrameRole){
 return windowConstants(role,{version:VERSION,buildHash,bootId:BOOT_ID,glassEngine:currentGlassEngine,avatarDataUri,
  character:scheduler.character,characters:[...characterCatalog.values()].map(p=>({id:p.manifest.id,name:p.manifest.name}))});
}
const frames=new FrameSender<Electron.WebContents>((target,channel,...args)=>target.send(channel,...args));
function snapshot(role:FrameRole,frame?:ReturnType<typeof snapshotFrame>){
 const includeActivity=role==='overlay'||role==='card';
 // Only broadcasts share a frame. Explicit snapshot requests always get the
 // complete list, as does the first broadcast opening the notification panel.
 // The overlay only shows the count.
 const badgeOnly=includeActivity&&frame!==undefined&&(role==='overlay'||!frame.common.noticeExpanded);
 frame??=snapshotFrame();
 if(includeActivity)displayedActivityHeight=frame.height;
 return windowFrame(state,frame,{activity:includeActivity,mini:role==='mini',badgeOnly,miniTarget,miniDraft:miniFallbackDraft,bubble,
  companion:role==='companion'?companion?.view():undefined});
}
let queuedBroadcast:NodeJS.Immediate|undefined;
/** A reconnect replays its missed events in one loop: apply each, show the result once. */
function queueActivityBroadcast(){queuedBroadcast??=setImmediate(()=>broadcast({updateActivity:true}));}
function broadcast({updateActivity=false}={}){
 if(queuedBroadcast){clearImmediate(queuedBroadcast);queuedBroadcast=undefined;updateActivity=true;}
 if(quitting||!win||win.isDestroyed())return;
 if(!state.settings.notifications||!state.notices.length)noticeExpanded=false;
 const summary=activitySummary(state);
 if(updateActivity)scheduler.setActivity(summary.primary?.state??'idle');
 if(externalAction){
  scheduler.resolve();
  const blocked=actionBlock(summary);
  if(blocked||scheduler.current?.instance!==externalAction.instance)cancelExternalAction(blocked??'動作已結束');
 }
 if(companionActionInstance!==undefined){
  scheduler.resolve();
  if(!companion?.enabled||actionBlock(summary)||scheduler.current?.instance!==companionActionInstance)cancelCompanionAction();
 }
 if(bubble){
  const idle=companionIdle(summary);
  if(!companion?.enabled||!idle.visible||idle.blocked)clearCompanionBubble();
 }
 const frame=snapshotFrame(summary);
 for(const [role,w] of [['overlay',win],['card',cardWin],['settings',settingsWin],['companion',companionWin],['mini',mini]] as const)
  if(w&&!w.isDestroyed()&&!w.webContents.isDestroyed())frames.deliver(w.webContents,frameConstants(role),snapshot(role,frame),role==='settings');
 scheduleUiStateWrite();
 clearTimeout(actionTimer);actionTimer=undefined;
 const deadline=scheduler.current?.until;
 if(deadline!==undefined)actionTimer=setTimeout(broadcast,Math.max(1,Math.ceil(deadline-Date.now()))).unref();
 clearTimeout(errorTimer);errorTimer=undefined;
 const expiry=errorExpiry(state);
 if(expiry!==undefined)errorTimer=setTimeout(()=>broadcast({updateActivity:true}),Math.min(ERROR_TTL,Math.max(0,expiry-Date.now()))+1).unref();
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
  if(miniActive())win.setIgnoreMouseEvents(true,{forward:true});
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
function reviewDismissal(cid:string,turnStarted=false){
 const dismissal=dismissedActivityTurns.get(cid),c=state.conversations[cid];
 if(dismissal&&c&&dismissalEnds(c,dismissal,turnStarted))dismissedActivityTurns.delete(cid);
}
function expireActivity(){
 if(quitting||capabilities().activityRead||!expireStaleActivity(state))return false;
 dirty('activity');
 return true;
}
function consumeActivity(e:any){if(!e||!withinTestScope(e))return;const known=!!state.conversations[e.cid];if(apply(state,e,foregroundView.current())){reviewDismissal(e.cid,e.turnStarted===true);updateActivityDetails(e);expireActivity();processed++;const notice=state.notices.at(-1);dirty(notice?.id===e.id?'urgent':'activity');if(notice&&notice.id===e.id){queueSystemNotice(notice);titleReads.delete(notice.cid);void nativeObserver?.refresh();}else if(!known)void nativeObserver?.refresh();queueActivityBroadcast();}}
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
   if(item&&!notice.target&&reconcileNoticeMetadata(state,item)){dirty('activity');broadcast();}
  }
  const target=noticeDestination(notice);
  const observedAt=await navigate(target);
  foregroundView.accept({cid:target,observedAt,ok:true,foreground:true});
  acknowledge(state,cid,[id]);dirty('urgent');
 }finally{openingNoticeId=undefined;broadcast({updateActivity:true});}
}
const pendingSystemNotices=new Map<string,NodeJS.Timeout>();
function queueSystemNotice(notice:Notice){
 if(!state.settings.systemNotifications||!Notification.isSupported()||toastExpired(state,notice))return;
 if((foregroundView.confirmedAt()??0)>=notice.at){showSystemNotice(notice.id);return;}
 // Give the next foreground sample time to acknowledge a card before showing a toast.
 pendingSystemNotices.set(notice.id,setTimeout(()=>showSystemNotice(notice.id),4500).unref());
}
function showSystemNotice(id:string){
 clearTimeout(pendingSystemNotices.get(id));pendingSystemNotices.delete(id);
 const notice=state.notices.find(n=>n.id===id);
 if(quitting||!notice||!state.settings.notifications||!state.settings.systemNotifications||!state.settings.notificationTypes.includes(notice.kind))return;
 if(notice.kind==='waiting'&&toastExpired(state,notice))return;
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
function ingest(){if(quitting)return;let removed=0;const dir=path.join(DATA,'inbox');
 const {names,more}=inboxBatch(dir);
 for(const name of names){
  const file=path.join(dir,name);const e=read<any>(file,null);try{fs.unlinkSync(file);removed++;}catch{continue;}if(!e)continue;
  if(process.env.GEMINI_PET_TEST&&e.event==='test-disconnect-bridge'){disconnectBridgeForTest();continue;}
  if(process.env.GEMINI_PET_TEST&&e.event==='test-inspect'){
   const inspected=mini;
   const geometry=e.inspectGeometry===true?{layout:layout(),displays:screen.getAllDisplays().map(d=>({workArea:d.workArea,scaleFactor:d.scaleFactor})),armed:pointer.armed,dragging:pointer.active,
    ...(pointerProfile?{pointerSampling:{mode:pointerMode,hover:resourceCounters.hoverSamples,drag:resourceCounters.dragSamples}}:{})}:undefined;
   const observation={at:Date.now(),version:VERSION,buildHash,bootId:BOOT_ID,glassEngine:currentGlassEngine,glassPreset,connection:health.bridge,action:scheduler.resolve(),primary:preferred(state)?.cid,main:{bounds:win.getBounds(),visible:win.isVisible(),focused:win.isFocused(),title:win.getTitle()},card:cardWin&&!cardWin.isDestroyed()?{bounds:cardWin.getBounds(),visible:cardWin.isVisible(),focused:cardWin.isFocused(),material:cardMaterial,layout:cardLayoutState,title:cardWin.getTitle()}:null,mini:inspected&&!inspected.isDestroyed()?{bounds:inspected.getBounds(),visible:inspected.isVisible(),focused:inspected.isFocused(),loading:inspected.webContents.isLoading(),title:inspected.getTitle()}:null,contextMenu:menuOpen,menuOpen,notificationsOpen:noticeExpanded,glassTransparency,miniBusy,miniUnknown:miniUnknown(),miniTarget:miniTarget??null,miniPreviousSend:previousSendPending(),shapeRows:requestedRects.length,geometry};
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
  if(e.event==='confirm-source-dir'){void confirmSourceDir(e);continue;}
  if(e.event==='open'){showPet();continue;}
  if(e.event==='settings'){openSettings();continue;}if(e.event==='chat'){openMini();continue;}
  if(e.event==='capture') {const seconds=Math.min(5,Math.max(1,e.seconds||3));
   // Armed first: nothing below may leave the windows hidden for good.
   if(captureTimer)clearTimeout(captureTimer);captureTimer=setTimeout(()=>restoreWindows('capture'),seconds*1000);
   suppressWindows('capture');
   try{atomic(path.join(DATA,'capture-ack.json'),{id:e.id,at:Date.now()/1000});if(health.capture?.ok===false)setHealth('capture',true,'saved');}
   catch{setHealth('capture',false,'write-failed');}
   continue;
  }
  if(e.event==='action') {if(UUID.test(e.id))queueExternalAction(e);continue;}
  const cmdOp=typeof e.op==='string'?e.op:typeof e.event==='string'?e.event:'';
  if(['configure','toggle-visible','open-mini','open-companion','open-settings','play-action','export-diagnostics','refresh-state'].includes(cmdOp)){
   const cmdId=typeof e.id==='string'?e.id:undefined;
   const payload=e.payload&&typeof e.payload==='object'?e.payload:e;
   if(cmdOp==='export-diagnostics'){
    void exportDiagnostics().then(res=>{if(cmdId)writeCommandResult(cmdId,{ok:true,result:res});}).catch(err=>{if(cmdId)writeCommandResult(cmdId,{ok:false,error:(err as Error).message});});
    continue;
   }
   try{
    let result:unknown;
    if(cmdOp==='configure'){
     const res=applyConfigure(payload,true);
     result={...res,uiState:buildUiState()};
    }else if(cmdOp==='toggle-visible'){
     const next=typeof payload.visible==='boolean'?payload.visible:!state.settings.visible;
     if(next){
      showPet();scheduleUiStateWrite(true);
     }else{
      companion?.interact();endDrag();setMenuOpen(false);state.settings.visible=false;dirty('urgent');win.hide();syncCardWindow();updateTrayMenu();broadcast();scheduleUiStateWrite(true);
     }
     result={visible:state.settings.visible,uiState:buildUiState()};
    }else if(cmdOp==='open-mini'){
     openMini(typeof payload.cid==='string'?payload.cid:undefined);
     result={opened:'mini'};
    }else if(cmdOp==='open-companion'){
     openCompanion();
     result={opened:'companion'};
    }else if(cmdOp==='open-settings'){
     openSettings();
     result={opened:'settings'};
    }else if(cmdOp==='play-action'){
     const actionId=typeof payload.action==='string'?payload.action:typeof payload.actionId==='string'?payload.actionId:'';
     if(!actionId)throw Error('缺少動作名稱');
     scheduler.playAction(actionId);broadcast();scheduleUiStateWrite(true);
     result={action:actionId};
    }else if(cmdOp==='refresh-state'){
     void nativeObserver?.refresh();void syncFonts();broadcast();scheduleUiStateWrite(true);
     result={uiState:buildUiState()};
    }
    if(cmdId)writeCommandResult(cmdId,{ok:true,result});
   }catch(err){
    if(cmdId)writeCommandResult(cmdId,{ok:false,error:(err as Error).message});
   }
   continue;
  }
  // This inbox accepts cosmetic controls only; App events arrive via bridge IPC.

 }
 // fs.watch and the fallback poll pick up arrivals after this snapshot.
 if(more||removed<names.length)scheduleIngest(removed?0:1000);
}
const shown=(w:BrowserWindow|undefined)=>w&&!w.isDestroyed()&&w.isVisible()?w:undefined;
function suppressWindows(reason:'capture'|'lock'){
 const visibleMini=miniClosing?undefined:shown(mini);
 visibility.suppress(reason,{main:win.isVisible(),panel:shown(settingsWin),mini:visibleMini,
  focusedMini:visibleMini?.isFocused()?visibleMini:undefined});
 auxVisibility.suppress(reason,{main:!!shown(cardWin),panel:shown(companionWin)});
 companion?.interact();clearCompanionBubble();cancelCompanionAction();
 endDrag();dcomp.hidePrefix('win');dcomp.hidePrefix('card');dcomp.hidePrefix('mini');
 for(const w of [win,cardWin,settingsWin,companionWin,mini])if(w&&!w.isDestroyed())w.hide();
}
function restoreWindows(reason:'capture'|'lock'){
 const before=visibility.resume(reason);
 const beforeAux=auxVisibility.resume(reason);
 if(!before)return;
 companion?.interact();
 if(before.main&&state.settings.visible)win.showInactive();
 if(before.panel===settingsWin&&settingsWin&&!settingsWin.isDestroyed())settingsWin.showInactive();
 if(beforeAux?.panel===companionWin&&companionWin&&!companionWin.isDestroyed())companionWin.showInactive();
 if(before.mini===mini&&mini&&!miniClosing&&!mini.isDestroyed()){
  if(before.focusedMini===mini)mini.show();
  else mini.showInactive();
  mini.webContents.send('pet:visibility',true);
 }
 shape();syncCardWindow();syncDcompFor('win');syncDcompFor('mini');broadcast();
}
function showMain(){if(!visibility.deferMain())win.showInactive();}
function showPet(){state.settings.visible=true;dirty('urgent');showMain();syncCardWindow();updateTrayMenu();broadcast();}
function showAuxiliary(window:BrowserWindow,kind:'settings'|'companion'|'mini'){
 if(window.isDestroyed())return;
 if(kind==='companion'){if(auxVisibility.defer('panel',window))return;}
 else if(visibility.defer(kind==='settings'?'panel':'mini',window))return;
 window.show();window.moveTop();window.focus();
}
function menuOrigin(){
 const cursor=screen.getCursorScreenPoint(),bounds=win.getBounds();
 if(cursor.x>=bounds.x&&cursor.x<bounds.x+bounds.width&&cursor.y>=bounds.y&&cursor.y<bounds.y+bounds.height)return cursor;
 // Opened with the keyboard while the pointer is elsewhere.
 const {toolbar}=layout().placement;
 return {x:Math.round(bounds.x+toolbar.x+toolbar.width/2),y:Math.round(bounds.y+toolbar.y+toolbar.height)};
}
function setMenuOpen(open:boolean){
 if(menuOpen===open)return;
 menuOpen=open;
 menuPoint=open?menuOrigin():undefined;
 // Hidden until the card reports the content that belongs to its next place.
 syncCardWindow();
 if(!open){
  menuOpenedAt=0;
  if(!cardFocusRequested&&cardWin&&!cardWin.isDestroyed()){
   cardWin.setFocusable(false);
   if(cardWin.isFocused())cardWin.blur();
  }
  return;
 }
 menuOpenedAt=Date.now();
}
function dismissContextMenu(){if(menuOpen){setMenuOpen(false);broadcast();}}
function miniBounds(mode?:string,composerHeight?:number){
 const bounds=win.getBounds(),{area,scaleFactor,placement:{toolbar}}=layout();
 const width=notificationWidth(area.width,scaleFactor);
 const compactHeight=typeof composerHeight==='number'&&Number.isInteger(composerHeight)
  ?Math.max(miniCompactHeight,Math.min(miniComposerMaxHeight,composerHeight)):miniCompactHeight;
 const height=Math.min(mode==='menu'?360:mode==='details'?170:compactHeight,area.height);
 const x=Math.max(area.x,Math.min(Math.round(toolbar.x+(toolbar.width-width)/2),area.x+area.width-width));
 const y=Math.max(area.y,Math.min(toolbar.y+toolbar.height-height,area.y+area.height-height));
 return {x:bounds.x+x,y:bounds.y+y,width,height};
}
function checkMiniReceipt(){
 const receipt=miniReceipt();
 if(receipt)void checkReceipt(receipt.operationId)?.catch(()=>setHealth('chat-receipts',false,'write-failed'));
}
function forgetMini(){
 lastGlassRects.delete('mini');
 mini=undefined;miniLastMode=undefined;miniLastHeight=undefined;miniFallbackDraft=undefined;miniCreateOperation=undefined;
 miniReady=false;miniClosing=false;miniTarget=undefined;miniBusy=false;miniSelecting=false;miniHidden=false;
 miniOpened?.(false);miniOpened=undefined;
}
function runMiniRequest(){
 const next=miniRequest;miniRequest=undefined;
 if(next&&!quitting)openMini(next.cid,undefined,next.fresh);
}
function reopenMini(opened:BrowserWindow){
 endDrag();setMenuOpen(false);
 miniClosing=false;miniHidden=false;opened.setIgnoreMouseEvents(false);
 opened.setBounds(miniBounds(miniLastMode,miniLastHeight));
 showAuxiliary(opened,'mini');
 shape();syncCardWindow();syncDcompFor('mini');
 opened.webContents.send('pet:visibility',true);
 broadcast();checkMiniReceipt();
}
/** Hands text over only when a composer for that conversation can take it. False leaves it with the caller. */
async function offerMiniDraft(cid:string|undefined,text:string){
 if(quitting)return false;
 const own=mini&&!mini.isDestroyed()&&miniTarget===cid;
 if(own&&(miniBusy||miniClosing||!miniReady&&miniFallbackDraft!==undefined))return false;
 // The composer takes the same words only once, so a repeat would vanish.
 if((own?miniFallbackDraft:parkedMinis.filter(p=>p.target===cid).at(-1)?.fallbackDraft)===text)return false;
 openMini(cid,text,true);
 return miniReady||new Promise<boolean>(resolve=>{miniOpened=resolve;});
}
/** Nothing requested returns to the last composer. fresh asks for a new conversation instead. */
function openMini(requested?:unknown,fallbackDraft?:string,fresh=false){
 const cid=requestedConversation(requested);
 if(mini&&!mini.isDestroyed()){
  const other=composerTarget(miniTarget,{cid,fresh},miniBusy||miniSelecting)!==miniTarget;
  if(!miniHidden){
   if(miniReady){
    if(miniClosing){miniRequest={cid,fresh};return;}
    if(fallbackDraft!==undefined&&!other){miniFallbackDraft=fallbackDraft;broadcast();}
    showAuxiliary(mini,'mini');return;
   }
   // Still loading, so its composer is empty unless a draft came with it.
   if(!other){miniFallbackDraft??=fallbackDraft;return;}
   if(miniFallbackDraft!==undefined)return;
   if(!parkedMinis.some(p=>p.target===cid)){miniTarget=cid;broadcast();checkMiniReceipt();return;}
   const loading=mini;
   forgetMini();dcomp.removePrefix('mini');loading.destroy();
  }
  else if(!other){
   if(fallbackDraft!==undefined)miniFallbackDraft=fallbackDraft;
   reopenMini(mini);return;
  }
  else{
   parkedMinis.push({window:mini,target:miniTarget,createOperation:miniCreateOperation,fallbackDraft:miniFallbackDraft,mode:miniLastMode,height:miniLastHeight});
   forgetMini();
  }
 }
 const parked=parkedMinis.filter(p=>cid===undefined&&!fresh||p.target===cid).at(-1);
 if(parked){
  parkedMinis.splice(parkedMinis.indexOf(parked),1);
  mini=parked.window;miniReady=true;miniHidden=true;
  miniTarget=parked.target;miniCreateOperation=parked.createOperation;miniFallbackDraft=fallbackDraft??parked.fallbackDraft;
  miniLastMode=parked.mode;miniLastHeight=parked.height;
  reopenMini(parked.window);
  return;
 }
 endDrag();setMenuOpen(false);
 miniTarget=cid;miniCreateOperation=undefined;miniBusy=false;miniHidden=false;
 miniLastMode=undefined;miniLastHeight=undefined;
 miniFallbackDraft=fallbackDraft;
 const isWindows=process.platform==='win32';
 // Codex-identical transparent frameless window; Win11 rounded blur is driven by DirectComposition underlay.
 const opened=mini=new BrowserWindow({...miniBounds(),title:'Gemini 桌寵 · 快速聊天',movable:false,resizable:false,frame:false,transparent:true,backgroundColor:'#00000000',roundedCorners:false,hasShadow:false,alwaysOnTop:!isWindows,skipTaskbar:true,show:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 if(isWindows)opened.setAlwaysOnTop(true,'pop-up-menu');
 applyWindowIcon(opened);
 const material=floatingMaterial;
 miniMedia.set(opened,new Set());
 shape();syncCardWindow();secure(opened);opened.setContentProtection(!process.env.GEMINI_PET_TEST);
 if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','created');
 // A busy PC can need well over five seconds; closing earlier made the click look ignored.
 const readyTimeout=setTimeout(()=>{if(mini===opened&&!miniReady){setHealth('mini',false,'load-timeout');opened.close();}},30000).unref();
 opened.loadFile(path.join(ROOT,'ui/index.html'),{query:{view:'mini',material}}).then(()=>{
  if(opened.isDestroyed()||mini!==opened)return;
  if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','loaded');
 }).catch(()=>{if(mini!==opened)return;setHealth('mini',false,'load-failed');if(!opened.isDestroyed())opened.close();broadcast();});
 opened.webContents.on('render-process-gone',()=>{if(!opened.isDestroyed())opened.close();});
 opened.on('show',()=>{if(mini===opened&&!opened.isDestroyed())syncDcompFor('mini');});
 opened.on('hide',()=>{if(mini===opened)dcomp.hidePrefix('mini');});
 opened.on('move',()=>{if(mini===opened&&!opened.isDestroyed()){if(!useDcomp||!dcomp.moveWindow('mini',opened))syncDcompFor('mini');}});
 opened.on('focus',()=>{if(mini===opened&&!opened.isDestroyed()){opened.moveTop();syncDcompFor('mini');}});
 opened.on('blur',()=>{if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','blur');if(mini===opened&&!miniSelecting&&!visibility.active&&opened.isVisible())opened.webContents.send('pet:outside');});
 opened.on('closed',()=>{
  clearTimeout(readyTimeout);
  const parkedIndex=parkedMinis.findIndex(p=>p.window===opened);
  if(parkedIndex>=0){parkedMinis.splice(parkedIndex,1);releaseMiniMedia(opened);return;}
  if(mini!==opened)return;
  if(process.env.GEMINI_PET_TEST)diagnostic('test','mini','closed');
  dcomp.removePrefix('mini');
  if(!miniBusy)releaseMiniMedia(opened);
  forgetMini();
  shape();syncCardWindow();broadcast();runMiniRequest();
 });
 broadcast();checkMiniReceipt();
}
function miniMayTurnTo(cid:string|undefined){
 return replyMayUseComposer(mini&&!mini.isDestroyed()?{target:miniTarget,inUse:miniActive()||visibility.active||miniBusy||miniSelecting}:undefined,cid);
}
/** Without fallbackMini the card keeps the reply in its own input. */
async function continueReplyInMini(cid:string|undefined,text:string,reason:string){
 if(!miniMayTurnTo(cid))
  return {ok:false,error:reason+'；迷你聊天正用於其他對話，內容已保留在卡片'};
 return await offerMiniDraft(cid,text)?{ok:false,error:reason+'，已為你開啟迷你聊天保留草稿',fallbackMini:true}
  :{ok:false,error:reason+'，內容已保留在卡片'};
}
function openSettings(){
 dismissContextMenu();
 if(settingsWin&&!settingsWin.isDestroyed()){
  if(!settingsWin.webContents.isLoadingMainFrame())showAuxiliary(settingsWin,'settings');
  return;
 }
 const opened=new BrowserWindow({width:600,height:680,minWidth:440,minHeight:450,title:'Gemini 桌寵 · 設定',backgroundColor:'#19171d',
  show:false,skipTaskbar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 applyWindowIcon(opened);
 const material=applyGlass(opened,'acrylic');
 settingsWin=opened;
 secure(opened);
 opened.webContents.on('render-process-gone',()=>{if(!opened.isDestroyed())opened.destroy();});
 opened.on('closed',()=>{if(settingsWin===opened)settingsWin=undefined;});
 void opened.loadFile(path.join(ROOT,'ui/index.html'),{query:{view:'settings',material}}).then(()=>{
  if(settingsWin!==opened||opened.isDestroyed())return;
  showAuxiliary(opened,'settings');broadcast();
 }).catch(()=>{
  if(opened.isDestroyed())return;
  setHealth('panel',false,'load-failed');opened.close();
 });
}
function openCompanion(){
 dismissContextMenu();
 if(companionWin&&!companionWin.isDestroyed()){
  if(!companionWin.webContents.isLoadingMainFrame())showAuxiliary(companionWin,'companion');
  return;
 }
 const opened=new BrowserWindow({width:600,height:680,minWidth:440,minHeight:450,title:'Gemini 桌寵 · 碎碎念',backgroundColor:'#19171d',
  show:false,skipTaskbar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 applyWindowIcon(opened);
 const material=applyGlass(opened,'acrylic');
 companionWin=opened;
 secure(opened);
 opened.on('blur',()=>companion?.closeView());
 opened.setContentProtection(!process.env.GEMINI_PET_TEST);
 opened.webContents.on('render-process-gone',()=>{if(!opened.isDestroyed())opened.destroy();});
 opened.on('closed',()=>{if(companionWin===opened){companionWin=undefined;companion?.closeView();}});
 void opened.loadFile(path.join(ROOT,'ui/index.html'),{query:{view:'companion',material}}).then(()=>{
  if(companionWin!==opened||opened.isDestroyed())return;
  showAuxiliary(opened,'companion');broadcast();
  void companion?.start();
 }).catch(()=>{
  if(opened.isDestroyed())return;
  setHealth('panel',false,'load-failed');opened.close();
 });
}
function buildTag(){return buildHash?` (#${buildHash.slice(0,8)})`:'';}
function loadBuildHash(){
 if(quitting)return;
 try{buildHash=computeBuildHash(ROOT);}catch{return;}
 updateTrayMenu();broadcast();scheduleUiStateWrite(true);
}
function updateTrayMenu(){
 if(!tray||tray.isDestroyed())return;
 const notifyTray=(body:string)=>{
  try{
   if(Notification.isSupported()){
    new Notification({title:`Gemini 桌寵 v${VERSION}`,body}).show();
    return;
   }
  }catch{}
  void dialog.showMessageBox({type:'info',title:'Gemini 桌寵',message:body});
 };
 tray.setContextMenu(Menu.buildFromTemplate([
  {label:`版本 v${VERSION}${buildTag()}`,enabled:false},
  {type:'separator'},
  {label:'快速聊天',click:()=>openMini()},
  {label:'碎碎念…',click:()=>openCompanion()},
  {label:'只顯示控制列',type:'checkbox',checked:state.settings.mini,click:()=>{
   state.settings.mini=!state.settings.mini;constrain();syncCardWindow();dirty('urgent');updateTrayMenu();broadcast();
  }},
  {label:state.settings.visible?'隱藏桌寵':'顯示桌寵',click:()=>{
   if(state.settings.visible){
    companion?.interact();endDrag();setMenuOpen(false);state.settings.visible=false;dirty('urgent');win.hide();syncCardWindow();updateTrayMenu();broadcast();
   }else{
    showPet();
   }
  }},
  {label:'設定…',click:()=>openSettings()},
  {type:'separator'},
  {label:'背景熱重啟桌寵',click:()=>{
   void invokeHostControl('hot-restart').then(res=>{
    if(!res?.ok)notifyTray(res?.error||'背景熱重啟失敗');
   });
  }},
  {label:'檢查並背景熱更新',click:()=>{
   void invokeHostControl('check-update').then(async check=>{
    if(!check?.ok){notifyTray(check?.error||'無法檢查更新，請先在設定頁指定來源目錄');return;}
    if(!check.hasChanges){notifyTray(`目前已是最新版本 v${VERSION}${buildTag()}`);return;}
    const res=await invokeHostControl('hot-update',{sourceDir:check.sourceDir});
    if(!res?.ok)notifyTray(res?.error||'背景熱更新失敗');
    else if(res.hostRestartRequired)notifyTray('桌寵已更新，部分內容會在重啟 Antigravity 後生效');
   });
  }},
  {type:'separator'},
  {label:'結束',click:()=>app.quit()},
 ]));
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
function secure(w:BrowserWindow){w.webContents.on('did-finish-load',()=>{frames.forget(w.webContents);broadcast();});w.webContents.setWindowOpenHandler(()=>({action:'deny'}));w.webContents.on('will-navigate',e=>e.preventDefault());w.webContents.session.setPermissionRequestHandler((_,__,callback)=>callback(false));}
function saveBounds(){const b=win.getBounds();if(b.x===state.settings.x&&b.y===state.settings.y)return;state.settings.x=b.x;state.settings.y=b.y;dirty('urgent');}
function resizeViewport(preservePosition=true){
 if(!win||win.isDestroyed())return;
 endDrag();
 const bounds=win.getBounds(),before=viewportPet();
 const display=screen.getDisplayNearestPoint(overlayCenter(bounds,before));
 const area=display.workArea,full=display.bounds;
 // Size viewport against full physical display so the always-on-top toolbar can extend over the taskbar without clipping.
 const width=Math.min(600,full.width),height=Math.min(780,full.height);
 const after=petRect(width,height,state.settings.size);
 const position=preservePosition?{x:bounds.x+before.x-after.x,y:bounds.y+before.y-after.y}:bounds;
 const boundsReady=state.settings.mini||characterSilhouette!==undefined;
 const origin=boundsReady?clampOrigin(position,after,area,state.settings.mini,characterSilhouette):position;
 viewportSize={width,height};positionViewport(origin);
 if(boundsReady)saveBounds();
 shape();syncCardWindow();broadcast();
}
function applyConfigure(p:any,immediate=false){
 if(!p||typeof p!=='object')throw Error('Invalid settings');
 let glassChanged=false;
 const rawPreset:unknown=p.glassPreset;
 if(isGlassPresetId(rawPreset)){
  glassPreset=rawPreset;
  glassTransparency=GLASS_PRESETS[rawPreset].transparency;
  glassChanged=true;
 }else if(Number.isFinite(p.glassTransparency)){
  glassTransparency=clampGlassTransparency(p.glassTransparency);
  glassPreset=resolveGlassPreset(glassTransparency);
  glassChanged=true;
 }
 if(glassChanged){
  saveGlassPrefs();
  const nextSigma=currentGlassSigma();
  for(const [prefix,entry] of lastGlassRects){
   entry.sigma=nextSigma;
   syncDcompFor(prefix);
  }
 }
 const keys=Object.keys(p);
 const onlyGlass=keys.length>0&&keys.every(k=>k==='glassTransparency'||k==='glassPreset');
 if(!onlyGlass){
  const wasMini=state.settings.mini;
  for(const key of ['notifications','systemNotifications','reducedMotion','clickSquish','clickParticles','fontOverride','mini','idleActions'] as const)if(typeof p[key]==='boolean')state.settings[key]=p[key];
  if(typeof p.compactBar==='boolean')state.settings.mini=p.compactBar;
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
  constrain();syncCardWindow();if(state.settings.mini!==wasMini)updateTrayMenu();dirty('urgent');
 }
 broadcast();if(immediate)scheduleUiStateWrite(true);
 return {saved:true,glassTransparency,glassPreset,glassSigma:currentGlassSigma()};
}
async function exportDiagnostics(){
 const target=await dialog.showSaveDialog({title:'匯出去識別診斷',defaultPath:'gemini-pet-diagnostics.json'});
 if(!target.canceled&&target.filePath){
  atomic(target.filePath,{version:VERSION,health,processed,fonts:{source:fontPresentation(state.settings,desktopTypeface).source},runtime:process.versions,logs:fs.existsSync(path.join(DATA,'diagnostics'))?fs.readdirSync(path.join(DATA,'diagnostics')).filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).flatMap(n=>fs.readFileSync(path.join(DATA,'diagnostics',n),'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x))):[]});
  return {exported:true,filePath:target.filePath};
 }
 return {exported:false};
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
let failureCode=0;
/** The host reads whose record this is, and a failure that Electron's own exit code may lose. */
const stopRecord=()=>({pid:null,stopped:Date.now(),version:VERSION,stoppedPid:process.pid,...(failureCode?{exitCode:failureCode}:{})});
const attended=!process.env.GEMINI_PET_TEST&&!process.argv.includes('--smoke');
function reportRecovery(recovery:StateRecovery){
 if(!attended)return;
 void dialog.showMessageBox({type:'warning',title:'Gemini 桌寵',message:'桌寵資料檔損壞或遺失，現有檔案已保留',
  detail:recovery==='restored-last-good'?'已從最近的備份還原，較新的通知與變更可能遺失。':'沒有可用的備份，設定已重設。請重新確認排除的對話與通知設定。'}).catch(()=>{});
}
function watchParent(gone:()=>void){
 // Managed Electron launchers can be short-lived; they are not the App host.
 // Antigravity owns managed termination; standalone developer runs follow parent.
 const supervisor=Number(process.env.GEMINI_PET_HOST_PID);
 const parent=Number.isSafeInteger(supervisor)&&supervisor>0?supervisor:!process.env.ANTIGRAVITY_LS_ADDRESS?process.ppid:undefined;
 if(!process.env.GEMINI_PET_TEST&&parent)parentTimer=setInterval(()=>{try{process.kill(parent,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')gone();}},1500).unref();
}
async function startupFailed(err:any){
 try{diagnostic('error','startup',String(err?.name||'startup-failed').toLowerCase());}catch{}
 console.error(err);
 if(!(err instanceof UnreadableData)||!attended){app.exit(1);return;}
 // An orphaned dialog would keep the single-instance lock and block the next pet.
 clearInterval(parentTimer);watchParent(()=>app.exit(0));
 // Restarting cannot repair damaged content. Exit 0 keeps the on-failure policy from looping.
 try{await dialog.showMessageBox({type:'error',title:'Gemini 桌寵',message:err.message,detail:'為避免重複傳送，桌寵不會略過這份紀錄。請先備份並檢查資料目錄中的 chat-receipts.json，再重新啟動。'});}catch{}
 app.exit(0);
}
async function main(){app.setName('Gemini 桌寵');app.setAppUserModelId('com.gemini.desktop-pet');
  // Chromium turns this on by itself for assistive technology. Isolated QA may inspect the tree without triggering that.
  if(process.env.GEMINI_PET_TEST&&!measureResources)app.setAccessibilitySupportEnabled(true);
  Menu.setApplicationMenu(null);fs.mkdirSync(DATA,{recursive:true});loadAppAssets();
  const savedGlassPrefs=read<{glassTransparency?:unknown;glassPreset?:unknown}|undefined>(glassPrefsPath,undefined);
  if(savedGlassPrefs&&isGlassPresetId(savedGlassPrefs.glassPreset)){
   const preset=savedGlassPrefs.glassPreset;
   glassPreset=preset;
   glassTransparency=GLASS_PRESETS[preset].transparency;
  }else if(savedGlassPrefs&&savedGlassPrefs.glassPreset==='custom'&&Number.isFinite(Number(savedGlassPrefs.glassTransparency))){
   glassTransparency=clampGlassTransparency(savedGlassPrefs.glassTransparency);
   glassPreset=resolveGlassPreset(glassTransparency);
  }else{
   // Migrate legacy prefs without glassPreset to the classic (35%) default.
   glassPreset=DEFAULT_GLASS_PRESET;
   glassTransparency=DEFAULT_GLASS_TRANSPARENCY;
   saveGlassPrefs();
  }
  receipts=new ChatReceipts(path.join(DATA,'chat-receipts.json'));
  const loaded=loadState(DATA);
  state=loaded.state;openStore();
  // Stays failed for the session on purpose: later saves succeed, but data was lost and the user should see it.
  if(loaded.recovery){setHealth('state',false,loaded.recovery);try{diagnostic('error','state',loaded.recovery);}catch{}}
  store?.flush();
  const packs=characters();characterCatalog=new Map(packs.map(pack=>[pack.manifest.id,pack]));selectCharacter(characterCatalog.get(state.settings.character)??packs[0]);
  companion=new CompanionHost(DATA,{
   changed:broadcast, idle:companionIdle, visible:()=>companionWin?.isVisible()===true,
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
  useDcomp=dcompAvailable(dcomp.supported)&&dcomp.start();
  currentGlassEngine=detectGlassEngine(useDcomp);
  floatingMaterial=useDcomp?'dcomp':'css';
  cardMaterial=floatingMaterial;
  nativeTheme.on('updated',updateGlassAvailability);
  // Codex-identical transparent frameless windows for floating surfaces;
  // GPU rounded zero-noise blur is rendered behind them via DirectComposition underlay.
  win=new BrowserWindow({...viewportSize,x:state.settings.x,y:state.settings.y,title:'Gemini 桌寵',transparent:true,backgroundColor:'#00000000',frame:false,roundedCorners:false,alwaysOnTop:!isWindows,hasShadow:false,skipTaskbar:true,resizable:false,show:false,focusable:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:true}});
  // Electron's default floating level puts the overlay behind the Windows taskbar.
  if(isWindows)win.setAlwaysOnTop(true,'pop-up-menu');
  applyWindowIcon(win);
  cardWin=new BrowserWindow({width:330,height:56,x:state.settings.x,y:state.settings.y,title:'Gemini 桌寵 · 浮動卡片',transparent:true,backgroundColor:'#00000000',frame:false,roundedCorners:false,alwaysOnTop:!isWindows,hasShadow:false,skipTaskbar:true,resizable:false,movable:false,show:false,focusable:false,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  if(isWindows)cardWin.setAlwaysOnTop(true,'pop-up-menu');
  applyWindowIcon(cardWin);
  secure(cardWin);
  cardWin.webContents.on('console-message',event=>{if(event.level==='error')console.error('CardRenderer:',event.message);});
  // Locking, capture and crashes hide the card directly, so its renderer follows the window events.
  const sendCardVisibility=(visible:boolean)=>{if(cardWin&&!cardWin.isDestroyed()&&!cardWin.webContents.isDestroyed())cardWin.webContents.send('pet:visibility',visible);};
  cardWin.on('show',()=>{syncDcompFor('card');sendCardVisibility(true);});
  cardWin.on('hide',()=>{dcomp.hidePrefix('card');sendCardVisibility(false);});
  cardWin.on('move',()=>{if(!cardWin||cardWin.isDestroyed())return;if(!useDcomp||!dcomp.moveWindow('card',cardWin))syncDcompFor('card');});
  // Alt+F4 while the menu or a reply has focus. Nothing recreates this window.
  cardWin.on('close',event=>{
   if(quitting||!cardWin)return;
   event.preventDefault();
   cardFocusRequested=false;
   cardWin.webContents.send('pet:outside');
   dismissContextMenu();cardWin.setFocusable(false);
  });
  cardWin.on('closed',()=>{lastGlassRects.delete('card');dcomp.removePrefix('card');});
  cardWin.on('blur',()=>{
   if(menuOpen){
    if(Date.now()-menuOpenedAt<320)return;
    dismissContextMenu();
    return;
   }
   if(cardFocusRequested&&cardWin&&!cardWin.isDestroyed()){
    cardFocusRequested=false;
    cardWin.setFocusable(false);
    cardWin.webContents.send('pet:outside');
   }
  });
  const cardCrashes:number[]=[];
  cardWin.webContents.on('render-process-gone',()=>{
   if(quitting||!cardWin||cardWin.isDestroyed())return;
   cardLayoutState={visible:false,width:0,height:0,radius:32,menu:false};cardFocusRequested=false;
   lastGlassRects.delete('card');dcomp.removePrefix('card');cardWin.hide();
   const delay=crashReloadDelay(cardCrashes);
   if(delay===0){cardWin.webContents.reload();return;}
   setHealth('card',false,'renderer-crashed');broadcast();
   if(delay!==undefined)setTimeout(()=>{if(!quitting&&cardWin&&!cardWin.isDestroyed())cardWin.webContents.reload();},delay).unref();
  });
  secure(win);win.webContents.on('console-message',event=>{if(event.level==='error')console.error('Renderer:',event.message);});resizeViewport(false);
  win.on('blur',()=>{endDrag();if(menuOpen&&Date.now()-menuOpenedAt>=320)dismissContextMenu();});win.on('resize',()=>{shape();syncDcompFor('win');});win.on('move',()=>{if(draggingViewport||dragOrigin)return;if(pointer.active){syncCardWindow(true);if(useDcomp&&!dcomp.moveWindow('win',win))syncDcompFor('win');return;}shape();syncCardWindow();syncDcompFor('win');sendLayout();});
  win.on('hide',()=>{companion?.interact();clearCompanionBubble();cancelCompanionAction();cancelExternalAction('角色目前未顯示');endDrag();dismissContextMenu();dcomp.hidePrefix('win');dcomp.hidePrefix('card');syncCardWindow();refreshPointerSampling();win.webContents.send('pet:visibility',false);scheduleUiStateWrite();});
  win.on('show',()=>{
    companion?.interact();
   if(isWindows)win.moveTop();
   lastShape='';shape();syncCardWindow();syncDcompFor('win');win.webContents.send('pet:visibility',true);scheduleUiStateWrite();
  });
  win.on('closed',()=>{lastGlassRects.delete('win');dcomp.removePrefix('win');refreshPointerSampling();});
  let lastRendererCrash=0;
  win.webContents.on('render-process-gone',()=>{
   if(quitting||win.isDestroyed())return;
   if(Date.now()-lastRendererCrash<10000){process.exitCode=failureCode=1;app.quit();return;}
   lastRendererCrash=Date.now();endDrag();dismissContextMenu();requestedRects=[];lastGlassRects.delete('win');dcomp.removePrefix('win');characterSilhouette=undefined;shape();
   win.webContents.reload();
  });
  const icon=trayIcon&&!trayIcon.isEmpty()?trayIcon:nativeImage.createFromPath(path.join(ROOT,'assets/preview.png')).resize({width:24,height:24});tray=new Tray(icon);tray.setToolTip(`Gemini 桌寵 v${VERSION}`);updateTrayMenu();tray.on('click',()=>showPet());
  // Electron can deliver queued invokes while exiting. Keep the quit guard reachable.
  ipcMain.handle('pet:invoke',async(event,op:string,p:any)=>{
    if(quitting){
      // Windows close after before-quit, and the chat window flushes its last typed text only then.
      if(op==='companion-draft'&&companion&&companionWin&&!companionWin.isDestroyed()&&event.sender===companionWin.webContents&&
        event.senderFrame===event.sender.mainFrame){await companion.invoke(op,p);companion.closeView();}
      return;
    }
    if(!event.senderFrame||event.senderFrame!==event.sender.mainFrame)throw Error('Invalid sender');
    const source=[win,cardWin,settingsWin,companionWin,mini].find(w=>w&&!w.isDestroyed()&&event.sender===w.webContents);
    const allowed=source===win?overlayOperations:source===cardWin?cardOperations:source===mini?miniOperations:source===companionWin?companionOperations:settingsOperations;
    if(!source||op!=='snapshot'&&!allowed.has(op))throw Error('Unsupported operation');
    if(op==='configure'&&(source===win||source===cardWin)){
      const keys=p&&typeof p==='object'?Object.keys(p):[];
      const valid=keys.length>0&&keys.every(k=>(k==='size'&&Number.isFinite(p.size))||((k==='compactBar'||k==='mini')&&typeof p[k]==='boolean')||(k==='glassTransparency'&&Number.isFinite(p.glassTransparency))||(k==='glassPreset'&&isGlassPresetId(p.glassPreset)));
      if(!valid)throw Error('Unsupported setting');
    }
    if(op==='foreground'){await foreground();return;}
    if(op==='snapshot'){
     const role:FrameRole=source===win?'overlay':source===cardWin?'card':source===mini?'mini':source===companionWin?'companion':'settings';
     frames.invalidate(event.sender);
     return {...frameConstants(role),...snapshot(role)};
    }
    if(source===companionWin)return companion?.invoke(op,p);
    if(op==='companion-open'){openCompanion();return;}
    if(op==='companion-touch'){
     if(!companion?.enabled||visibility.active||!win.isVisible()||pointer.armed)return;
     const part=hitPart(p?.x,p?.y,scheduler.character.hitRegions);
     if(part){playCompanionAction(touchAction(part));companion.touch(part);}
     return;
    }
    if(op==='card-layout'){
      if(source!==cardWin)throw Error('Invalid sender');
      if(health.card?.ok===false)setHealth('card',true,'ready');
      const visible=p?.visible===true;
      const width=Number.isFinite(p?.width)?Math.max(0,Math.min(600,Math.ceil(p.width))):0;
      const height=Number.isFinite(p?.height)?Math.max(0,Math.min(800,Math.ceil(p.height))):0;
      const radius=Number.isFinite(p?.radius)?Math.max(0,Math.min(200,Math.round(p.radius))):28;
      cardLayoutState=visible&&width>0&&height>0?{visible:true,width,height,radius,menu:p.menu===true}:{visible:false,width:0,height:0,radius:0,menu:false};
      if(visible&&visibility.active)auxVisibility.deferMain();
      syncCardWindow();
      return {ok:true};
    }
    if(op==='card-focus'){
      if(source!==cardWin||!cardWin||cardWin.isDestroyed())throw Error('Invalid sender');
      const focusable=p?.focusable===true;
      cardFocusRequested=focusable;
      if(focusable){
        if(!visibility.active&&cardWin.isVisible()){
          cardWin.setFocusable(true);
          if(isWindows)cardWin.setSkipTaskbar(true);
          cardWin.moveTop();
          cardWin.focus();
        }
      }else if(!menuOpen){
        cardWin.setFocusable(false);
        if(cardWin.isFocused())cardWin.blur();
      }
      return {ok:true};
    }
    if(op==='inline-reply'){
      if(source!==cardWin)throw Error('Invalid sender');
      const rawCid=typeof p?.conversationId==='string'?p.conversationId:typeof p?.cid==='string'?p.cid:undefined;
      const cid=rawCid&&UUID.test(rawCid)?rawCid:undefined;
      const text=typeof p?.text==='string'?p.text.trim():'';
      if(!text||text.length>16000)return {ok:false,error:'訊息格式不合法'};
      // The card kept these words because their result was unknown. They may have arrived since.
      const repeated=cid?receipts.sentTo(cid,p.retryOf):undefined;
      if(cid&&repeated){
        await checkReceipt(repeated.operationId)?.catch(()=>setHealth('chat-receipts',false,'write-failed'));
        if(quitting)return {ok:false,error:'傳送結果待確認，內容已保留在卡片'};
        const now=receipts.sentTo(cid,repeated.operationId);
        if(now?.status==='confirmed')return {ok:true};
        if(now&&!now.dismissed&&now.status!=='failed'){
          // A second copy in the quick chat could be sent again after this one is confirmed. It only offers the lookup.
          if(miniMayTurnTo(cid))openMini(cid,undefined,true);
          return {ok:false,error:'傳送結果待確認，內容已保留在卡片，可在迷你聊天查詢結果',operationId:now.operationId};
        }
      }
      const cap=capabilities();
      const latest=cid?receipts.latest(cid):undefined;
      const unconfirmed=!!latest&&!latest.dismissed&&['pending','unknown'].includes(latest.status);
      if(!cid||!bridgeTransport||!cap.send||inFlight.has(cid)||unconfirmed){
        const reason=!cid?'尚未對應可回覆對話':!bridgeTransport||!cap.send?'背景送訊暫不可用':inFlight.has(cid)?'目前正在傳送上一則訊息':'上一則傳送待確認';
        return continueReplyInMini(cid,text,reason);
      }
      const receipt=receipts.begin(cid);
      inFlight.add(cid);broadcast();
      try{
        const reply=await request('chat.send',{cid,text},receipt.operationId);
        const confirmedCid=reply.value?.cid;
        const confirmed=typeof confirmedCid==='string'&&UUID.test(confirmedCid)&&confirmedCid===cid;
        const result=reply.status==='confirmed'&&!confirmed?{...reply,status:'unknown' as const,code:'send-target-unconfirmed'}:reply;
        try{receipts.complete(receipt.operationId,result);}
        catch{setHealth('chat-receipts',false,'write-failed');return {ok:false,error:'傳送結果待確認，請開啟原對話查看',operationId:receipt.operationId};}
        if(result.status==='confirmed'){void nativeObserver?.refresh();return {ok:true};}
        if(result.status==='unknown')return {ok:false,error:'傳送結果待確認，請開啟原對話查看',operationId:receipt.operationId};
      }catch{
      }finally{
        inFlight.delete(cid);broadcast();
      }
      return continueReplyInMini(cid,text,'傳送失敗');
    }
    if(op==='copy-text'){
      if(typeof p?.text!=='string'||p.text.length>64000)throw Error('Invalid text');
      clipboard.writeText(p.text);
      return {ok:true};
    }
    if(op==='select-activity'){
      const list=activityList();
      if(!list.length){selectedActivityCid=undefined;return {ok:true,index:0};}
      const current=resolveActivityIndex(list);
      let next=current;
      if(Number.isInteger(p?.index))next=Math.max(0,Math.min(list.length-1,p.index));
      else if(Number.isFinite(p?.delta))next=((current+Math.trunc(p.delta))%list.length+list.length)%list.length;
      selectedActivityCid=list[next]?.cid;
      broadcast();
      return {ok:true,index:next};
    }
    if(op==='dismiss-all'){
      if(state.notices.length){
        const byCid=new Map<string,string[]>();
        for(const n of state.notices){const ids=byCid.get(n.cid)??[];ids.push(n.id);byCid.set(n.cid,ids);}
        for(const [cid,ids] of byCid)acknowledge(state,cid,ids);
        noticeExpanded=false;dirty('urgent');broadcast({updateActivity:true});
      }
      return {ok:true};
    }
    if(op==='glass-rects'){
      const prefix:'win'|'card'|'mini'|undefined=source===win?'win':source===cardWin?'card':source===mini?'mini':undefined;
      if(!prefix)throw Error('Invalid sender');
      const rawRects=Array.isArray(p)?p:Array.isArray(p?.rects)?p.rects:[];
      const sigma=Number.isFinite(p?.sigma)?Math.max(0,Math.min(60,Number(p.sigma))):currentGlassSigma();
      const rects:GlassRectInput[]=rawRects.slice(0,16)
        .filter((r:any)=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0)
        .map((r:any,i:number)=>({id:typeof r.id==='string'&&r.id?r.id:`r${i}`,x:Number(r.x),y:Number(r.y),width:Number(r.width),height:Number(r.height),radius:Number.isFinite(r.radius)?Math.max(0,Number(r.radius)):0}));
      if(!rects.length){
        lastGlassRects.delete(prefix);
        dcomp.hidePrefix(prefix);
      }else{
        lastGlassRects.set(prefix,{rects,sigma});
        syncDcompFor(prefix);
      }
      return {ok:true,engine:currentGlassEngine};
    }
    if(op==='host-status'||op==='check-update'||op==='set-source-dir'||op==='hot-restart'||op==='hot-update'||op==='rollback'){
      return invokeHostControl(op,p&&typeof p==='object'?p:undefined);
    }
    if(op==='regions'){if(event.sender.id!==win.webContents.id||!Array.isArray(p)||p.length>300)return;requestedRects=p.filter((r:any)=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite));shape();return;}
    if(op==='character-bounds'){
      if(event.sender.id!==win.webContents.id||p?.id!==scheduler.character.id||(characterSilhouette!==undefined&&silhouetteComplete))return;
      const bounds=p.bounds;
      if(bounds!==null&&(!bounds||![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||
        bounds.x<0||bounds.y<0||bounds.width<=0||bounds.height<=0||
        bounds.x+bounds.width>1+Number.EPSILON||bounds.y+bounds.height>1+Number.EPSILON))return;
      // A partial measurement may be replaced once its missing atlas loads.
      characterSilhouette=bounds;silhouetteComplete=p.complete!==false;
      constrain();saveBounds();syncCardWindow();sendLayout();return;
    }
    if(op==='menu'){if((source!==win&&source!==cardWin)||miniActive()||!win.isVisible())return;endDrag();setMenuOpen(typeof p?.open==='boolean'?p.open:!menuOpen);broadcast();return;}
    if(op==='menu-close'){if(source===win||source===cardWin)dismissContextMenu();return;}
    if(op==='hide'){companion?.interact();endDrag();setMenuOpen(false);state.settings.visible=false;dirty('urgent');win.hide();syncCardWindow();updateTrayMenu();broadcast();return;}
    if(op==='settings'){endDrag();setMenuOpen(false);openSettings();broadcast();return;}
    if(op==='chat'||op==='new'){openMini(p?.cid,undefined,op==='new');return;}
    if(op==='toggle-notifications'){
      if(!miniActive()){
        const next=typeof p?.open==='boolean'?p.open:!noticeExpanded;
        noticeExpanded=next&&state.settings.notifications&&state.notices.length>0;
        broadcast();
      }
      return {open:noticeExpanded};
    }
    if(op==='navigate'){if(typeof p?.id!=='string')throw Error('Invalid notification');await openNoticeConversation(p.id);return;}
    if(op==='navigate-activity'){
     if((source!==win&&source!==cardWin)||visibility.active||menuOpen||!win.isVisible()||openingActivityCid||openingNoticeId)return;
     const list=activityList();
     const card=list.find(c=>c.cid===p?.cid)??list[resolveActivityIndex(list)];
     if(!card||p?.cid!==card.cid)return;
     openingActivityCid=card.cid;broadcast();
     try{await navigate(activityDestination(state.notices,card.cid,activityTargets.get(card.cid)));}finally{openingActivityCid=undefined;broadcast();}
     return;
    }
    if(op==='answer-activity'){
     if((source!==win&&source!==cardWin)||visibility.active||menuOpen||!win.isVisible())return;
     const question=activityList().find(c=>c.cid===p?.cid)?.question??activityCard()?.question;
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
      if(notice){acknowledge(state,notice.cid,[notice.id]);dirty('urgent');broadcast({updateActivity:true});return {ok:true};}
      if(typeof p?.cid==='string'&&UUID.test(p.cid)){
        dismissedActivityTurns.set(p.cid,dismissActivity(state,p.cid));
        dirty('urgent');broadcast({updateActivity:true});
        return {ok:true};
      }
      return;
    }
    if(op==='dismiss-activity'){
      const cid=typeof p?.cid==='string'?p.cid:undefined;
      if(!cid||!UUID.test(cid))return {ok:false};
      dismissedActivityTurns.set(cid,dismissActivity(state,cid));
      dirty('urgent');broadcast({updateActivity:true});
      return {ok:true};
    }
    if(op==='mini-ready'){
      if(event.sender.id!==mini?.webContents.id||miniReady)return;
      miniReady=true;setHealth('mini',true,'ready');showAuxiliary(mini,'mini');shape();syncCardWindow();syncDcompFor('mini');broadcast();miniOpened?.(true);miniOpened=undefined;return;
    }
    if(op==='mini-motion-origin'){
      if(event.sender.id!==mini?.webContents.id)return;
      if(p?.exit===true){
        miniClosing=true;
        mini.setIgnoreMouseEvents(true);
        dcomp.hidePrefix('mini');
      }
      const base=win.getBounds(),bounds=mini.getBounds(),{toolbar}=layout().placement;
      return {...toolbar,x:base.x+toolbar.x-bounds.x,y:base.y+toolbar.y-bounds.y};
    }
    if(op==='mini-close'){
      if(event.sender.id!==mini?.webContents.id)return;
      const key=miniTarget??'new';
      if((miniBusy||inFlight.has(key))&&p?.force!==true){
        miniClosing=false;miniRequest=undefined;mini.setIgnoreMouseEvents(false);
        return {ok:false,inFlight:true};
      }
      if(p?.keepDraft===true){
        // Only drafts for other conversations are left. The latest is shown next; without an id it is the new chat's.
        if(p.finished===true){miniTarget=requestedConversation(p.next);miniCreateOperation=undefined;miniFallbackDraft=undefined;}
        miniClosing=false;miniHidden=true;mini.setIgnoreMouseEvents(false);
        dcomp.hidePrefix('mini');
        mini.hide();
        mini.webContents.send('pet:visibility',false);
        shape();syncCardWindow();broadcast();
        // After this reply, so the renderer does not take its own hiding for the newer state.
        setImmediate(runMiniRequest);
        return {ok:true,hidden:true};
      }
      mini.close();
      return {ok:true};
    }
    if(op==='mini-layout'){
      if(event.sender.id!==mini?.webContents.id||!mini||miniClosing)return;
      miniLastMode=typeof p?.mode==='string'?p.mode:undefined;
      miniLastHeight=typeof p?.height==='number'&&Number.isInteger(p.height)?p.height:undefined;
      const current=mini.getBounds(),next=miniBounds(miniLastMode,miniLastHeight);
      if(current.x!==next.x||current.y!==next.y||current.width!==next.width||current.height!==next.height)mini.setBounds(next);
      syncDcompFor('mini');
      return;
    }
    if(op==='context-candidates'){if(event.sender.id!==mini?.webContents.id)throw Error('Invalid sender');const generation=bridgeGeneration;const r=await request('context.candidates',{...p,cid:miniTarget});if(mini!==source||generation!==bridgeGeneration)return [];if(r.status!=='confirmed')throw Error('候選清單暫時無法讀取');return r.value;}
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
        if(result.status==='confirmed'){
         miniFallbackDraft=undefined;
         if(!target)miniTarget=cid;
        }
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
    if(op==='action'){const result=scheduler.requestAction(String(p?.id));if(result.played)broadcast();return result;}
    if(op==='fonts'){await syncFonts();return;}
    if(op==='import-character'){const pick=await dialog.showOpenDialog({title:'匯入角色 manifest',properties:['openFile'],filters:[{name:'角色 manifest',extensions:['json']}]});if(!pick.canceled){const pack=importCharacter(pick.filePaths[0]);characterCatalog.set(pack.manifest.id,pack);selectCharacter(pack);dirty('urgent');broadcast();}return;}
    if(op==='drag-start'){if(event.sender.id!==win.webContents.id||miniActive()||menuOpen||!win.isVisible()||visibility.active)return;const b=win.getBounds();if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.y<0||p.x>b.width||p.y>b.height)throw Error('Invalid drag origin');companion?.interact();pointer.arm({x:b.x+p.x,y:b.y+p.y},b);refreshPointerSampling();if(externalAction||companionActionInstance!==undefined||bubble)broadcast();return;}
    if(op==='drag-end'){
      if(event.sender.id!==win.webContents.id)return {moved:false,click:false};
      // The renderer has already released capture and may be handling the next press.
      return endDrag({released:p?.released===true,notifyRenderer:false});
    }
    if(op==='export-diagnostics'){await exportDiagnostics();return;}
    if(op==='configure')return applyConfigure(p);
    throw Error('Unsupported operation');
  });
  powerMonitor.on('lock-screen',()=>suppressWindows('lock'));
  powerMonitor.on('unlock-screen',()=>restoreWindows('lock'));
  // A process launched during an existing lock has no previous lock-screen event.
  if(isWindows&&powerMonitor.getSystemIdleState(60)==='locked')suppressWindows('lock');
  await win.loadFile(path.join(ROOT,'ui/index.html'),{query:{material:floatingMaterial}});
  void cardWin.loadFile(path.join(ROOT,'ui/index.html'),{query:{view:'card',material:cardMaterial}}).catch(()=>{setHealth('card',false,'load-failed');});
  const inbox=path.join(DATA,'inbox');fs.mkdirSync(inbox,{recursive:true});
  try{
   inboxWatcher=fs.watch(inbox,()=>scheduleIngest(30));
   inboxWatcher.on('error',()=>{inboxWatcher?.close();inboxWatcher=undefined;setHealth('inbox-watch',false,'polling-fallback');});
  }catch{setHealth('inbox-watch',false,'polling-fallback');}
  inboxPoll=setInterval(pollInbox,1500).unref();pollInbox();
  const onDisplaysChanged=()=>resizeViewport();
  screen.on('display-added',onDisplaysChanged);screen.on('display-removed',onDisplaysChanged);screen.on('display-metrics-changed',onDisplaysChanged);
  powerMonitor.on('resume',()=>{companion?.interact();constrain();shape();syncCardWindow();broadcast();});
  watchParent(()=>app.quit());
  nativeObserver=new NativeObserver({enabled:()=>bridgeTransport&&capabilities().activityRead,
   known:()=>{
    const now=Date.now();
    for(const [cid,at] of titleReads)if(now-at>=30000)titleReads.delete(cid);
    const unresolved=state.notices.slice().reverse().filter(n=>!state.settings.excluded.includes(n.cid)&&!titleReads.has(n.cid)&&(!n.target||!noticeTitle(state,n))).map(n=>n.cid);
    return observedIds(state,questions,unresolved,now,c=>unknownReads.due(c.cid,c.at,now));
   },
   read:cids=>{
    for(const cid of cids)titleReads.set(cid,Date.now());
    const cap=capabilities();
    return request('activity.inspect',{cids,includeTitles:true,includeQuestions:cap.questionAnswer,includePermissions:cap.permissionAnswer},undefined,6500);
   },accept:(items,requested)=>{
    let changed=false;
    let notified=false;
    let detailsChanged=false;
    const foreground=foregroundView.current();
    const pending=new Map(questions);
    for(const cid of requested)pending.delete(cid);
    for(const e of items){
     const c=state.conversations[e.cid];
     if(e.present&&e.noticeTarget)activityTargets.set(e.cid,e.noticeTarget.cid);
     if(c&&!state.settings.excluded.includes(e.cid)&&e.observedAt>=Math.max(c.lifecycleAt??0,c.visibleAt??0,c.nativeObservedAt??0)){
      if(e.question&&e.question.cid===e.cid&&attemptedQuestions.get(e.cid)!==e.question.id)pending.set(e.cid,e.question);
      if(!['working','thinking'].includes(e.state))detailsChanged=completedTools.delete(e.cid)||detailsChanged;
      if(e.question&&attemptedQuestions.has(e.cid)&&attemptedQuestions.get(e.cid)!==e.question.id)attemptedQuestions.delete(e.cid);
      if(e.state==='idle'||e.state==='error')attemptedQuestions.delete(e.cid);
     }
     const prior=state.notices.at(-1)?.id;
     if(!reconcileNativeActivity(state,e,foreground))continue;
     reviewDismissal(e.cid);
     changed=true;
     const notice=addedNotice(state.notices,prior);
     if(notice){notified=true;queueSystemNotice(notice);}
    }
    for(const cid of requested){
     const c=state.conversations[cid];
     if(c)unknownReads.settle(cid,c.at,Date.now(),c.state==='unknown');
    }
    const questionsChanged=questions.size!==pending.size||[...pending].some(([cid,question])=>questions.get(cid)?.id!==question.id);
    questions=pending;
    if(changed)dirty(notified?'urgent':'activity');
    if(changed||detailsChanged||questionsChanged)broadcast({updateActivity:changed});
   },health:ok=>{
    setHealth('native-activity',ok,ok?'summary-snapshot':'state-unconfirmed');
    if(ok)return;
    const hadDetails=questions.size>0||completedTools.size>0;questions.clear();completedTools.clear();
    if(markNativeUnconfirmed(state)){dirty('activity');broadcast({updateActivity:true});}
    else if(hadDetails)broadcast();
   }});nativeObserver.start();
  startBridge(event=>{
   if(quitting)return;
   if(event.kind==='activity')consumeActivity(event.value);
   else if(event.kind==='foreground'){
    const view=foregroundView.accept(event.value);
    if(view&&acknowledgeViewed(state,view.cid,view.at)){dirty('urgent');broadcast({updateActivity:true});}
    const confirmedAt=foregroundView.confirmedAt();
    if(confirmedAt!==undefined){
     for(const notice of state.notices)if(notice.at<=confirmedAt&&pendingSystemNotices.has(notice.id))showSystemNotice(notice.id);
    }
   }else if(event.kind==='health'){
    const v=event.value as any;
    let updateActivity=false;
    for(const [source,h] of Object.entries(v.sources??{}) as any){
     setHealth('bridge.'+source,h.ok,h.code);
     if(source==='inbox'&&h.ok===false){questions.clear();completedTools.clear();if(markUnconfirmed(state)){dirty('activity');updateActivity=true;}}
    }
    broadcast({updateActivity});
   }
  },connected=>{
   if(quitting)return;
   const wasConnected=bridgeTransport,wasNativeReady=nativeBridgeReady;
   bridgeTransport=connected;nativeBridgeReady=connected&&capabilities().evidence.connected===true;
   setHealth('bridge',connected,connected?'connected':'state-unconfirmed');
   setHealth('bridge-native',nativeBridgeReady,nativeBridgeReady?'ready':'unavailable');
   if(wasConnected!==connected||wasNativeReady!==nativeBridgeReady){unknownReads.reset();nativeObserver?.reset();}
   void syncFonts();
   if(!connected){
    if(wasConnected){bridgeGeneration++;for(const w of [mini,...parkedMinis.map(p=>p.window)])if(w)miniMedia.get(w)?.clear();}
    foregroundView.reset();questions.clear();completedTools.clear();if(markUnconfirmed(state))dirty('activity');
   }else if(!wasConnected)checkMiniReceipt();
   broadcast({updateActivity:true});
  },values=>{
   if(quitting)return;
   let changed=false,notified=false;
   for(const e of values){
    if(!withinTestScope(e))continue;
    const seen=alreadyApplied(state,e);
    const prior=state.notices.at(-1)?.id;
    if(reconcileActivity(state,e,foregroundView.current())){
     // A reconnect replays seen events; they say nothing new about a dismissed card.
     if(!seen)reviewDismissal(e.cid,e.turnStarted===true);
     updateActivityDetails(e);changed=true;
     const notice=addedNotice(state.notices,prior);
     if(notice){notified=true;queueSystemNotice(notice);}
    }
   }
   if(changed){expireActivity();dirty(notified?'urgent':'activity');broadcast({updateActivity:true});}
  });
  staleTimer=setInterval(()=>{if(expireActivity())broadcast({updateActivity:true});},60000).unref();
  fontTimer=setInterval(()=>{if(!quitting&&!state.settings.fontOverride&&capabilities().typefaceSync)void syncFonts();},15000).unref();
  atomic(path.join(DATA,'runtime.json'),{pid:process.pid,started:Date.now(),version:VERSION,managed:!!process.env.ANTIGRAVITY_LS_ADDRESS});diagnostic('start','electron','ready');broadcast();scheduleUiStateWrite(true);if(state.settings.visible)showMain();setImmediate(loadBuildHash);
  if(loaded.recovery)reportRecovery(loaded.recovery);
  if(resourceProfile)void profileResources(win,phase=>{state.settings.reducedMotion=phase==='reduced';scheduler.setActivity(phase==='working'?'working':'idle');if(phase==='hidden')win.hide();else win.showInactive();if(phase==='settings')openSettings();broadcast();},()=>({...resourceCounters}),()=>app.quit()).catch(error=>{console.error(error.message);app.exit(2);});
  if(windowReview)void recordCharacterWindow(win,()=>layout().pet,id=>{scheduler.playAction(id);broadcast();})
   .then(()=>app.quit()).catch(error=>{console.error(error.message);app.exit(2);});
  if(process.argv.includes('--smoke'))setTimeout(async()=>{try{const report=await win.webContents.executeJavaScript(`({title:document.title,pet:!!document.querySelector('.pet'),cards:document.querySelectorAll('.card').length,buttons:[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')),size:{w:innerWidth,h:innerHeight},text:document.body.innerText,painted:document.querySelector('canvas')?[...document.querySelector('canvas').getContext('2d').getImageData(0,0,document.querySelector('canvas').width,document.querySelector('canvas').height).data].some((x,i)=>i%4===3&&x>0):false})`);fs.writeFileSync(path.join(DATA,'overlay-preview.png'),(await win.webContents.capturePage()).toPNG());atomic(path.join(DATA,'smoke-report.json'),{...report,health,layout:layout(),versions:process.versions});openSettings();setTimeout(async()=>{try{if(settingsWin){fs.writeFileSync(path.join(DATA,'settings-preview.png'),(await settingsWin.webContents.capturePage()).toPNG());}}catch(e){console.error('Settings capture unavailable');}finally{store?.close();atomic(path.join(DATA,'runtime.json'),stopRecord());app.exit(0);}},2500);}catch(e){console.error(e);failureCode=2;atomic(path.join(DATA,'runtime.json'),stopRecord());app.exit(2);}},1800);
}
// Isolate Electron cache from the maintained user state directory.
app.setPath('userData',path.join(DATA,'electron'));
const hostPid=Number(process.env.GEMINI_PET_HOST_PID),managedLaunch=Number.isSafeInteger(hostPid)&&hostPid>0;
const hostGone=()=>{if(managedLaunch)try{process.kill(hostPid,0);}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}return false;};
if(!acquireInstanceLock(()=>app.requestSingleInstanceLock({managed:managedLaunch}),{waitMs:managedLaunch?6000:0,hostGone})){app.quit();}else{
  app.on('second-instance',(_event,_argv,_cwd,launch)=>{
   // Every sidecar host launches the pet. Only a launch by hand asks to see it.
   if((launch as {managed?:unknown}|null|undefined)?.managed===false&&win&&!win.isDestroyed())showPet();
  });app.whenReady().then(main).catch(startupFailed);
}
if(process.env.GEMINI_PET_TEST)process.on('uncaughtException',err=>{diagnostic('error','test',String(err.name||'uncaught-error').toLowerCase());console.error(err);app.exit(2);});
app.on('window-all-closed',()=>{});
app.on('before-quit',()=>{
 if(quitting)return;
 quitting=true;
 cancelExternalAction('桌寵已關閉');sourceDirPrompt?.abort();
 for(const timer of [retentionTimer,pointerTimer,inboxPoll,fontTimer,staleTimer,parentTimer])clearInterval(timer);
 clearImmediate(queuedBroadcast);
 for(const timer of [actionTimer,errorTimer,captureTimer,inboxTimer,uiStateTimer,...pendingSystemNotices.values()])clearTimeout(timer);
 pendingSystemNotices.clear();clearTimeout(bubbleTimer);dcomp.dispose();companion?.dispose();inboxWatcher?.close();nativeObserver?.close();stopBridge();
 if(app.isReady())protocol.unhandle('pet-asset');
 try{store?.close();}catch(error){console.error(error);}
 if(tray)tray.destroy();
 const runtime=path.join(DATA,'runtime.json');
 try{if(read<any>(runtime,{}).pid===process.pid)atomic(runtime,stopRecord());}catch{}
});

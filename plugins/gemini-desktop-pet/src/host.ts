/** Managed Node supervisor: owns one Electron process tree, hot-restart/update lifecycle, and optional CDP Settings Bridge. */
import {spawn,execFile,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {atomic,read,emit,DATA} from './io';
import {findAppHosts,ownsStopRecord,recordedExitCode,requestExpired,systemTool} from './host-support';

interface HotUpdateCheckResult {
 ok:boolean;
 sourceDir:string;
 installedHash:string;
 sourceHash:string;
 changedFiles:string[];
 hasChanges:boolean;
 error?:string;
}

interface HotActionResult {
 ok:boolean;
 bootId?:string;
 buildHash?:string;
 childPid?:number|null;
 changedFiles?:string[];
 pendingReceipts?:number;
 rolledBack?:boolean;
 noChanges?:boolean;
 hostRestartRequired?:boolean;
 error?:string;
}

interface ChildStart {
 ok:boolean;
 pid:number|null;
 cancelled?:boolean;
 /** Only for an updated build: it got ready and was then closed. */
 quit?:boolean;
 code?:number|null;
 signal?:NodeJS.Signals|null;
}

interface SettingsBridgeHost {
 getState():Promise<{
  ok:boolean;
  hostPid:number;
  childPid:number|null;
  running:boolean;
  restarting:boolean;
  bootId:string;
  version:string;
  buildHash:string;
  glassEngine:'dcomp'|'acrylic'|'css';
  glassPreset:string;
  avatarDataUri:string;
  pluginDir:string;
  dataDir:string;
  sourceDir:string;
  hasRollback:boolean;
  pendingReceipts:number;
  uiState:unknown;
  error?:string;
 }>;
 sendCommand(op:string,payload?:Record<string,unknown>):Promise<{ok:boolean;result?:unknown;error?:string}>;
 setSourceDir(sourceDir:string):Promise<{ok:boolean;sourceDir:string;error?:string}>;
 checkUpdate(sourceDir?:string):Promise<HotUpdateCheckResult>;
 hotRestart(options?:{force?:boolean}):Promise<HotActionResult>;
 hotUpdate(options?:{sourceDir?:string;force?:boolean}):Promise<HotActionResult>;
 rollback(options?:{force?:boolean}):Promise<HotActionResult>;
}

interface SettingsBridgeHandle {
 /** removePane also takes the settings pane out of the IDE; a plain stop keeps it for the next bridge. */
 stop(options?:{removePane?:boolean}):Promise<void>;
 reinjectAll():Promise<void>;
}

interface HotUpdaterModule {
 computeBuildHash(rootDir:string):string;
 readPluginVersion(pluginDir:string):string;
 checkUpdate(pluginDir:string,sourceDir:string):HotUpdateCheckResult;
 syncFromSource(pluginDir:string,sourceDir:string,dataDir:string):{ok:boolean;changedFiles:string[];previousHash:string;newHash:string;error?:string};
 rollbackFromBackup(pluginDir:string,dataDir:string):{ok:boolean;restoredHash?:string;filesRestored?:number;changedFiles?:string[];error?:string};
 hasRollbackBackup(dataDir:string):boolean;
 countPendingReceipts(dataDir:string):number;
 /** Both absent when an older build was just restored under this host. */
 needsHostRestart?(changedFiles:readonly string[]):boolean;
 sourceDirPolicyError?(sourceDir:string):string;
 readUpdaterPrefs(dataDir:string):{sourceDir:string};
 writeUpdaterPrefs(dataDir:string,prefs:{sourceDir:string}):{sourceDir:string};
}

interface SettingsBridgeModule {
 startSettingsBridge(host:SettingsBridgeHost):SettingsBridgeHandle;
}

/** A cold start on a busy machine is slow, and running out of time rolls back a healthy update. The settings tab waits 90 s for the whole update. */
const UPDATE_READY_MS=45000;
const SOURCE_DIR_CONFIRM_MS=60000;
const root=path.resolve(__dirname,'..');
const install=read<any>(path.join(DATA,'v2-install.json'),{});
const exe=process.env.GEMINI_PET_ELECTRON||path.join(install.runtime||'','electron/electron.exe');
const managedParent=process.platform==='win32'&&process.env.ANTIGRAVITY_LS_ADDRESS?process.ppid:undefined;
function parentGone(pid:number){try{process.kill(pid,0);return false;}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}}
if(managedParent&&parentGone(managedParent))process.exit(0);

const smoke=process.argv.includes('--smoke');
if(smoke&&!process.env.GEMINI_PET_TEST)throw Error('冒煙測試必須使用隔離測試環境');

let appHosts:number[]=[];
let bootSeq=0;
const nextBootId=()=>`boot-${++bootSeq}-${randomUUID().slice(0,6)}`;
let bootId=nextBootId();
let child:ChildProcess|undefined;
let childStartedAt=Date.now();
let ending=false;
let exiting=false;
let restarting=false;
let exitCode=0;
let updaterMod:HotUpdaterModule|undefined;
let bridgeHandle:SettingsBridgeHandle|undefined;
let bridgeClosing:Promise<void>|undefined;
/** While a failed update awaits its rollback, leaving waits for performHotCycle. */
let rollingBack=false;
let exitDeferred=false;
let confirmingSourceDir=false;
let reloadBridgeTimer:NodeJS.Timeout|undefined;
let hostControlWatcher:fs.FSWatcher|undefined;
let hostControlBusy=false;
let lastHotCycleAt=0;
let quitRequestedPid:number|undefined;
let registeredPid:number|undefined;
let installedStatus:{buildHash:string;hasRollback:boolean;at:number}|undefined;
const hostControlDir=path.join(DATA,'host-control');
const hostControlResultsDir=path.join(DATA,'host-control-results');
let cachedAvatar:{file:string;mtimeMs:number;uri:string}|undefined;

function readAvatarDataUri():string{
 for(const rel of ['assets/app-avatar-64.png','assets/app-avatar.png']){
  const abs=path.join(root,rel);
  try{
   const stat=fs.statSync(abs);
   if(cachedAvatar&&cachedAvatar.file===abs&&cachedAvatar.mtimeMs===stat.mtimeMs)return cachedAvatar.uri;
   const uri='data:image/png;base64,'+fs.readFileSync(abs).toString('base64');
   cachedAvatar={file:abs,mtimeMs:stat.mtimeMs,uri};
   return uri;
  }catch{}
 }
 return '';
}

function detectHostGlassEngine(uiState:any):'dcomp'|'acrylic'|'css'{
 if(uiState?.glassEngine==='dcomp'||uiState?.glassEngine==='acrylic'||uiState?.glassEngine==='css'){
  return uiState.glassEngine;
 }
 if(process.platform!=='win32')return 'css';
 const build=Number(os.release().split('.')[2]);
 if(build>=22000&&process.env.GEMINI_PET_DISABLE_DCOMP!=='1'&&fs.existsSync(path.join(root,'platform/win/dcomp-underlay.exe'))){
  return 'dcomp';
 }
 return build>=22621?'acrylic':'css';
}

function delay(ms:number){return new Promise<void>(resolve=>setTimeout(resolve,ms).unref());}

function loadModuleFresh<T>(distFile:string):T|undefined{
 const abs=path.join(__dirname,distFile);
 if(!fs.existsSync(abs))return undefined;
 try{
  const resolved=require.resolve(abs);
  delete require.cache[resolved];
  return require(resolved) as T;
 }catch{
  return undefined;
 }
}

function getHotUpdater(fresh=false):HotUpdaterModule|undefined{
 if(fresh||!updaterMod)updaterMod=loadModuleFresh<HotUpdaterModule>('hot-updater.js');
 return updaterMod;
}

function isChildAlive(proc=child):boolean{
 return !!proc&&proc.exitCode===null&&proc.signalCode===null&&!!proc.pid;
}

function spawnChild():ChildProcess{
 childStartedAt=Date.now();
 // Windows reuses pids, so nothing noted about an earlier child may apply to this one.
 quitRequestedPid=undefined;registeredPid=undefined;
 const proc=spawn(exe,[path.join(root,'dist/main.js'),...(smoke?['--smoke']:[])],{
  windowsHide:true,
  stdio:'inherit',
  env:{...process.env,GEMINI_PET_HOST_PID:String(process.pid),GEMINI_PET_BOOT_ID:bootId},
 });
 child=proc;
 proc.once('error',()=>{
  if(restarting||proc!==child)return;
  stop(1);
 });
 proc.once('exit',(code,signal)=>{
  if(restarting||proc!==child)return;
  if(!ending&&quitRequestedPid===proc.pid){
   // A hot cycle gave up on this child and it left late: no person closed the pet.
   restarting=true;
   void recoverChild();
   return;
  }
  exitHost(ending?exitCode:stopRecordCode()??code??(signal?1:0));
 });
 return proc;
}

/** Electron may not pass on the failure code the pet asked for, so a nonzero recorded code wins. */
function stopRecordCode():number|undefined{
 const runtime=read<any>(path.join(DATA,'runtime.json'),{});
 return ownsStopRecord(runtime,{pid:child?.pid,startedAt:childStartedAt,registered:registeredPid===child?.pid})?recordedExitCode(runtime)||undefined:undefined;
}

function requestQuit(pid:number){
 if(quitRequestedPid===pid)return;
 try{emit({event:'quit',pid,hostPid:process.pid,at:Date.now()});quitRequestedPid=pid;}catch{/* The bounded fallback still retires the child. */}
}

function ownerGone():boolean{
 // Match Bridge's managed-lifetime rule. Another Desktop instance can outlive this sidecar.
 return managedParent?parentGone(managedParent):appHosts.length>0&&appHosts.every(parentGone);
}

function shuttingDown():boolean{
 if(!ending&&ownerGone())stop();
 return ending;
}

/** The host ends for good, so nobody is left to answer the settings tab: take it out of Antigravity too. */
function closeBridge():Promise<void>|undefined{
 const active=bridgeHandle;
 bridgeHandle=undefined;
 if(active)bridgeClosing=active.stop({removePane:true}).catch(()=>{});
 return bridgeClosing;
}

function exitHost(code:number){
 if(exiting)return;
 if(rollingBack){exitDeferred=true;return;}
 exiting=true;
 clearInterval(monitorTimer);
 if(reloadBridgeTimer){clearTimeout(reloadBridgeTimer);reloadBridgeTimer=undefined;}
 try{hostControlWatcher?.close();}catch{}
 hostControlWatcher=undefined;
 const closing=closeBridge();
 if(!closing){process.exit(code);return;}
 const forceExit=setTimeout(()=>process.exit(code),500);
 void closing.finally(()=>{
  clearTimeout(forceExit);
  process.exit(code);
 });
}

function stop(code=0){
 if(ending)return;
 ending=true;exitCode=code;
 clearInterval(monitorTimer);
 if(reloadBridgeTimer){clearTimeout(reloadBridgeTimer);reloadBridgeTimer=undefined;}
 try{hostControlWatcher?.close();}catch{}
 hostControlWatcher=undefined;
 void closeBridge();
 const current=child;
 if(!current?.pid||!isChildAlive(current)){exitHost(code);return;}
 requestQuit(current.pid);
 setTimeout(()=>{
  if(!isChildAlive(current)){exitHost(code);return;}
  if(process.platform==='win32')execFile(systemTool('taskkill.exe'),['/PID',String(current.pid),'/T','/F'],{windowsHide:true,timeout:3000},()=>exitHost(code));
  else{try{current.kill('SIGTERM');}catch{}setTimeout(()=>exitHost(code),500);}
 },3500);
}

async function retireChild(proc:ChildProcess|undefined):Promise<void>{
 if(!proc||!proc.pid||!isChildAlive(proc))return;
 const pid=proc.pid;
 const exited=new Promise<void>(resolve=>{
  let settled=false;
  const done=()=>{if(!settled){settled=true;resolve();}};
  proc.once('exit',done);
  proc.once('error',done);
 });
 requestQuit(pid);
 await Promise.race([exited,delay(3500)]);
 if(isChildAlive(proc)){
  await new Promise<void>(resolve=>{
   if(process.platform==='win32'){
    execFile(systemTool('taskkill.exe'),['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:3000},()=>resolve());
   }else{
    try{proc.kill('SIGTERM');}catch{}
    setTimeout(resolve,500).unref();
   }
  });
  await Promise.race([exited,delay(1500)]);
 }
 // Give Windows/Electron a brief window to release app.requestSingleInstanceLock().
 await delay(250);
}

/** The updated child got ready and quit again before it was seen: a person closed it, which says nothing against the new version. */
function quitWhenReady(pid:number|undefined):boolean{
 const runtime=read<any>(path.join(DATA,'runtime.json'),{});
 return runtime?.pid===null&&runtime.stopped>=childStartedAt&&(runtime.stoppedPid===undefined||runtime.stoppedPid===pid)&&recordedExitCode(runtime)===0;
}

/**
 * The pet writes runtime.json at the end of its start. requireReady is for a freshly updated build, where nothing less
 * counts: a process that is merely alive may be showing a startup error dialog, and only this check triggers the rollback.
 */
async function spawnAndVerifyChild(requireReady=false):Promise<ChildStart>{
 if(shuttingDown())return {ok:false,pid:null,cancelled:true};
 const proc=spawnChild();
 let earlyExit:{code:number|null;signal:NodeJS.Signals|null}|undefined;
 let spawnErr=false;
 const onExit=(code:number|null,signal:NodeJS.Signals|null)=>{earlyExit={code,signal};};
 const onErr=()=>{spawnErr=true;};
 proc.once('exit',onExit);
 proc.once('error',onErr);
 const deadline=Date.now()+(requireReady?UPDATE_READY_MS:3000);
 try{
  while(Date.now()<deadline){
   if(shuttingDown())return {ok:false,pid:null,cancelled:true};
   if(spawnErr)return {ok:false,pid:null,code:1};
   if(requireReady&&quitWhenReady(proc.pid))return {ok:false,pid:null,quit:true};
   if(earlyExit)return {ok:false,pid:null,code:earlyExit.code,signal:earlyExit.signal};
   const elapsed=Date.now()-childStartedAt;
   if(elapsed>=1200&&proc.pid){
    const runtime=read<any>(path.join(DATA,'runtime.json'),{});
    if(runtime?.pid===proc.pid&&Number(runtime.started)>=childStartedAt-1000){
     registeredPid=proc.pid;
     return {ok:true,pid:proc.pid};
    }
    if(!requireReady&&elapsed>=2200&&isChildAlive(proc)){
     return {ok:true,pid:proc.pid};
    }
   }
   await delay(80);
  }
  if(shuttingDown())return {ok:false,pid:null,cancelled:true};
  if(!requireReady&&!earlyExit&&!spawnErr&&isChildAlive(proc)&&proc.pid){
   return {ok:true,pid:proc.pid};
  }
  return {ok:false,pid:null,code:earlyExit?.code??1,signal:earlyExit?.signal??null};
 }finally{
  proc.removeListener('exit',onExit);
  proc.removeListener('error',onErr);
 }
}

async function respawnChild(requireReady=false):Promise<ChildStart>{
 bootId=nextBootId();
 try{return await spawnAndVerifyChild(requireReady);}
 catch{return {ok:false,pid:null,code:1};}
}

/** Runs after the caller got its answer; restarting stays true so the monitor cannot read the gap as a user quit. */
async function recoverChild():Promise<void>{
 for(const wait of [500,1000,2000]){
  await delay(wait);
  if(shuttingDown()||isChildAlive())break;
  if((await respawnChild()).ok)break;
 }
 restarting=false;
 if(ending){if(!isChildAlive())exitHost(exitCode);}
 else if(isChildAlive())scheduleBridgeReload();
 else stop(1);
}

function readUiStateFallback(version:string){
 const uiState=read<any>(path.join(DATA,'ui-state.json'),null);
 if(uiState&&typeof uiState==='object')return uiState;
 const savedState=read<any>(path.join(DATA,'state.json'),null);
 const glassPrefs=read<any>(path.join(DATA,'glass-prefs.json'),null);
 if(!savedState?.settings)return null;
 return {
  version,
  pid:isChildAlive()?child!.pid??null:null,
  settings:savedState.settings,
  glassTransparency:typeof glassPrefs?.glassTransparency==='number'&&typeof glassPrefs?.glassPreset==='string'?glassPrefs.glassTransparency:35,
  glassPreset:typeof glassPrefs?.glassPreset==='string'?glassPrefs.glassPreset:'classic',
  compactBar:Boolean(savedState.settings.mini),
  visible:Boolean(savedState.settings.visible),
  characters:[],
  characterActions:[],
  health:{},
  capabilities:{},
  companionEnabled:false,
  updatedAt:0,
 };
}

function shouldRunCdpBridge():boolean{
 if(smoke)return false;
 if(process.env.GEMINI_PET_DISABLE_CDP_BRIDGE==='1')return false;
 if(process.env.GEMINI_PET_TEST_MODE==='1')return false;
 if(process.env.GEMINI_PET_TEST&&!process.env.GEMINI_PET_CDP_PORT_FILE)return false;
 return true;
}

async function startOrReloadBridge():Promise<void>{
 if(ending||!shouldRunCdpBridge())return;
 const previous=bridgeHandle;
 bridgeHandle=undefined;
 if(previous){
  try{await previous.stop();}catch{}
  if(ending)return;
 }
 if(ending)return;
 const mod=loadModuleFresh<SettingsBridgeModule>('cdp-settings-bridge.js');
 if(!mod||typeof mod.startSettingsBridge!=='function')return;
 try{
  bridgeHandle=mod.startSettingsBridge({...settingsHost,setSourceDir:setSourceDirFromPage});
 }catch{}
}

function scheduleBridgeReload(){
 if(!shouldRunCdpBridge()||ending)return;
 if(reloadBridgeTimer)clearTimeout(reloadBridgeTimer);
 reloadBridgeTimer=setTimeout(()=>{
  reloadBridgeTimer=undefined;
  if(!ending&&!restarting)void startOrReloadBridge();
 },120);
 reloadBridgeTimer.unref();
}

async function performHotCycle(mode:'restart'|'update'|'rollback',options?:{sourceDir?:string;force?:boolean}):Promise<HotActionResult>{
 if(ending)return {ok:false,error:'桌寵主管正在關閉'};
 if(restarting)return {ok:false,error:'已有熱重啟或更新正在進行，請稍候'};
 const updater=getHotUpdater(true);
 if(!updater)return {ok:false,error:'找不到熱更新模組 hot-updater.js'};
 const pendingReceipts=updater.countPendingReceipts(DATA);
 if(pendingReceipts>0&&options?.force!==true){
  return {ok:false,pendingReceipts,error:'尚有進行中的傳送請求，請稍候或選擇強制重啟'};
 }
 let sourceDir='';
 if(mode==='update'){
  sourceDir=(typeof options?.sourceDir==='string'&&options.sourceDir.trim())?options.sourceDir.trim():updater.readUpdaterPrefs(DATA).sourceDir;
  const check=updater.checkUpdate(root,sourceDir);
  if(!check.ok)return {ok:false,error:check.error};
  if(path.resolve(root).toLowerCase()===path.resolve(check.sourceDir).toLowerCase()){
   return {ok:false,error:'來源目錄與目前安裝目錄相同，請直接使用「熱重啟桌寵」'};
  }
  if(!check.hasChanges&&isChildAlive()){
   return {ok:true,noChanges:true,changedFiles:[],bootId,buildHash:check.installedHash,childPid:child!.pid??null};
  }
 }
 if(mode==='rollback'&&!updater.hasRollbackBackup(DATA)){
  return {ok:false,error:'找不到可供回退的上一版備份'};
 }

 restarting=true;
 // delay() does not hold the process, and stop() ends the monitor: without this a shutdown could end the host before a rollback.
 const holdProcess=setInterval(()=>{},1000);
 let changedFiles:string[]|undefined,restoredFiles:string[]|undefined,userQuit=false;
 try{
  await retireChild(child);
  if(shuttingDown())return {ok:false,error:'桌寵主管正在關閉'};
  // Never sync under or launch beside a pet that is still running.
  if(isChildAlive())return {ok:false,childPid:child!.pid??null,error:'桌寵沒有結束，未執行熱重啟或更新，請稍後再試'};
  if(mode==='update'){
   const synced=updater.syncFromSource(root,sourceDir,DATA);
   if(!synced.ok){
    await respawnChild();
    // Undoing the second sync away from an old build restores that whole build, including its bridge.
    if(synced.newHash!==synced.previousHash)scheduleBridgeReload();
    return {ok:false,error:synced.error};
   }
   changedFiles=synced.changedFiles;
  }else if(mode==='rollback'){
   const restored=updater.rollbackFromBackup(root,DATA);
   if(!restored.ok){
    await respawnChild();
    return {ok:false,error:restored.error};
   }
   restoredFiles=restored.changedFiles;
  }

  // Without copied files there is no new backup, so an automatic rollback would restore some older version.
  const updated=mode==='update'&&!!changedFiles?.length;
  const started=await respawnChild(updated);
  if(started.cancelled)return {ok:false,error:updated?'桌寵主管正在關閉；新版檔案已安裝，但尚未確認能正常啟動':'桌寵主管正在關閉'};
  if(started.quit){userQuit=true;return {ok:false,error:'桌寵在更新完成後已結束'};}
  if(!started.ok){
   if(updated){
    rollingBack=true;
    if(isChildAlive())await retireChild(child);
    if(isChildAlive())return {ok:false,rolledBack:false,childPid:child!.pid??null,error:'新版桌寵啟動異常且無法結束，尚未回退；請結束桌寵後使用「回退上一版」'};
    const rb=updater.rollbackFromBackup(root,DATA);
    await delay(250);
    const recovered=await respawnChild();
    const freshUpdater=getHotUpdater(true);
    scheduleBridgeReload();
    return {
     ok:false,
     rolledBack:rb.ok,
     bootId,
     buildHash:freshUpdater?.computeBuildHash(root)??'',
     childPid:recovered.ok?recovered.pid:null,
     error:rb.ok?'新版桌寵啟動異常，已自動回退至上一版':`新版桌寵啟動異常，自動回退失敗：${rb.error??'原因不明'}`,
    };
   }
   return {ok:false,childPid:null,error:`桌寵啟動失敗（退出碼 ${started.code??'unknown'}），正在自動重試`};
  }

  const freshUpdater=getHotUpdater(true);
  const buildHash=freshUpdater?.computeBuildHash(root)??'';
  // Defer CDP bridge reload slightly so the active WebSocket delivers this RPC response first.
  scheduleBridgeReload();
  return {
   ok:true,
   bootId,
   buildHash,
   childPid:started.pid,
   ...(changedFiles?{changedFiles}:{}),
   ...(mode==='rollback'?{rolledBack:true}:{}),
   ...(updater.needsHostRestart?.(changedFiles??restoredFiles??[])?{hostRestartRequired:true}:{}),
  };
 }catch(error){
  if(!shuttingDown()&&!isChildAlive())await respawnChild();
  return {ok:false,error:(error as Error).message};
 }finally{
  lastHotCycleAt=Date.now();
  installedStatus=undefined;
  clearInterval(holdProcess);
  rollingBack=false;
  // The delay lets the caller read its answer before the host leaves, as after any other quit.
  if(userQuit){restarting=false;setTimeout(()=>stop(),400);}
  else if(!ending&&!isChildAlive())void recoverChild();
  else{
   restarting=false;
   // The exit event was ignored while restarting.
   if(ending&&(exitDeferred||!isChildAlive()))exitHost(exitCode);
  }
 }
}

function readInstalledStatus(updater:HotUpdaterModule){
 // The age limit lets files changed outside this host show up.
 if(!installedStatus||Date.now()-installedStatus.at>60000){
  installedStatus={buildHash:updater.computeBuildHash(root),hasRollback:updater.hasRollbackBackup(DATA),at:Date.now()};
 }
 return installedStatus;
}

async function waitForResult(id:string,timeoutMs:number,expected=()=>true):Promise<any>{
 const file=path.join(DATA,'command-results',`${id}.json`);
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline&&expected()){
  if(fs.existsSync(file)){
   const outcome=read<any>(file,null);
   if(outcome&&typeof outcome==='object'){
    try{fs.unlinkSync(file);}catch{}
    return outcome;
   }
  }
  await delay(30);
 }
}

const sameDir=(a:string,b:string)=>a===b||!!a&&!!b&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();

/** The IDE page also runs code this plugin does not control, so only a person at the pet's own dialog may change what gets installed. */
async function setSourceDirFromPage(sourceDir:string):Promise<{ok:boolean;sourceDir:string;error?:string}>{
 const next=typeof sourceDir==='string'?sourceDir.trim():'';
 const refuse=(error:string)=>({ok:false,sourceDir:next,error});
 const updater=getHotUpdater();
 const changed=!!updater&&!sameDir(next,updater.readUpdaterPrefs(DATA).sourceDir);
 // An older build restored under this host never answers the confirmation, and has no path policy to apply first.
 if(changed&&typeof updater.sourceDirPolicyError!=='function')return refuse('目前的桌寵版本無法確認這項變更，請在桌寵的設定視窗設定來源目錄，或重新啟動 Antigravity');
 const problem=sourceDirProblem(next);
 if(problem)return refuse(problem);
 if(changed){
  if(confirmingSourceDir)return refuse('已有來源目錄等待確認，請先處理桌寵的確認視窗');
  const proc=child;
  const available=()=>!ending&&!restarting&&proc===child&&isChildAlive(proc);
  if(!available())return refuse('桌寵未啟動，無法確認，來源目錄未變更');
  confirmingSourceDir=true;
  try{
   const id=randomUUID(),at=Date.now();
   // An event, not an op: pages can send ops through sendCommand.
   emit({event:'confirm-source-dir',id,pid:proc!.pid,hostPid:process.pid,at,expires:at+SOURCE_DIR_CONFIRM_MS,sourceDir:next});
   const outcome=await waitForResult(id,SOURCE_DIR_CONFIRM_MS+2000,available);
   if(!outcome?.ok)return refuse('沒有完成確認，來源目錄未變更');
   if(outcome.result?.accepted!==true)return refuse('已取消，來源目錄未變更');
  }catch{return refuse('無法開啟確認視窗，來源目錄未變更');}
  finally{confirmingSourceDir=false;}
 }
 return settingsHost.setSourceDir(next);
}

function sourceDirProblem(dir:string):string{
 if(!dir)return '';
 const denied=getHotUpdater()?.sourceDirPolicyError?.(dir);
 if(denied)return denied;
 try{return fs.statSync(dir).isDirectory()?'':'來源路徑不是有效目錄';}
 catch{return '來源目錄不存在';}
}

const settingsHost:SettingsBridgeHost={
 async getState(){
  const updater=getHotUpdater();
  const version=updater?updater.readPluginVersion(root):String(read<any>(path.join(root,'plugin.json'),{}).version??'0.0.0');
  const {buildHash,hasRollback}=updater?readInstalledStatus(updater):{buildHash:'',hasRollback:false};
  const sourceDir=updater?updater.readUpdaterPrefs(DATA).sourceDir:'';
  const pendingReceipts=updater?updater.countPendingReceipts(DATA):0;
  const running=isChildAlive();
  const uiState=readUiStateFallback(version);
  return {
   ok:true,
   hostPid:process.pid,
   childPid:running?child!.pid??null:null,
   running,
   restarting,
   bootId,
   version,
   buildHash,
   glassEngine:detectHostGlassEngine(uiState),
   glassPreset:typeof uiState?.glassPreset==='string'?uiState.glassPreset:'classic',
   avatarDataUri:readAvatarDataUri(),
   pluginDir:root,
   dataDir:DATA,
   sourceDir,
   hasRollback,
   pendingReceipts,
   uiState,
  };
 },
 async sendCommand(op:string,payload?:Record<string,unknown>){
  if(ending)return {ok:false,error:'桌寵主管正在關閉'};
  if(restarting)return {ok:false,error:'桌寵正在熱重啟中，請稍候'};
  if(!isChildAlive())return {ok:false,error:'桌寵目前未啟動，請先點擊「熱重啟桌寵」'};
  if(typeof op!=='string'||!op.trim())return {ok:false,error:'無效的指令名稱'};
  const id=randomUUID();
  // Known by name, so that a slow answer can be told apart from a request nobody took.
  const requestPath=path.join(DATA,'inbox',`${id}.json`);
  try{atomic(requestPath,{id,op:op.trim(),payload:payload??{},at:Date.now()});}
  catch(error){return {ok:false,error:`寫入指令失敗：${(error as Error).message}`};}
  const timeoutMs=op==='export-diagnostics'?30000:4000;
  const outcome=await waitForResult(id,timeoutMs);
  if(outcome)return {ok:Boolean(outcome.ok),result:outcome.result,error:typeof outcome.error==='string'?outcome.error:undefined};
  // The pet took the request and answers once the user is done with its save dialog, however long that takes.
  if(op==='export-diagnostics'&&isChildAlive()&&!fs.existsSync(requestPath))return {ok:true};
  return {ok:false,error:`等待桌寵回應逾時（${timeoutMs/1000} 秒）`};
 },
 async setSourceDir(sourceDir:string){
  const updater=getHotUpdater();
  if(!updater)return {ok:false,sourceDir:'',error:'找不到熱更新模組'};
  const trimmed=typeof sourceDir==='string'?sourceDir.trim():'';
  const problem=sourceDirProblem(trimmed);
  if(problem)return {ok:false,sourceDir:trimmed,error:problem};
  const saved=updater.writeUpdaterPrefs(DATA,{sourceDir:trimmed});
  return {ok:true,sourceDir:saved.sourceDir};
 },
 async checkUpdate(sourceDir?:string){
  const updater=getHotUpdater(true);
  if(!updater)return {ok:false,sourceDir:'',installedHash:'',sourceHash:'',changedFiles:[],hasChanges:false,error:'找不到熱更新模組'};
  const target=(typeof sourceDir==='string'&&sourceDir.trim())?sourceDir.trim():updater.readUpdaterPrefs(DATA).sourceDir;
  const check=updater.checkUpdate(root,target);
  if(installedStatus&&check.installedHash!==installedStatus.buildHash)installedStatus=undefined;
  return check;
 },
 async hotRestart(options?:{force?:boolean}){
  return performHotCycle('restart',options);
 },
 async hotUpdate(options?:{sourceDir?:string;force?:boolean}){
  return performHotCycle('update',options);
 },
 async rollback(options?:{force?:boolean}){
  return performHotCycle('rollback',options);
 },
};

function pruneHostControlResults(now=Date.now()){
 try{
  if(!fs.existsSync(hostControlResultsDir))return;
  for(const name of fs.readdirSync(hostControlResultsDir)){
   if(!name.endsWith('.json'))continue;
   const file=path.join(hostControlResultsDir,name);
   try{if(now-fs.statSync(file).mtimeMs>5*60*1000)fs.unlinkSync(file);}catch{}
  }
 }catch{}
}

function hostControlRequests():string[]{
 try{return fs.readdirSync(hostControlDir).filter(n=>n.endsWith('.json')).slice(0,20);}
 catch{return [];}
}

async function pollHostControl(){
 if(ending||hostControlBusy||!getHotUpdater())return;
 const names=hostControlRequests();
 if(!names.length)return;
 hostControlBusy=true;
 let handled=false;
 try{
  for(const name of names){
   if(ending)return;
   const file=path.join(hostControlDir,name);
   const req=read<any>(file,null);
   try{fs.unlinkSync(file);}catch{continue;}
   handled=true;
   if(!req||typeof req!=='object')continue;
   const id=typeof req.id==='string'&&/^[a-zA-Z0-9._-]{1,100}$/.test(req.id)?req.id:undefined;
   const action=typeof req.action==='string'?req.action:'';
   const p=req.payload&&typeof req.payload==='object'?req.payload:{};
   let res:any;
   try{
    if(requestExpired(req.at))res={ok:false,code:'request-expired',error:'主管指令已逾時，未執行，請重新操作'};
    else if(['hot-restart','hot-update','rollback'].includes(action)&&req.at<=lastHotCycleAt)res={ok:false,code:'request-superseded',error:'另一個熱重啟或更新剛完成，未重複執行'};
    else if(action==='host-status')res=await settingsHost.getState();
    else if(action==='check-update')res=await settingsHost.checkUpdate(typeof p.sourceDir==='string'?p.sourceDir:undefined);
    else if(action==='set-source-dir')res=await settingsHost.setSourceDir(typeof p.sourceDir==='string'?p.sourceDir:'');
    else if(action==='hot-restart')res=await settingsHost.hotRestart({force:p.force===true});
    else if(action==='hot-update')res=await settingsHost.hotUpdate({sourceDir:typeof p.sourceDir==='string'?p.sourceDir:undefined,force:p.force===true});
    else if(action==='rollback')res=await settingsHost.rollback({force:p.force===true});
    else res={ok:false,error:`不支援的主管指令：${action}`};
   }catch(err){
    res={ok:false,error:(err as Error).message};
   }
   if(id){
    try{atomic(path.join(hostControlResultsDir,`${id}.json`),{id,...res,at:Date.now()});}catch{}
    pruneHostControlResults();
   }
  }
 }finally{
  hostControlBusy=false;
 }
 // A watcher event that arrives while busy is dropped, so look once more after any progress.
 if(handled)void pollHostControl();
}

function startHostControlWatcher(){
 if(!getHotUpdater())return;
 try{
  fs.mkdirSync(hostControlDir,{recursive:true});
  hostControlWatcher=fs.watch(hostControlDir,()=>{void pollHostControl();});
  hostControlWatcher.on('error',()=>{try{hostControlWatcher?.close();}catch{}hostControlWatcher=undefined;});
 }catch{}
 pruneHostControlResults();
}

spawnChild();

if(!managedParent&&process.platform==='win32')appHosts=findAppHosts();

let monitorTick=0;
const monitorTimer=setInterval(()=>{
 if(shuttingDown())return;
 // While the watcher delivers requests and 'exit' reports the child, the file checks are only a backstop.
 if(hostControlWatcher&&++monitorTick%5)return;
 void pollHostControl();
 if(restarting)return;
 const runtime=read<any>(path.join(DATA,'runtime.json'),{});
 if(child?.pid&&runtime?.pid===child.pid)registeredPid=child.pid;
 else if(quitRequestedPid!==child?.pid&&ownsStopRecord(runtime,{pid:child?.pid,startedAt:childStartedAt,registered:registeredPid===child?.pid}))stop(recordedExitCode(runtime));
},400);

startHostControlWatcher();
void startOrReloadBridge();

process.on('SIGTERM',()=>stop());
process.on('SIGINT',()=>stop());

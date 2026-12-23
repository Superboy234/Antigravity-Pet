/** Managed Node supervisor: owns one Electron process tree, hot-restart/update lifecycle, and optional CDP Settings Bridge. */
import {spawn,execFile,execFileSync,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {atomic,read,emit,DATA} from './io';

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
 error?:string;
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
 stop(options?:{removePane?:boolean}):Promise<void>;
 reinjectAll():Promise<void>;
}

interface HotUpdaterModule {
 computeBuildHash(rootDir:string):string;
 readPluginVersion(pluginDir:string):string;
 checkUpdate(pluginDir:string,sourceDir:string):HotUpdateCheckResult;
 syncFromSource(pluginDir:string,sourceDir:string,dataDir:string):{ok:boolean;changedFiles:string[];previousHash:string;newHash:string;error?:string};
 rollbackFromBackup(pluginDir:string,dataDir:string):{ok:boolean;restoredHash?:string;filesRestored?:number;error?:string};
 hasRollbackBackup(dataDir:string):boolean;
 countPendingReceipts(dataDir:string):number;
 readUpdaterPrefs(dataDir:string):{sourceDir:string};
 writeUpdaterPrefs(dataDir:string,prefs:{sourceDir:string}):{sourceDir:string};
}

interface SettingsBridgeModule {
 startSettingsBridge(host:SettingsBridgeHost):SettingsBridgeHandle;
}

const root=path.resolve(__dirname,'..');
const install=read<any>(path.join(DATA,'v2-install.json'),{});
const exe=process.env.GEMINI_PET_ELECTRON||path.join(install.runtime||'','electron/electron.exe');
const managedParent=process.platform==='win32'&&process.env.ANTIGRAVITY_LS_ADDRESS?process.ppid:undefined;
function parentGone(pid:number){try{process.kill(pid,0);return false;}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}}
if(managedParent&&parentGone(managedParent))process.exit(0);

const smoke=process.argv.includes('--smoke');
if(smoke&&!process.env.GEMINI_PET_TEST)throw Error('冒煙測試必須使用隔離測試環境');

/** A start takes seconds. One this long hangs, even on a slow machine. The settings tab waits 90 s for the whole update. */
const UPDATE_READY_MS=45000;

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
let reloadBridgeTimer:NodeJS.Timeout|undefined;
let hostControlWatcher:fs.FSWatcher|undefined;
let hostControlBusy=false;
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
  exitHost(ending?exitCode:code??(signal?1:0));
 });
 return proc;
}

/** The host ends for good, so nobody is left to answer the settings tab: take it out of Antigravity too. */
function closeBridge(){
 const active=bridgeHandle;
 bridgeHandle=undefined;
 if(active)bridgeClosing=active.stop({removePane:true}).catch(()=>{});
 return bridgeClosing;
}

function exitHost(code:number){
 if(exiting)return;
 exiting=true;
 clearInterval(monitorTimer);
 if(reloadBridgeTimer){clearTimeout(reloadBridgeTimer);reloadBridgeTimer=undefined;}
 try{hostControlWatcher?.close();}catch{}
 hostControlWatcher=undefined;
 const closing=closeBridge();
 if(!closing){process.exit(code);return;}
 const forceExit=setTimeout(()=>process.exit(code),500);
 forceExit.unref();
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
 const pid=current.pid;
 try{emit({event:'quit',pid,hostPid:process.pid,at:Date.now()});}catch{/* The bounded fallback still retires the child. */}
 setTimeout(()=>{
  if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:3000},()=>exitHost(code));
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
 try{emit({event:'quit',pid,hostPid:process.pid,at:Date.now()});}catch{}
 await Promise.race([exited,delay(3500)]);
 if(isChildAlive(proc)){
  await new Promise<void>(resolve=>{
   if(process.platform==='win32'){
    execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:3000},()=>resolve());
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

/** The current child got ready and has quit since, normally because the user closed it: the pet notes that in runtime.json. */
function quitWhenReady(){
 const runtime=read<any>(path.join(DATA,'runtime.json'),{});
 return runtime?.pid===null&&runtime.stopped>=childStartedAt;
}

/**
 * The pet writes runtime.json at the end of its start. After an update (mustReport) nothing less counts, because the
 * previous version is only restored from here. Otherwise there is nothing to fall back to: a pet that lives is kept.
 */
async function spawnAndVerifyChild(mustReport=false):Promise<{ok:boolean;pid:number|null;code?:number|null;signal?:NodeJS.Signals|null;quit?:boolean}>{
 const proc=spawnChild();
 let earlyExit:{code:number|null;signal:NodeJS.Signals|null}|undefined;
 let spawnErr=false;
 const onExit=(code:number|null,signal:NodeJS.Signals|null)=>{earlyExit={code,signal};};
 const onErr=()=>{spawnErr=true;};
 proc.once('exit',onExit);
 proc.once('error',onErr);
 const deadline=Date.now()+(mustReport?UPDATE_READY_MS:3000);
 try{
  while(Date.now()<deadline){
   if(ending)return {ok:false,pid:null};
   if(spawnErr)return {ok:false,pid:null,code:1};
   if(mustReport&&quitWhenReady())return {ok:false,pid:null,quit:true};
   if(earlyExit)return {ok:false,pid:null,code:earlyExit.code,signal:earlyExit.signal};
   const elapsed=Date.now()-childStartedAt;
   if(elapsed>=1200&&proc.pid){
    const runtime=read<any>(path.join(DATA,'runtime.json'),{});
    if(runtime?.pid===proc.pid&&Number(runtime.started)>=childStartedAt-1000){
     return {ok:true,pid:proc.pid};
    }
    if(!mustReport&&elapsed>=2200&&isChildAlive(proc)){
     return {ok:true,pid:proc.pid};
    }
   }
   await delay(80);
  }
  if(!mustReport&&!earlyExit&&!spawnErr&&isChildAlive(proc)&&proc.pid){
   return {ok:true,pid:proc.pid};
  }
  return {ok:false,pid:null,code:earlyExit?.code??1,signal:earlyExit?.signal??null};
 }finally{
  proc.removeListener('exit',onExit);
  proc.removeListener('error',onErr);
 }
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
 }
 if(ending)return;
 const mod=loadModuleFresh<SettingsBridgeModule>('cdp-settings-bridge.js');
 if(!mod||typeof mod.startSettingsBridge!=='function')return;
 try{
  bridgeHandle=mod.startSettingsBridge(settingsHost);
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
 }
 if(mode==='rollback'&&!updater.hasRollbackBackup(DATA)){
  return {ok:false,error:'找不到可供回退的上一版備份'};
 }

 restarting=true;
 let changedFiles:string[]|undefined;
 try{
  await retireChild(child);
  // stop() arrived while the old child was quitting: change no files and start nothing on the way out.
  if(ending)return {ok:false,error:'桌寵主管正在關閉'};
  if(mode==='update'){
   const synced=updater.syncFromSource(root,sourceDir,DATA);
   if(!synced.ok){
    await spawnAndVerifyChild();
    return {ok:false,error:synced.error};
   }
   changedFiles=synced.changedFiles;
  }else if(mode==='rollback'){
   const restored=updater.rollbackFromBackup(root,DATA);
   if(!restored.ok){
    await spawnAndVerifyChild();
    return {ok:false,error:restored.error};
   }
  }

  bootId=nextBootId();
  // An update that changed no files made no backup: the one on disk is an older version, not what ran before.
  // So there is nothing to roll back; start the same build once more instead.
  const nothingChanged=mode==='update'&&!changedFiles?.length;
  let started=await spawnAndVerifyChild(mode==='update'&&!nothingChanged);
  if(!started.ok&&nothingChanged&&!ending){
   await delay(250);
   if(ending)return {ok:false,error:'桌寵主管正在關閉'};
   bootId=nextBootId();
   started=await spawnAndVerifyChild();
  }
  if(!started.ok){
   // Interrupted by stop(), which already asked the new child to quit. That is no evidence against the new version.
   if(ending)return {ok:false,error:'桌寵主管正在關閉'};
   // The new version works, the user just does not want the pet to run: monitorTimer ends the host as after any quit.
   if(started.quit)return {ok:false,error:'桌寵在更新完成後已結束'};
   if(mode==='update'&&!nothingChanged){
    // Still alive but not ready: it hangs. Two pets cannot run at once, so it has to go first.
    await retireChild(child);
    await delay(250);
    const rb=updater.rollbackFromBackup(root,DATA);
    if(ending)return {ok:false,rolledBack:rb.ok,error:'桌寵主管正在關閉'};
    bootId=nextBootId();
    const recovered=await spawnAndVerifyChild();
    const freshUpdater=getHotUpdater(true);
    scheduleBridgeReload();
    return {
     ok:false,
     rolledBack:rb.ok,
     bootId,
     buildHash:freshUpdater?.computeBuildHash(root)??'',
     childPid:recovered.ok?recovered.pid:null,
     error:rb.ok?'新版桌寵啟動異常，已自動回退至上一版':'新版桌寵啟動異常，自動回退失敗',
    };
   }
   return {ok:false,childPid:null,error:`桌寵啟動失敗（退出碼 ${started.code??'unknown'}）`};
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
  };
 }catch(error){
  return {ok:false,error:(error as Error).message};
 }finally{
  restarting=false;
  // The exit of a child is ignored while restarting, so nobody else ends the host if the last one is already gone.
  if(ending&&!isChildAlive())exitHost(exitCode);
 }
}

const settingsHost:SettingsBridgeHost={
 async getState(){
  const updater=getHotUpdater();
  const version=updater?updater.readPluginVersion(root):String(read<any>(path.join(root,'plugin.json'),{}).version??'0.0.0');
  const buildHash=updater?updater.computeBuildHash(root):'';
  const sourceDir=updater?updater.readUpdaterPrefs(DATA).sourceDir:'';
  const hasRollback=updater?updater.hasRollbackBackup(DATA):false;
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
  const resultPath=path.join(DATA,'command-results',`${id}.json`);
  const requestPath=path.join(DATA,'inbox',`${id}.json`);
  try{atomic(requestPath,{id,op:op.trim(),payload:payload??{},at:Date.now()});}
  catch(error){return {ok:false,error:`寫入指令失敗：${(error as Error).message}`};}
  const timeoutMs=op==='export-diagnostics'?30000:4000;
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
   if(fs.existsSync(resultPath)){
    const outcome=read<any>(resultPath,null);
    if(outcome&&typeof outcome==='object'){
     try{fs.unlinkSync(resultPath);}catch{}
     return {ok:Boolean(outcome.ok),result:outcome.result,error:typeof outcome.error==='string'?outcome.error:undefined};
    }
   }
   await delay(30);
  }
  // The pet took the request and answers once the user is done with its save dialog, however long that takes.
  if(op==='export-diagnostics'&&isChildAlive()&&!fs.existsSync(requestPath))return {ok:true};
  return {ok:false,error:`等待桌寵回應逾時（${timeoutMs/1000} 秒）`};
 },
 async setSourceDir(sourceDir:string){
  const updater=getHotUpdater();
  if(!updater)return {ok:false,sourceDir:'',error:'找不到熱更新模組'};
  const trimmed=typeof sourceDir==='string'?sourceDir.trim():'';
  if(trimmed){
   try{
    if(!fs.statSync(trimmed).isDirectory())return {ok:false,sourceDir:trimmed,error:'來源路徑不是有效目錄'};
   }catch{
    return {ok:false,sourceDir:trimmed,error:'來源目錄不存在'};
   }
  }
  const saved=updater.writeUpdaterPrefs(DATA,{sourceDir:trimmed});
  return {ok:true,sourceDir:saved.sourceDir};
 },
 async checkUpdate(sourceDir?:string){
  const updater=getHotUpdater(true);
  if(!updater)return {ok:false,sourceDir:'',installedHash:'',sourceHash:'',changedFiles:[],hasChanges:false,error:'找不到熱更新模組'};
  const target=(typeof sourceDir==='string'&&sourceDir.trim())?sourceDir.trim():updater.readUpdaterPrefs(DATA).sourceDir;
  return updater.checkUpdate(root,target);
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

async function pollHostControl(){
 if(ending||hostControlBusy||!getHotUpdater())return;
 let names:string[];
 try{
  if(!fs.existsSync(hostControlDir))return;
  names=fs.readdirSync(hostControlDir).filter(n=>n.endsWith('.json')).slice(0,20);
 }catch{return;}
 if(!names.length)return;
 hostControlBusy=true;
 try{
  for(const name of names){
   if(ending)return;
   const file=path.join(hostControlDir,name);
   const req=read<any>(file,null);
   try{fs.unlinkSync(file);}catch{continue;}
   if(!req||typeof req!=='object')continue;
   const id=typeof req.id==='string'&&/^[a-zA-Z0-9._-]{1,100}$/.test(req.id)?req.id:undefined;
   const action=typeof req.action==='string'?req.action:'';
   const p=req.payload&&typeof req.payload==='object'?req.payload:{};
   let res:any;
   try{
    if(action==='host-status')res=await settingsHost.getState();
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

let appHosts:number[]=[];
if(!managedParent&&process.platform==='win32')try{const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"@(Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress"],{encoding:'utf8',windowsHide:true,timeout:5000});const ids=JSON.parse(result);appHosts=(Array.isArray(ids)?ids:[ids]).filter(Number.isInteger);}catch{}

const monitorTimer=setInterval(()=>{
 void pollHostControl();
 if(!restarting){
  if(quitWhenReady()){stop();return;}
 }
 // Match Bridge's managed-lifetime rule. Another Desktop instance can outlive this sidecar.
 if(managedParent?parentGone(managedParent):appHosts.length>0&&!appHosts.some(pid=>{try{process.kill(pid,0);return true;}catch{return false;}}))stop();
},400);

startHostControlWatcher();
void startOrReloadBridge();

process.on('SIGTERM',()=>stop());
process.on('SIGINT',()=>stop());

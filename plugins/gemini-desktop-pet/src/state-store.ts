import fs from 'node:fs';import path from 'node:path';
import {atomic,atomicText,pause,readStrict,replaceFile,UnreadableData} from './io';
import {initial,migrate,type PetState} from './core';

export type Urgency='urgent'|'activity';
export type StateRecovery='restored-last-good'|'reset-defaults';
const URGENT_MS=500,ACTIVITY_MS=2000,ACTIVITY_MAX_MS=5000,LAST_GOOD_MS=30*60000;
export const stateFile=(dir:string)=>path.join(dir,'state.json');
export const lastGoodFile=(dir:string)=>path.join(dir,'state.last-good.json');

/** History, answers and drafts stay in memory. Empty fields remain so earlier builds can still load the file. */
export function serializeState(state:PetState){
 const conversations=Object.fromEntries(Object.entries(state.conversations).map(([cid,c])=>[cid,{...c,answer:'',draft:'',history:[]}]));
 return JSON.stringify({...state,conversations});
}
function parsed(file:string){
 const raw=readStrict(file) as any;
 if(raw!==undefined&&(!raw||typeof raw!=='object'||Array.isArray(raw)))throw new UnreadableData('無法讀取既有桌寵資料，資料檔已保留');
 return raw;
}
/** Only damaged content is quarantined. I/O errors and newer schemas throw with every file untouched. A lost state.json
 * is a fresh profile only when no last-good copy exists: an interrupted recovery must not turn into silent defaults. */
export function loadState(dir:string,now=Date.now()):{state:PetState;recovery?:StateRecovery}{
 const file=stateFile(dir);
 let raw:any,damaged=false;
 try{raw=parsed(file);}
 catch(error){if(!(error instanceof UnreadableData))throw error;damaged=true;}
 if(damaged||raw===undefined&&fs.existsSync(lastGoodFile(dir))){
  let restored:PetState|undefined;
  try{const saved=parsed(lastGoodFile(dir));if(saved)restored=migrate(saved);}
  catch(backupError){
   if(!(backupError instanceof UnreadableData))throw backupError;
   replaceFile(lastGoodFile(dir),`${lastGoodFile(dir)}.corrupt-${now}`);
  }
  const state=restored??initial();
  // Copy, so the damaged file stays in place and triggers recovery again if the replacement below fails.
  if(damaged)try{fs.copyFileSync(file,`${file}.corrupt-${now}`);}catch{replaceFile(file,`${file}.corrupt-${now}`);}
  try{atomicText(file,serializeState(state),true);}catch{}
  return {state,recovery:restored?'restored-last-good':'reset-defaults'};
 }
 const state=migrate(raw);
 if(raw&&raw.schemaVersion!==3){atomic(path.join(dir,'migration-backups',now+'.json'),raw);atomicText(file,serializeState(state));}
 return {state};
}

/** Single synchronous writer for state.json. A failed write keeps the state dirty and is retried. */
export class StateStore {
 private timer:NodeJS.Timeout|undefined;
 private armedFor:number|undefined;
 private urgentAt:number|undefined;
 private quietAt:number|undefined;
 private activitySince:number|undefined;
 private retryAt=0;
 private failures=0;
 private copyAt:number|undefined;
 private copyFailures=0;
 private closed=false;
 private written:string|undefined;
 private lastGood:{text:string;excluded:string;at:number}|undefined;
 constructor(private options:{dir:string;snapshot:()=>PetState;committed?:()=>void;health?:(ok:boolean)=>void;now?:()=>number}){}
 private now(){return (this.options.now??(()=>performance.now()))();}
 mark(urgency:Urgency){
  if(this.closed)return;
  const now=this.now();
  if(urgency==='urgent')this.urgentAt??=now+URGENT_MS;
  else{this.activitySince??=now;this.quietAt=now+ACTIVITY_MS;}
  this.arm();
 }
 private arm(){
  const activity=this.quietAt===undefined?Infinity:Math.min(this.quietAt,this.activitySince!+ACTIVITY_MAX_MS);
  const due=Math.max(this.retryAt,Math.min(this.urgentAt??Infinity,this.copyAt??Infinity,activity));
  if(this.timer&&due===this.armedFor)return;
  clearTimeout(this.timer);this.armedFor=due;
  this.timer=setTimeout(()=>this.flush(),Math.max(0,due-this.now()));
 }
 flush(){return this.commit(false);}
 close(){this.closed=true;return this.commit(true);}
 private commit(final:boolean){
  clearTimeout(this.timer);this.timer=undefined;this.armedFor=undefined;
  try{
   const state=this.options.snapshot(),text=serializeState(state);
   if(text!==this.written){this.write(text,final);this.written=text;this.options.committed?.();}
   this.keepLastGood(text,JSON.stringify(state.settings.excluded),final);
  }catch{
   if(this.failures++===0)this.options.health?.(false);
   if(!this.closed){
    this.retryAt=this.now()+Math.min(10000,1000*2**(this.failures-1));
    this.urgentAt=this.retryAt;this.arm();
   }
   return false;
  }
  this.urgentAt=this.quietAt=this.activitySince=undefined;this.retryAt=0;
  if(this.failures){this.failures=0;this.options.health?.(true);}
  if(this.copyAt!==undefined&&!this.closed)this.arm();
  return true;
 }
 private write(text:string,final:boolean){
  for(let attempt=0;;attempt++){
   try{atomicText(stateFile(this.options.dir),text,final);return;}
   catch(error){if(!final||attempt>=2)throw error;pause(50);}
  }
 }
 // The hot path is not fsynced. This synced copy bounds what a torn state.json can cost,
 // and follows the exclusion list at once so recovery cannot expose an excluded conversation.
 private keepLastGood(text:string,excluded:string,final:boolean){
  const last=this.lastGood,now=this.now();
  if(last&&(last.text===text||!final&&last.excluded===excluded&&now-last.at<LAST_GOOD_MS)){this.copyAt=undefined;this.copyFailures=0;return;}
  try{atomicText(lastGoodFile(this.options.dir),text,true);this.lastGood={text,excluded,at:now};this.copyAt=undefined;this.copyFailures=0;}
  catch{this.copyAt=last?.excluded===excluded?undefined:now+Math.min(10000,1000*2**this.copyFailures++);}
 }
}

/** Skips rewrites that would only move timestamps. The host serves the avatar itself, so it stays off disk. */
export class UiStateWriter {
 private last:string|undefined;
 constructor(private file:string){}
 write(value:{avatarDataUri?:string;updatedAt:number;health:Record<string,{ok:boolean;at:number;code:string}>;[key:string]:unknown}){
  const {avatarDataUri:_,updatedAt,...content}=value;
  const health=Object.fromEntries(Object.entries(value.health).map(([source,{ok,code}])=>[source,{ok,code}]));
  const key=JSON.stringify({...content,health});
  if(key===this.last)return false;
  atomic(this.file,{...content,updatedAt});
  this.last=key;
  return true;
 }
}

const TEMPORARY=/^.+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
function pruneFiles(dir:string,pattern:RegExp,maxAge:number,now:number){
 let names:string[];
 try{names=fs.readdirSync(dir);}catch{return;}
 for(const name of names){
  if(!pattern.test(name))continue;
  const file=path.join(dir,name);
  try{const stat=fs.lstatSync(file);if(stat.isFile()&&now-stat.mtimeMs>maxAge)fs.unlinkSync(file);}catch{}
 }
}
export function pruneResults(dir:string,now=Date.now()){pruneFiles(dir,/\.json$/,5*60000,now);}
export function pruneTemporary(dirs:string[],now=Date.now()){for(const dir of dirs)pruneFiles(dir,TEMPORARY,3600000,now);}

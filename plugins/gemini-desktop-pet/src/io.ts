import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
export const NAME='gemini-desktop-pet';
export const DATA=process.env.GEMINI_PET_DATA||path.join(os.homedir(),'.gemini/antigravity/sidecar_data',NAME,'companion/data');
export function read<T>(file:string,fallback:T):T{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}}
export class UnreadableData extends Error {name='unreadable-data';}
const waitCell=new Int32Array(new SharedArrayBuffer(4));
export function pause(ms:number){
 // The waits are a few tens of milliseconds, so spin where the embedder forbids Atomics.wait.
 try{Atomics.wait(waitCell,0,0,ms);}catch{const end=performance.now()+ms;while(performance.now()<end);}
}
function retryLocked<T>(delays:number[],run:()=>T):T{
 for(let attempt=0;;attempt++){
  try{return run();}
  catch(error){
   if(process.platform!=='win32'||attempt>=delays.length||!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code??''))throw error;
   pause(delays[attempt]);
  }
 }
}
export function replaceFile(source:string,destination:string){retryLocked([10,20,40],()=>fs.renameSync(source,destination));}
/** Missing files return undefined; I/O failures and damaged content throw separately. */
export function readStrict(file:string):unknown{
 let text:string;
 try{text=retryLocked([10,20,40,80,160],()=>fs.readFileSync(file,'utf8'));}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
 try{return JSON.parse(text.replace(/^\uFEFF/,''));}
 catch{throw new UnreadableData('資料檔內容無法解析，檔案已保留');}
}
/** Always throws when the replacement did not happen: receipt durability depends on it. */
export function atomicText(file:string,text:string,sync=false){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{
  const fd=fs.openSync(tmp,'wx');
  try{fs.writeFileSync(fd,text,'utf8');if(sync)fs.fsyncSync(fd);}
  finally{fs.closeSync(fd);}
  replaceFile(tmp,file);
 }catch(error){try{fs.unlinkSync(tmp);}catch{}throw error;}
}
export function atomic(file:string,value:unknown,sync=false){atomicText(file,JSON.stringify(value,null,2),sync);}
export function emit(value:object){atomic(path.join(DATA,'inbox',randomUUID()+'.json'),value);}
/** File names are random; `at` is the arrival order. Events without one keep their slot. */
function inWrittenOrder(dir:string,names:string[]){
 const at=new Map<string,number>();
 for(const name of names){const value=read<any>(path.join(dir,name),null)?.at;if(Number.isFinite(value))at.set(name,value);}
 const timed=[...at.keys()].sort((a,b)=>at.get(a)!-at.get(b)!||(a<b?-1:1));
 return names.map(name=>at.has(name)?timed.shift()!:name);
}
export function inboxBatch(dir:string) {
 let entries:string[];
 try {entries=fs.readdirSync(dir);}
 catch(error) {
  if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
  fs.mkdirSync(dir,{recursive:true});
  return {names:[],more:false};
 }
 const names:string[]=[];
 let more=false;
 for(const name of entries) {
  if(!name.endsWith('.json'))continue;
  if(names.length===200){more=true;break;}
  names.push(name);
 }
 return {names:inWrittenOrder(dir,names),more};
}
export function diagnostic(kind:string,source:string,code:string){if(![kind,source,code].every(v=>/^[a-z0-9_.-]{1,100}$/.test(v)))return;const dir=path.join(DATA,'diagnostics');fs.mkdirSync(dir,{recursive:true});const day=new Date().toISOString().slice(0,10);fs.appendFileSync(path.join(dir,day+'.jsonl'),JSON.stringify({at:Date.now(),kind,source,code})+'\n');pruneDiagnostics();}

export function pruneDiagnostics(){const dir=path.join(DATA,'diagnostics');if(!fs.existsSync(dir))return;for(const name of fs.readdirSync(dir))if(/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)&&Date.now()-Date.parse(name.slice(0,10))>7*86400000)try{fs.unlinkSync(path.join(dir,name));}catch{}}

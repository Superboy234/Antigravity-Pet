import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
export const NAME='gemini-desktop-pet';
export const DATA=process.env.GEMINI_PET_DATA||path.join(os.homedir(),'.gemini/antigravity/sidecar_data',NAME,'companion/data');
export function read<T>(file:string,fallback:T):T{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}}
export function atomic(file:string,value:unknown){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(value,null,2),'utf8');fs.renameSync(tmp,file);}catch(error){try{fs.unlinkSync(tmp);}catch{}throw error;}}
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

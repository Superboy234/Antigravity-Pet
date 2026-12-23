import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {execFileSync} from 'node:child_process';
export function read<T>(file:string,fallback:T):T{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}}
export function atomic(file:string,value:unknown){
 writeAtomic(file,JSON.stringify(value,null,2),false);
}
export function atomicText(file:string,value:string,exclusive=false,validateTarget?:()=>void){
 writeAtomic(file,value,exclusive,validateTarget);
}

const renameDelays = [10, 20, 40];
const renameWait = new Int32Array(new SharedArrayBuffer(4));

function replaceSnapshot(source:string,destination:string,validateTarget?:()=>void){
 for(let attempt=0;;attempt++){
  validateTarget?.();
  try{fs.renameSync(source,destination);return;}
  catch(error){
   const code=(error as NodeJS.ErrnoException).code;
   if(process.platform!=='win32'||attempt>=renameDelays.length||!['EPERM','EBUSY','EACCES'].includes(code??''))throw error;
   // Keep the single writer synchronous and retry the same flushed temporary file.
   Atomics.wait(renameWait,0,0,renameDelays[attempt]);
  }
 }
}

function writeAtomic(file:string,value:string,exclusive:boolean,validateTarget?:()=>void){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 const tmp=file+'.'+randomUUID()+'.tmp';
 const fd=fs.openSync(tmp,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,value,'utf8');fs.fsyncSync(fd);}
  finally{fs.closeSync(fd);}
  if(exclusive){validateTarget?.();fs.linkSync(tmp,file);fs.unlinkSync(tmp);}
  else replaceSnapshot(tmp,file,validateTarget);
 }catch(error){try{fs.unlinkSync(tmp);}catch{}throw error;}
}
export function privateDirectory(dir:string){fs.mkdirSync(dir,{recursive:true,mode:0o700});if(process.platform!=='win32'){fs.chmodSync(dir,0o700);return;}
 // Entra ID accounts are S-1-12-1-…, not S-1-5-…. The SID is the last field.
 const identity=execFileSync('whoami.exe',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true});const sid=identity.match(/S-1-[0-9]+(?:-[0-9]+)+/g)?.at(-1);if(!sid)throw Error('current-user-sid-unavailable');
 execFileSync('icacls.exe',[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'pipe'});
}
export function diagnostic(data:string,source:string,code:string){if(!/^[a-z0-9_.-]{1,80}$/.test(source)||!/^[a-z0-9_.-]{1,100}$/.test(code))return;const dir=path.join(data,'diagnostics');fs.mkdirSync(dir,{recursive:true});const day=new Date().toISOString().slice(0,10);fs.appendFileSync(path.join(dir,day+'.jsonl'),JSON.stringify({at:Date.now(),source,code})+'\n');pruneDiagnostics(data);}

export function pruneDiagnostics(data:string){const dir=path.join(data,'diagnostics');if(!fs.existsSync(dir))return;for(const n of fs.readdirSync(dir))if(/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&&Date.now()-Date.parse(n.slice(0,10))>7*86400000)try{fs.unlinkSync(path.join(dir,n));}catch{}}

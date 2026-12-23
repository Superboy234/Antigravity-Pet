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
export function systemTool(name:string,root=process.env.SystemRoot){return path.join(root&&/^[a-z]:[\\/]/i.test(root)?root:'C:\\Windows','System32',name);}
export function privateDirectory(dir:string){fs.mkdirSync(dir,{recursive:true,mode:0o700});if(process.platform!=='win32'){fs.chmodSync(dir,0o700);return;}
 // Entra ID accounts are S-1-12-1-…, not S-1-5-…. The SID is the last field.
 const identity=execFileSync(systemTool('whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:30000});const sid=identity.match(/S-1-[0-9]+(?:-[0-9]+)+/g)?.at(-1);if(!sid)throw Error('current-user-sid-unavailable');
 execFileSync(systemTool('icacls.exe'),[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'pipe',timeout:30000});
}
export function diagnostic(data:string,source:string,code:string){if(!/^[a-z0-9_.-]{1,80}$/.test(source)||!/^[a-z0-9_.-]{1,100}$/.test(code))return;const dir=path.join(data,'diagnostics');fs.mkdirSync(dir,{recursive:true});const day=new Date().toISOString().slice(0,10);fs.appendFileSync(path.join(dir,day+'.jsonl'),JSON.stringify({at:Date.now(),source,code})+'\n');pruneDiagnostics(data);}

const temporaryFile=/^.+\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
/** Removes temporary files that a killed process left behind. Never follows links. */
export function pruneTemporary(dirs:string[],now=Date.now()){
 for(const dir of dirs){
  let names:string[];
  try{if(!fs.lstatSync(dir).isDirectory())continue;names=fs.readdirSync(dir);}catch{continue;}
  for(const name of names){
   if(!temporaryFile.test(name))continue;
   const file=path.join(dir,name);
   try{const stat=fs.lstatSync(file);if(stat.isFile()&&now-stat.mtimeMs>3600000)fs.unlinkSync(file);}catch{/* Retry at the next start. */}
  }
 }
}
export function pruneDiagnostics(data:string){const dir=path.join(data,'diagnostics');if(!fs.existsSync(dir))return;for(const n of fs.readdirSync(dir))if(/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&&Date.now()-Date.parse(n.slice(0,10))>7*86400000)try{fs.unlinkSync(path.join(dir,n));}catch{}}

// Asks the supervising host for status, restarts and updates through files. Without a host the pet answers what it can itself.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';import path from 'node:path';
import {checkUpdate,countPendingReceipts,hasRollbackBackup,readUpdaterPrefs,sourceDirPolicyError,writeUpdaterPrefs} from './hot-updater';
import {DATA,atomic,read} from './io';

export const hostControlDir=path.join(DATA,'host-control'),hostControlResultsDir=path.join(DATA,'host-control-results');
/** status is what only the running pet knows about itself. */
export async function invokeHostControl(root:string,action:string,payload:Record<string,unknown>|undefined,status:()=>object):Promise<any>{
 const managed=Number.isSafeInteger(Number(process.env.GEMINI_PET_HOST_PID))&&Number(process.env.GEMINI_PET_HOST_PID)>0;
 const fallback=()=>{
  if(action==='host-status'){
   return {
    ok:true,hostPid:null,childPid:process.pid,running:true,restarting:false,
    pluginDir:root,dataDir:DATA,sourceDir:readUpdaterPrefs(DATA).sourceDir,
    hasRollback:hasRollbackBackup(DATA),pendingReceipts:countPendingReceipts(DATA),managed:false,
    ...status(),
   };
  }
  if(action==='check-update'){
   const src=typeof payload?.sourceDir==='string'&&payload.sourceDir.trim()?payload.sourceDir.trim():readUpdaterPrefs(DATA).sourceDir;
   return checkUpdate(root,src);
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

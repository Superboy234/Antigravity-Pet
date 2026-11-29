import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {atomic} from './storage';import {BridgeResult,BridgeRequest,ChatReceipt,OperationPhase,UUID,result} from './protocol';
interface Entry {id:string;fingerprint:string;status:ChatReceipt['status'];code:string;cid?:string;at:number;phase?:OperationPhase;}
type Checkpoint=(phase:OperationPhase,cid?:string)=>void;
const phases=new Set<OperationPhase>(['intent','creating','created','sending','finished']);
/** No prompts, replies, paths or native payloads are persisted. A crash after
 * intent is durably recorded is deliberately ambiguous and is never replayed. */
export class OperationJournal {
 private running=new Map<string,Promise<BridgeResult>>();
 constructor(private data:string){}
 private file(id:string){return path.join(this.data,'operations',id+'.json');}
 hasAttempt(id:string){return fs.existsSync(this.file(id));}
 private read(id:string):Entry|undefined{
  try{
   const entry=JSON.parse(fs.readFileSync(this.file(id),'utf8').replace(/^\uFEFF/,''));
   if(!entry||entry.id!==id||typeof entry.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(entry.fingerprint)||!['pending','confirmed','failed','unknown'].includes(entry.status)||typeof entry.code!=='string'||!Number.isFinite(entry.at)||entry.phase!==undefined&&!phases.has(entry.phase)||entry.cid!==undefined&&(typeof entry.cid!=='string'||!UUID.test(entry.cid)))throw Error('invalid-journal-entry');
   return entry;
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  }
 }
 lookup(operationId:string):ChatReceipt|undefined{
  const entry=this.read(operationId);
  if(!entry)return;
  const interrupted=entry.status==='pending'&&!this.running.has(operationId);
  return {operationId,phase:entry.phase??(entry.status==='pending'?'intent':'finished'),status:interrupted?'unknown':entry.status,code:interrupted?'interrupted-result-unknown':entry.code,...(entry.cid?{cid:entry.cid}:{})};
 }
 async run(request:BridgeRequest,action:(checkpoint:Checkpoint)=>Promise<BridgeResult>):Promise<BridgeResult>{
  const file=this.file(request.id),fingerprint=createHash('sha256').update(JSON.stringify([request.op,request.params])).digest('hex');
  let prior:Entry|undefined;
  try{prior=this.read(request.id);}catch{return result(request.id,'unknown','journal-result-unknown');}
  if(prior){if(prior.fingerprint!==fingerprint)return result(request.id,'failed','request-id-conflict');const pending=this.running.get(request.id);if(pending)return pending;return result(request.id,prior.status==='pending'?'unknown':prior.status,prior.status==='pending'?'interrupted-result-unknown':prior.code,prior.cid?{cid:prior.cid}:undefined);}
  let entry:Entry={id:request.id,fingerprint,status:'pending',code:'attempted',phase:'intent',at:Date.now()};
  try{atomic(file,entry);}
  catch{return result(request.id,'failed','journal-unavailable-before-send');}
  const checkpoint:Checkpoint=(phase,cid)=>{
   const next={...entry,phase,...(cid&&UUID.test(cid)?{cid}:{}),at:Date.now()};
   try{atomic(file,next);entry=next;}catch{throw Error('journal-checkpoint-unavailable');}
  };
  const promise=(async()=>{let out:BridgeResult;try{out=await action(checkpoint);}catch{out=result(request.id,'unknown','operation-result-unknown');}
   const value=(out.value as {cid?:unknown}|undefined)?.cid;
   const cid=typeof value==='string'&&UUID.test(value)?value:entry.cid;
   const target=cid?{cid}:undefined;
   try{atomic(file,{...entry,status:out.status,code:out.code,phase:out.status==='unknown'?entry.phase:'finished',...target,at:Date.now()});}
   catch{return result(request.id,'unknown','journal-result-unknown',target);}
   return out;
  })();
  this.running.set(request.id,promise);try{return await promise;}finally{this.running.delete(request.id);}
 }
}

import {randomUUID} from 'node:crypto';
import {UUID} from './core';
import {atomic,readStrict,UnreadableData} from './io';

type Status='pending'|'confirmed'|'failed'|'unknown';
type Phase='intent'|'creating'|'created'|'sending'|'finished';
export interface ChatReceipt {
 operationId:string;
 target?:string;
 cid?:string;
 status:Status;
 phase:Phase;
 code:string;
 at:number;
 dismissed?:true;
}
type Result={status:string;code:string;value?:unknown};
const statuses=new Set(['pending','confirmed','failed','unknown']);
const phases=new Set(['intent','creating','created','sending','finished']);
const unresolved=(r:ChatReceipt)=>!r.dismissed&&(r.status==='pending'||r.status==='unknown');
const isCid=(value:unknown):value is string=>typeof value==='string'&&UUID.test(value);
const validCode=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9-]{1,100}$/.test(value);

/** Persists only routing metadata. Reconciliation never sends the original request. */
export class ChatReceipts {
 private rows:ChatReceipt[];
 constructor(private file:string){
  let raw:unknown;
  try{raw=readStrict(file);}
  catch(error){throw error instanceof UnreadableData?new UnreadableData('無法讀取既有傳送紀錄，資料檔已保留'):error;}
  if(raw===undefined){this.rows=[];return;}
  if(!Array.isArray(raw)||raw.some(r=>!r||!isCid(r.operationId)||r.target!==undefined&&!isCid(r.target)||
     r.cid!==undefined&&!isCid(r.cid)||!statuses.has(r.status)||!phases.has(r.phase)||!validCode(r.code)||!Number.isFinite(r.at)))
   throw new UnreadableData('無法讀取既有傳送紀錄，資料檔已保留');
  this.rows=raw.map(r=>r.status==='pending'?{...r,status:'unknown',code:'interrupted-result-unknown'}:r);
 }
 latest(target?:string){
  const matching=this.rows.filter(r=>r.target===target||target!==undefined&&r.cid===target);
  return matching.find(unresolved)??matching[0];
 }
 /** The send with this id, if it went to this conversation. */
 sentTo(target:string,operationId:unknown){return this.rows.find(r=>r.operationId===operationId&&r.target===target);}
 pending(){return this.rows.filter(unresolved);}
 begin(target?:string){
  // The constructor refuses a stored target that is not a conversation id.
  if(target!==undefined&&!isCid(target))throw Error('無效的對話識別碼');
  const previous=this.latest(target);
  if(previous&&unresolved(previous))throw Error('請先確認上一筆傳送結果');
  if(this.pending().length>=128)throw Error('待確認的傳送過多，請先核對結果');
  const row:ChatReceipt={operationId:randomUUID(),target,cid:target,status:'pending',phase:'intent',code:'awaiting-receipt',at:Date.now()};
  this.commit([row,...this.rows]);
  return row;
 }
 complete(operationId:string,result:Result){
  const r=this.rows.find(row=>row.operationId===operationId);
  if(!r||!unresolved(r))return r;
  const value=result.value as {cid?:unknown}|undefined;
  const knownCid=r.target??r.cid;
  if(knownCid&&isCid(value?.cid)&&value.cid!==knownCid)
   return this.update(r,{status:'unknown',code:'send-target-unconfirmed'});
  const cid=knownCid??(isCid(value?.cid)?value.cid:undefined);
  const status=result.status==='failed'?'failed':result.status==='confirmed'&&isCid(value?.cid)&&value.cid===cid?'confirmed':'unknown';
  return this.update(r,{status,phase:status==='unknown'?r.phase:'finished',cid,code:validCode(result.code)?result.code:'send-result-unknown'});
 }
 reconcile(operationId:string,result:Result){
  const r=this.rows.find(row=>row.operationId===operationId);
  if(!r||!unresolved(r)||result.status!=='confirmed')return r;
  const value=result.value as Partial<ChatReceipt>|undefined;
  const knownCid=r.target??r.cid;
  if(value?.operationId!==operationId||!value.phase||!phases.has(value.phase)||!value.status||!statuses.has(value.status)||!validCode(value.code)||
     value.cid!==undefined&&(!isCid(value.cid)||knownCid!==undefined&&knownCid!==value.cid)||value.status==='confirmed'&&!isCid(value.cid))return r;
  return this.update(r,{status:value.status,phase:value.phase,cid:value.cid??r.cid,code:value.code});
 }
 dismiss(operationId:string){
  const r=this.rows.find(row=>row.operationId===operationId);
  if(r?.status==='unknown'&&!r.dismissed)this.update(r,{dismissed:true});
 }
 private update(r:ChatReceipt,patch:Partial<ChatReceipt>){
  if(Object.entries(patch).every(([key,value])=>r[key as keyof ChatReceipt]===value))return r;
  const next={...r,...patch};
  this.commit(this.rows.map(row=>row===r?next:row));
  return next;
 }
 private commit(rows:ChatReceipt[]){
  let kept=0;
  const bounded=rows.filter(r=>unresolved(r)||kept++<128);
  atomic(this.file,bounded,true);
  this.rows=bounded;
 }
}

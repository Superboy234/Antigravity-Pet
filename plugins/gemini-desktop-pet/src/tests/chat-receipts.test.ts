import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {ChatReceipts} from '../chat-receipts';
import {UnreadableData} from '../io';
import {createTestDirectory} from './scratch';

const cid='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';

test('a reopened Pet checks the same operation before letting the user send again',()=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json');
 const initial=new ChatReceipts(file);
 const {operationId}=initial.begin();
 const reopened=new ChatReceipts(file);
 assert.equal(reopened.latest()?.operationId,operationId);
 assert.equal(reopened.latest()?.status,'unknown');
 assert.throws(()=>reopened.begin(),/確認上一筆/);
 reopened.reconcile(operationId,{status:'failed',code:'operation-not-found'});
 assert.throws(()=>reopened.begin(),/確認上一筆/);
 reopened.reconcile(operationId,{status:'confirmed',code:'ok',value:{operationId,status:'unknown',phase:'created',cid,code:'interrupted-result-unknown'}});
 assert.equal(reopened.latest()?.cid,cid);
 assert.throws(()=>reopened.begin(cid),/確認上一筆/);
 reopened.reconcile(operationId,{status:'confirmed',code:'ok',value:{operationId,status:'confirmed',phase:'finished',cid,code:'accepted-by-antigravity'}});
 const final=new ChatReceipts(file);
 assert.equal(final.latest()?.cid,cid);
 assert.equal(final.latest()?.status,'confirmed');
 assert.notEqual(final.begin().operationId,operationId);
 const raw=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.ok(raw.every((r:object)=>Object.keys(r).every(k=>['operationId','target','cid','status','phase','code','at'].includes(k))));
});

test('a receipt cannot confirm a different conversation or release an active operation',()=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json');
 const receipts=new ChatReceipts(file);
 const {operationId}=receipts.begin(cid);
 receipts.dismiss(operationId);
 assert.throws(()=>receipts.begin(cid),/確認上一筆/);
 receipts.complete(operationId,{status:'confirmed',code:'accepted-by-antigravity',value:{cid:other}});
 assert.equal(receipts.latest(cid)?.status,'unknown');
 assert.equal(receipts.latest(cid)?.cid,cid);
 receipts.dismiss(operationId);
 assert.notEqual(receipts.begin(cid).operationId,operationId);
});

test('a recovered create keeps its first known CID across restart and conflicting updates',()=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json');
 const receipts=new ChatReceipts(file);
 const {operationId}=receipts.begin();
 receipts.complete(operationId,{status:'unknown',code:'send-result-unknown',value:{cid}});
 const reopened=new ChatReceipts(file);
 const confirmed={status:'confirmed',code:'accepted-by-antigravity',value:{cid:other}};
 reopened.reconcile(operationId,{status:'confirmed',code:'operation-receipt',value:{
  operationId,status:'confirmed',phase:'finished',cid:other,code:'accepted-by-antigravity',
 }});
 assert.equal(reopened.latest()?.cid,cid);
 assert.equal(reopened.complete(operationId,confirmed)?.status,'unknown');
 assert.equal(reopened.latest()?.cid,cid);
 assert.throws(()=>reopened.begin(cid),/確認上一筆/);
});

test('damaged or locked receipts stop the Pet and are never replaced',t=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json');
 for(const damage of ['','[{"operationId"','\0\0','null','{}','[{}]']){
  fs.writeFileSync(file,damage);
  assert.throws(()=>new ChatReceipts(file),UnreadableData);
  assert.equal(fs.readFileSync(file,'utf8'),damage);
 }
 t.mock.method(fs,'readFileSync',()=>{throw Object.assign(Error('locked'),{code:'EBUSY'});});
 assert.throws(()=>new ChatReceipts(file),{code:'EBUSY'});
});

test('a send cannot begin until its receipt is synced and renamed',t=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json'),receipts=new ChatReceipts(file);
 const sync=t.mock.method(fs,'fsyncSync');
 const rename=t.mock.method(fs,'renameSync',()=>{throw Object.assign(Error('locked'),{code:'EPERM'});});
 assert.throws(()=>receipts.begin(cid),{code:'EPERM'});
 assert.equal(sync.mock.callCount(),1);assert.equal(receipts.pending().length,0);assert.ok(!fs.existsSync(file));
 rename.mock.restore();
 const {operationId}=receipts.begin(cid);
 assert.equal(new ChatReceipts(file).latest(cid)?.operationId,operationId);
});

test('a target that could not be read back is refused before it is written',()=>{
 const file=path.join(createTestDirectory(),'chat-receipts.json');
 const receipts=new ChatReceipts(file);
 for(const target of ['',0,false,null,'not-a-conversation',[cid]])
  assert.throws(()=>receipts.begin(target as any),/無效的對話/);
 assert.equal(fs.existsSync(file),false);
 receipts.begin(cid);
 receipts.begin();
 assert.equal(new ChatReceipts(file).pending().length,2);
});

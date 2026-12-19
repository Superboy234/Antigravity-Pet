import test from 'node:test';
import assert from 'node:assert/strict';
import {activitySummary,initial,type Activity,type Conversation} from '../core';

function row(cid:string,state:Activity,at:number):Conversation{
 return {cid,state,at,source:'hook',title:cid,answer:'',caption:'',draft:'',unread:false,dismissedAt:0,history:[]};
}

test('one conversation enumeration supplies priority, card order and distinct idle count',()=>{
 const s=initial();
 s.trackedCid='running';
 s.settings.excluded=['hidden'];
 let enumerations=0;
 s.conversations=new Proxy({
  hidden:row('hidden','waiting',50),waiting:row('waiting','waiting',35),unknown:row('unknown','unknown',40),
  running:row('running','working',20),thinking:row('thinking','thinking',30),done:row('done','done',60),
 },{ownKeys(target){enumerations++;return Reflect.ownKeys(target);}});
 const first=activitySummary(s);
 assert.equal(enumerations,1);
 assert.equal(first.primary?.cid,'waiting');
 assert.deepEqual(first.active.map(row=>row.cid),['waiting','thinking','running','unknown']);
 assert.equal(first.activeCount,3);
 assert.equal(first.needsAttention,true);
 s.conversations.waiting.handledAt=35;
 const next=activitySummary(s);
 assert.equal(enumerations,2);
 assert.equal(next.primary?.cid,'running');
 assert.equal(next.needsAttention,true);
});

test('errors interrupt idle without a card, unknown activities have a card without blocking idle',()=>{
 const s=initial();
 s.conversations={error:row('error','error',20),unknown:row('unknown','unknown',30)};
 const first=activitySummary(s);
 assert.equal(first.primary?.cid,'error');
 assert.equal(first.needsAttention,true);
 assert.equal(first.activeCount,0);
 assert.deepEqual(first.active.map(row=>row.cid),['unknown']);
 s.settings.excluded=['error'];
 const next=activitySummary(s);
 assert.equal(next.primary?.cid,'unknown');
 assert.equal(next.needsAttention,false);
 assert.equal(next.activeCount,0);
 s.settings.excluded=['error','unknown'];
 assert.deepEqual(activitySummary(s),{active:[],activeCount:0,primary:undefined,needsAttention:false});
});

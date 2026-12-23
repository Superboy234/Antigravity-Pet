import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {initial,apply,markUnconfirmed,reconcileNativeActivity,markNativeUnconfirmed,conversationTitle,noticeDestination,noticeTitle,notificationIds,acknowledge,NativeActivityObservation} from '../core';import {NativeObserver,UnknownBackoff} from '../native-observer';
const cid='00000000-0000-4000-8000-000000000003';
const snapshot=(extra:Partial<NativeActivityObservation>={}):NativeActivityObservation=>({cid,source:'native-summary',observedAt:2000,present:true,state:'working',mode:'background',backgroundTaskCount:2,...extra});

test('late sidebar titles refresh unread cards independently of activity',()=>{
 const s=initial();apply(s,{version:1,id:'done',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true});
 s.conversations[cid].title=s.notices[0].title=cid.slice(0,8);
 assert.equal(conversationTitle(cid,s.notices[0].title),undefined);
 assert.equal(reconcileNativeActivity(s,snapshot({title:' QA title '})),true);
 assert.equal(s.conversations[cid].state,'done');
 assert.deepEqual(s.notices.map(n=>[n.id,n.title]),[['done','QA title']]);
 assert.equal(reconcileNativeActivity(s,snapshot({title:cid})),false);
 s.notices=[];
 assert.equal(reconcileNativeActivity(s,snapshot({title:'Renamed'})),true);
 assert.deepEqual(s.notices,[]);
});

test('a child card uses the parent route and acknowledges only its captured source notices',()=>{
 const parent='00000000-0000-4000-8000-000000000004',s=initial();
 const stop=(id:string,target:string,at:number)=>apply(s,{version:1,id,cid:target,at,event:'Stop',source:'hook',fullyIdle:true});
 stop('child',cid,1000);stop('parent',parent,1000);
 const notice=s.notices[0],ids=notificationIds(s,cid);
 assert.equal(noticeDestination(notice),cid);
 assert.equal(reconcileNativeActivity(s,snapshot({title:'Child title',noticeTarget:{cid:parent,title:'Parent title'}})),true);
 assert.equal(notice.cid,cid);assert.equal(noticeDestination(notice),parent);assert.equal(noticeTitle(s,notice),'Parent title');
 assert.equal(reconcileNativeActivity(s,snapshot({observedAt:999,noticeTarget:{cid}})),false);
 apply(s,{version:1,id:'next-start',cid,at:2100,event:'PreInvocation',source:'hook'});
 stop('newer-child',cid,2200);acknowledge(s,cid,ids);
 assert.deepEqual(s.notices.map(n=>n.id),['parent','newer-child']);
});

test('public native snapshots recover only uncertain/native states, never replace current hooks or synthesize completion',()=>{
 const s=initial();apply(s,{version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'});assert.equal(reconcileNativeActivity(s,snapshot({state:'idle',mode:'inactive'})),false);assert.equal(s.conversations[cid].state,'thinking');
 markUnconfirmed(s);assert.equal(reconcileNativeActivity(s,snapshot()),true);assert.equal(s.conversations[cid].state,'working');assert.match(s.conversations[cid].caption,/2/);assert.equal(s.notices.length,0);assert.equal(s.conversations[cid].history.length,1);
 assert.equal(reconcileNativeActivity(s,snapshot({observedAt:3000})),false);assert.equal(markNativeUnconfirmed(s),true);
 reconcileNativeActivity(s,snapshot({observedAt:3100,state:'idle',mode:'inactive'}));assert.equal(s.conversations[cid].state,'idle');assert.equal(s.notices.length,0);
 reconcileNativeActivity(s,snapshot({observedAt:3200,state:'error',mode:'inactive',terminationReason:'error'}));assert.equal(s.conversations[cid].state,'error');assert.equal(s.notices.length,0);
 apply(s,{version:1,id:'new-hook',cid,at:3300,event:'PreToolUse',source:'hook',tool:'request_user_input'});assert.equal(s.conversations[cid].state,'waiting');assert.equal(reconcileNativeActivity(s,snapshot({observedAt:3400})),false);
 apply(s,{version:1,id:'done',cid,at:3500,event:'Stop',source:'hook',fullyIdle:true});assert.equal(reconcileNativeActivity(s,snapshot({observedAt:3600})),false);assert.equal(s.conversations[cid].state,'done');
});

test('native observer bounds CIDs, rejects extra returned conversations and discards a pre-disconnect result',async()=>{
 const cids=Array.from({length:35},()=>randomUUID());let enabled=true,resolve:(r:any)=>void=()=>{},seen:string[]=[],accepted=0;const health:boolean[]=[];
 const observer=new NativeObserver({enabled:()=>enabled,known:()=>[...cids,cids[0]],read:async ids=>{seen=ids;return new Promise(r=>{resolve=r;});},accept:items=>{accepted+=items.length;},health:ok=>health.push(ok)});
 try{const first=observer.refresh();assert.equal(seen.length,32);enabled=false;observer.reset();resolve({status:'confirmed',value:[snapshot({cid:cids[0]})]});await first;assert.equal(accepted,0);assert.deepEqual(health,[false]);enabled=true;const second=observer.refresh();resolve({status:'confirmed',value:[snapshot({cid:cids[0]}),snapshot({cid:randomUUID()})]});await second;assert.equal(accepted,1);assert.equal(health.at(-1),true);}finally{observer.close();}
});

test('a live native wait survives nonterminal hooks and reconnects without duplicate notices',()=>{
 const state=initial(),hook=(id:string,at:number,event:string,fullyIdle?:boolean)=>apply(state,{version:1,id,cid,at,event,source:'hook',fullyIdle});
 const wait=(observedAt:number)=>snapshot({observedAt,state:'waiting',mode:'blocked'});
 hook('start',1000,'PreInvocation');
 assert.equal(reconcileNativeActivity(state,wait(990)),false);
 assert.equal(reconcileNativeActivity(state,wait(1200)),true);
 assert.equal(state.notices.filter(notice=>notice.kind==='waiting').length,1);
 hook('pending-stop',1300,'Stop',false);
 assert.equal(state.conversations[cid].state,'waiting');
 assert.equal(markNativeUnconfirmed(state),true);
 assert.equal(reconcileNativeActivity(state,wait(1500)),true);
 assert.equal(state.notices.filter(notice=>notice.kind==='waiting').length,1);
 assert.equal(reconcileNativeActivity(state,snapshot({observedAt:1600})),true);
 assert.equal(state.conversations[cid].state,'working');
 hook('finished',1700,'Stop',true);
 assert.equal(reconcileNativeActivity(state,wait(1800)),false);
 assert.deepEqual(state.notices.map(notice=>notice.kind),['waiting','done']);
});

test('native waiting observed in the foreground updates the character without generating a notice',()=>{
 const state=initial();
 apply(state,{version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'});
 assert.equal(reconcileNativeActivity(state,snapshot({state:'waiting',mode:'blocked'}),cid),true);
 assert.equal(state.conversations[cid].state,'waiting');
 assert.equal(state.conversations[cid].handledAt,2000);
 assert.deepEqual(state.notices,[]);
});

test('a fresh idle snapshot can retire a stale Hook without manufacturing completion',()=>{
 const s=initial();
 apply(s,{version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'});
 assert.equal(reconcileNativeActivity(s,snapshot({observedAt:5000,state:'idle',mode:'inactive'})),false);
 assert.equal(reconcileNativeActivity(s,snapshot({observedAt:16000,state:'idle',mode:'inactive'})),true);
 assert.equal(s.conversations[cid].state,'idle');
 assert.equal(s.notices.length,0);
 assert.equal(reconcileNativeActivity(s,snapshot({observedAt:15500})),false);
});

test('native polling rotates across more than 32 pending conversations',async()=>{
 const cids=Array.from({length:35},()=>randomUUID());
 const seen=new Set<string>();
 const observer=new NativeObserver({enabled:()=>true,known:()=>cids,read:async ids=>{
  for(const id of ids)seen.add(id);
  return {status:'confirmed',value:[]};
 },accept:()=>{},health:()=>{}});
 try{
  await observer.refresh();assert.equal(seen.size,32);
  await observer.refresh();assert.equal(seen.size,35);
 }finally{observer.close();}
});

test('a conversation that stays unknown is read less and less often, until something happens',()=>{
 const backoff=new UnknownBackoff(5000,300000);let reads=0;
 for(let now=0;now<24*3600000;now+=5000)if(backoff.due(cid,1000,now)){reads++;backoff.settle(cid,1000,now,true);}
 assert.ok(reads>250&&reads<320,`${reads} reads a day`);
 const now=24*3600000;backoff.settle(cid,1000,now,true);
 assert.equal(backoff.due(cid,1000,now+5000),false);
 assert.equal(backoff.due(cid,2000,now+5000),true);
 backoff.reset();
 assert.equal(backoff.due(cid,1000,now+5000),true);
 backoff.settle(cid,1000,now,true);backoff.settle(cid,1000,now,false);
 assert.equal(backoff.due(cid,1000,now+5000),true);
});

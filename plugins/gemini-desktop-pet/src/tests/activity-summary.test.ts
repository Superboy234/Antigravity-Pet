import test from 'node:test';
import assert from 'node:assert/strict';
import {activitySummary,apply,dismissActivity,dismissalEnds,acknowledgeViewed,errorExpiry,initial,pruneByConversation,reconcileNativeActivity,ActionScheduler,ERROR_TTL,type Activity,type Conversation} from '../core';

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
 const first=activitySummary(s,40);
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

test('an error needs attention only while it is recent and unhandled',()=>{
 const s=initial(),now=10*ERROR_TTL;
 s.conversations={old:row('old','error',now-ERROR_TTL-1),work:row('work','working',now-5)};
 assert.equal(activitySummary(s,now).primary?.cid,'work');
 assert.equal(activitySummary(s,now).needsAttention,false);
 assert.equal(errorExpiry(s,now),undefined);
 delete s.conversations.work;
 assert.equal(activitySummary(s,now).primary,undefined);
 s.conversations.fresh=row('fresh','error',now-1000);
 assert.equal(activitySummary(s,now).primary?.cid,'fresh');
 assert.equal(errorExpiry(s,now),now-1000+ERROR_TTL);
 assert.equal(activitySummary(s,now-1000+ERROR_TTL+1).needsAttention,false);
 s.settings.excluded=['fresh'];assert.equal(errorExpiry(s,now),undefined);s.settings.excluded=[];
 dismissActivity(s,'fresh',now);
 assert.equal(activitySummary(s,now).needsAttention,false);assert.equal(activitySummary(s,now).primary,undefined);
});

test('viewing a conversation settles only what was already on screen',()=>{
 const s=initial();s.conversations={a:row('a','error',100)};
 assert.equal(acknowledgeViewed(s,'a',99),false);assert.equal(activitySummary(s,100).needsAttention,true);
 assert.equal(acknowledgeViewed(s,'a',100),true);assert.equal(activitySummary(s,100).needsAttention,false);
 assert.equal(acknowledgeViewed(s,'a',120),false);
});

test('a wait that starts after the card was dismissed is shown, a dismissed wait stays hidden',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 const native=(state:'waiting'|'unknown',observedAt:number)=>({cid:id,source:'native-summary' as const,observedAt,present:true,state,mode:state==='waiting'?'blocked':'none'});
 for(const uncertain of [false,true]){
  const s=initial();s.conversations={[id]:row(id,'working',100)};
  const first=dismissActivity(s,id,200),c=s.conversations[id];
  assert.equal(dismissalEnds(c,first),false);
  // A wait first seen from an uncertain state records no attention time.
  if(uncertain)c.state='unknown';
  reconcileNativeActivity(s,native('waiting',300));
  assert.equal(c.state,'waiting');assert.equal(dismissalEnds(c,first),true);
  const second=dismissActivity(s,id,400);
  assert.equal(dismissalEnds(c,second),false);
  delete c.nativeBlocked;c.state='unknown';assert.equal(dismissalEnds(c,second),false);reconcileNativeActivity(s,native('waiting',500));
  assert.equal(c.state,'waiting');assert.equal(dismissalEnds(c,second),false);
 }
});

test('a dismissed activity returns for a new turn, wait, error or result but not for steps of the same turn',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 let n=0;
 const setup=(state:Activity)=>{
  const s=initial();s.conversations={[id]:row(id,state,100)};
  const dismissal=dismissActivity(s,id,200);
  const hook=(event:string,at:number,extra={})=>{apply(s,{version:1,id:'h'+n++,cid:id,at,event,source:'hook',...extra});return dismissalEnds(s.conversations[id],dismissal,(extra as any).turnStarted);};
  const native=(state:'working'|'idle',observedAt:number)=>{reconcileNativeActivity(s,{cid:id,source:'native-summary',observedAt,present:true,state,mode:'none'});return dismissalEnds(s.conversations[id],dismissal);};
  return {c:s.conversations[id],hook,native};
 };
 let a=setup('working');
 assert.equal(a.hook('PostToolUse',300),false);assert.equal(a.hook('PreToolUse',301,{tool:'x'}),false);
 assert.equal(a.hook('Stop',302,{fullyIdle:true}),true);
 a=setup('thinking');assert.equal(a.hook('PreInvocation',300,{turnStarted:true}),true);
 // The start hook of a turn may arrive after the card of the previous one was dismissed.
 a=setup('done');assert.equal(a.hook('PreInvocation',190,{turnStarted:true}),true);
 a=setup('done');assert.equal(a.hook('PostInvocation',300),true);
 // A failed step: the turn goes on, and only another failure brings the card back.
 a=setup('error');assert.equal(a.hook('PostToolUse',300),false);assert.equal(a.hook('PostToolUse',301,{error:true}),true);
 // A second wait recorded without a step in between.
 a=setup('waiting');a.c.state='unknown';assert.equal(a.hook('PreToolUse',300,{tool:'ask_question'}),true);
 // Nothing but the native summary reports these turns.
 a=setup('working');a.c.state='unknown';assert.equal(a.native('working',300),false);
 assert.equal(a.native('idle',400),false);assert.equal(a.native('working',500),true);
});

test('an idle action that cannot play is refused quietly, an undeclared one still throws',()=>{
 const spec={frames:[0],fps:1,loop:false,durationMs:1000};
 const scheduler=new ActionScheduler({actions:{idle:spec,wave:spec},fallback:'idle'} as any);
 assert.equal(scheduler.requestAction('wave',0).played,true);
 const {instance}=scheduler.current!;
 assert.equal(scheduler.requestAction('wave',500).played,false);assert.equal(scheduler.current!.instance,instance);
 assert.throws(()=>scheduler.playAction('wave',500),/播放中/);
 scheduler.setActivity('waiting');
 assert.equal(scheduler.requestAction('wave',2000).played,false);assert.equal(scheduler.current,undefined);
 assert.throws(()=>scheduler.playAction('wave',2000),/待處理/);
 for(const id of ['nope','toString'])assert.throws(()=>scheduler.requestAction(id,2000),/未宣告/);
});

test('per-conversation maps shrink with the conversations',()=>{
 const s=initial();s.conversations={kept:row('kept','done',1)};
 const dismissed=new Map([['kept',{}],['gone',{}]]),tools=new Map([['gone','x']]);
 pruneByConversation(s,dismissed,tools);
 assert.deepEqual([...dismissed.keys()],['kept']);assert.equal(tools.size,0);
});

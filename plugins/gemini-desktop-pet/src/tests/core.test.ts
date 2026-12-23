import test from 'node:test';import assert from 'node:assert/strict';import {initial,acknowledge,apply,activities,activitySummary,markUnconfirmed,migrate,notificationIds,preferred,reconcileActivity,ActionScheduler,validateCharacter,Character,PetEvent} from '../core';import {transform} from '../hook';
const cid='57e2d580-df43-4eda-b90f-a05b06594033';let seq=0;
function event(extra:Partial<PetEvent>={}):PetEvent{return {version:1,id:String(++seq),cid,at:Date.now()+seq,event:'PreInvocation',source:'hook',...extra};}
const character:Character={apiVersion:1,id:'test',name:'Test',image:'assets/test.png',columns:2,rows:2,cellWidth:100,cellHeight:100,anchor:[.5,1],hitbox:[0,0,1,1],fallback:'idle',actions:{idle:{frames:[0,1],fps:5,loop:true},wave:{frames:[2,3],fps:5,loop:false},waiting:{frames:[0],fps:5,loop:true}}};
test('background does not become complete without fullyIdle true',()=>{const s=initial();apply(s,event({event:'Stop'}));assert.equal(s.conversations[cid].state,'working');assert.equal(s.conversations[cid].caption,'背景執行中');apply(s,event({event:'Stop',fullyIdle:true}));assert.equal(s.conversations[cid].state,'done');});
test('duplicate and stale events cannot overwrite state',()=>{const s=initial(),e=event();assert.equal(apply(s,e),true);assert.equal(apply(s,e),false);assert.equal(apply(s,event({at:1,event:'Stop',fullyIdle:true})),false);assert.equal(s.conversations[cid].state,'thinking');});
test('priority and exclusion are per conversation',()=>{const s=initial();apply(s,event({event:'Stop',fullyIdle:true}));const second='9c65da71-b4c2-4ef0-961a-b5a3c853a725';apply(s,event({cid:second,event:'PreToolUse',tool:'request_user_input'}));assert.equal(activities(s)[0].cid,second);s.settings.excluded=[second];assert.equal(activities(s)[0].cid,cid);});
test('dismissed activity does not hide running task',()=>{const s=initial();apply(s,event());s.conversations[cid].draft='未送出';s.conversations[cid].dismissedAt=s.conversations[cid].at;assert.equal(activities(s).length,1);apply(s,event());assert.equal(activities(s).length,1);assert.equal(s.conversations[cid].draft,'未送出');});
test('migration drops persisted drafts and marks interrupted work unknown',()=>{const s=migrate({settings:{size:190},conversations:{[cid]:{state:'working',draft:'保留',at:3}}});assert.equal(s.conversations[cid].state,'unknown');assert.equal(s.conversations[cid].draft,'');assert.equal(s.settings.size,190);assert.throws(()=>migrate({schemaVersion:99}));});
test('older settings gain click effects and explicit opt-outs survive migration',()=>{
 const old=migrate({schemaVersion:3,settings:{size:190}}).settings;
 assert.equal(old.clickSquish,true);
 assert.equal(old.clickParticles,true);
 const optedOut=migrate({schemaVersion:3,settings:{clickSquish:false,clickParticles:false}}).settings;
 assert.equal(optedOut.clickSquish,false);
 assert.equal(optedOut.clickParticles,false);
 const malformed=migrate({schemaVersion:3,settings:{clickSquish:'false',clickParticles:null}}).settings;
 assert.equal(malformed.clickSquish,true);
 assert.equal(malformed.clickParticles,true);
});
test('private hook fields never reach emitted event',()=>{const e=transform({conversationId:cid,thinking:'SECRET-THINK',prompt:'SECRET-PROMPT',toolCall:{name:'X',args:{secret:'ARG-SECRET'}}},'PreToolUse');const output=JSON.stringify(e);assert.ok(!output.includes('SECRET'));assert.equal(e?.tool,'X');});
test('UI observation cannot override newer official event',()=>{const s=initial();apply(s,event({at:900}));assert.equal(apply(s,event({at:800,event:'VisibleState',source:'visible-ui',public:'waiting'})),false);assert.equal(s.conversations[cid].state,'thinking');});
test('invalid event boundaries do not create conversations',()=>{const s=initial();assert.equal(apply(s,event({cid:'../not-a-uuid'})),false);assert.equal(apply(s,{...event(),source:'private'} as any),false);assert.equal(Object.keys(s.conversations).length,0);});
test('action expires and returns to activity, waiting interrupts decoration',()=>{const a=new ActionScheduler(character);a.playAction('wave',0);assert.equal(a.resolve(100),'wave');assert.equal(a.resolve(600),'idle');a.playAction('wave');a.setActivity('waiting');assert.equal(a.resolve(),'waiting');assert.throws(()=>a.playAction('wave'));});
test('asset format rejects code/path escape and unavailable action',()=>{validateCharacter(character);assert.throws(()=>validateCharacter({...character,image:'assets/../../outside.png'}));assert.throws(()=>validateCharacter({...character,actions:{idle:{frames:[999],fps:5,loop:true}}}));const a=new ActionScheduler(character);assert.throws(()=>a.playAction('exec'));});

test('late public answer refreshes an existing completion notice without recreating cleared notices',()=>{const s=initial();apply(s,event({at:1000,event:'Stop',fullyIdle:true}));assert.equal(s.notices.length,1);apply(s,event({at:1100,event:'PublicProgress',source:'public-transcript',public:'Final public answer'}));assert.equal(s.notices[0].caption,'Final public answer');assert.equal(s.conversations[cid].state,'done');s.notices=[];apply(s,event({at:1200,event:'PublicProgress',source:'public-transcript',public:'Final public answer updated'}));assert.equal(s.notices.length,0);});
test('a refused action request is a result, not an exception, and plays nothing',()=>{
 for(const activity of ['waiting','error'] as const){
  const a=new ActionScheduler(character);a.setActivity(activity);
  assert.deepEqual(a.requestAction('wave',0),{played:false,reason:'優先顯示待處理狀態'});
  assert.equal(a.current,undefined);
 }
 const a=new ActionScheduler(character);
 assert.deepEqual(a.requestAction('wave',0),{played:true});
 const playing=a.current;
 assert.deepEqual(a.requestAction('wave',1),{played:false,reason:'特殊動作播放中'});
 assert.equal(a.current,playing);
 assert.deepEqual(a.requestAction('wave',600),{played:true});
});
test('an undeclared action is still a caller error, and playAction still throws every refusal',()=>{
 const a=new ActionScheduler(character);
 assert.throws(()=>a.requestAction('exec'),/角色未宣告此動作/);
 a.playAction('wave',0);
 assert.throws(()=>a.playAction('wave',1),/特殊動作播放中/);
 a.setActivity('waiting');
 assert.throws(()=>a.requestAction('exec'),/角色未宣告此動作/);
 assert.throws(()=>a.playAction('wave',1),/優先顯示待處理狀態/);
});
test('an unconfirmed tracked target yields to work in progress and is kept when nothing else runs',()=>{
 const second='9c65da71-b4c2-4ef0-961a-b5a3c853a725',s=initial();
 apply(s,event());apply(s,event({cid:second}));
 markUnconfirmed(s);
 assert.equal(s.trackedCid,cid);
 assert.equal(preferred(s)?.cid,cid);
 apply(s,event({cid:second,event:'PreToolUse',tool:'read_file'}));
 assert.equal(preferred(s)?.cid,second);
 assert.equal(activitySummary(s).primary?.state,'working');
 apply(s,event());
 assert.equal(preferred(s)?.cid,cid);
});
test('a finished tracked target hands over to the next working conversation',()=>{
 const second='9c65da71-b4c2-4ef0-961a-b5a3c853a725',third='00000000-0000-4000-8000-000000000003',s=initial();
 apply(s,event());apply(s,event({event:'Stop',fullyIdle:true}));
 apply(s,event({cid:second}));
 assert.equal(s.trackedCid,second);
 apply(s,event({cid:third}));
 assert.equal(preferred(s)?.cid,second);
 // A question does not end the tracked work.
 apply(s,event({cid:second,event:'PreToolUse',tool:'request_user_input'}));
 apply(s,event({cid:third}));
 apply(s,event({cid:second,event:'PostToolUse'}));
 apply(s,event({cid:third}));
 assert.equal(preferred(s)?.cid,second);
});
test('a replayed lifecycle is not a new event after its id left the bounded history',()=>{
 const second='9c65da71-b4c2-4ef0-961a-b5a3c853a725',s=initial(),wait=event({event:'PreToolUse',tool:'request_user_input'});
 apply(s,wait);acknowledge(s,cid,notificationIds(s,cid));
 for(let i=0;i<2000;i++)apply(s,event({cid:second,event:'PostToolUse'}));
 assert.equal(s.seen.includes(wait.id),false);
 for(const state of [s,migrate(structuredClone(s))]){
  markUnconfirmed(state);
  assert.equal(reconcileActivity(state,wait),true);
  assert.equal(state.conversations[cid].state,'waiting');
  assert.deepEqual(notificationIds(state,cid),[]);
  assert.equal(state.conversations[cid].history.length,1);
  assert.equal(apply(state,wait),false);
  // Another event can carry the same timestamp and is still new.
  assert.equal(apply(state,event({at:wait.at,event:'PostToolUse'})),true);
  assert.equal(state.conversations[cid].state,'thinking');
 }
});

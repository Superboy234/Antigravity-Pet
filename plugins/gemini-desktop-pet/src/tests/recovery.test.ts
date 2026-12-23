import test from 'node:test';import assert from 'node:assert/strict';
import {initial,apply,expireStaleActivity,reconcileActivity,markUnconfirmed,preferred,acknowledge,PetEvent} from '../core';
const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002',c='00000000-0000-4000-8000-000000000003';
const event=(cid:string,id:string,at:number,name:string,extra:Partial<PetEvent>={}):PetEvent=>({version:1,cid,id,at,event:name,source:'hook',...extra});

test('current lifecycle restores uncertain tasks without duplicate history, notices or changing the tracked target',()=>{
 const s=initial(),events=[event(a,'a',1000,'PreInvocation'),event(b,'b',1100,'PreToolUse',{tool:'request_user_input'}),event(c,'c',1200,'Stop',{fullyIdle:false})];
 for(const e of events)apply(s,e);const notices=s.notices.length,history=Object.values(s.conversations).map(c=>c.history.length);assert.equal(s.trackedCid,a);
 assert.equal(markUnconfirmed(s),true);assert.ok(Object.values(s.conversations).every(c=>c.state==='unknown'));
 for(const e of events)assert.equal(reconcileActivity(s,e),true);
 assert.deepEqual(Object.values(s.conversations).map(c=>c.state),['thinking','waiting','working']);assert.equal(s.notices.length,notices);assert.deepEqual(Object.values(s.conversations).map(c=>c.history.length),history);assert.equal(s.trackedCid,a);assert.equal(preferred(s)?.cid,b);
 acknowledge(s,b,s.notices.map(n=>n.id));assert.equal(preferred(s)?.cid,a);for(const e of events)assert.equal(reconcileActivity(s,e),false);
});

test('a new user turn clears the previous answer while an unconfirmed public flush never reuses it',()=>{
 const s=initial();apply(s,event(a,'old-stop',1000,'Stop',{fullyIdle:true,public:'old answer'}));
 apply(s,event(a,'new-turn',2000,'PreInvocation',{publicReset:true}));assert.equal(s.conversations[a].answer,'');
 apply(s,event(a,'new-stop',3000,'Stop',{fullyIdle:true,publicReset:true}));assert.equal(s.conversations[a].caption,'工作已完成');assert.equal(s.notices.at(-1)?.caption,'工作已完成');
 apply(s,event(a,'fresh-public',3500,'PublicProgress',{source:'public-transcript',public:'current answer'}));assert.equal(s.conversations[a].answer,'current answer');assert.equal(s.notices.at(-1)?.caption,'current answer');
});

test('empty restart cannot infer completion; a genuine missed Stop notifies once and stale snapshots cannot revert newer work',()=>{
 const s=initial(),start=event(a,'start',1000,'PreInvocation');apply(s,start);markUnconfirmed(s);assert.equal(s.conversations[a].state,'unknown');
 const stop=event(a,'stop',2000,'Stop',{fullyIdle:true});assert.equal(reconcileActivity(s,stop),true);assert.equal(s.conversations[a].state,'done');assert.equal(s.notices.length,1);assert.equal(reconcileActivity(s,stop),false);assert.equal(s.notices.length,1);
 const next=event(a,'next',3000,'PreInvocation');apply(s,next);markUnconfirmed(s);assert.equal(reconcileActivity(s,start),false);assert.equal(s.conversations[a].state,'unknown');reconcileActivity(s,next);assert.equal(s.conversations[a].state,'thinking');
});

test('visible waiting is reconciled after its hook, and never overrides terminal official state',()=>{
 const s=initial(),start=event(a,'start',1000,'PreInvocation'),visible=event(a,'waiting',1200,'VisibleState',{source:'visible-ui',public:'waiting'});apply(s,start);apply(s,visible);const count=s.notices.length;markUnconfirmed(s);
 reconcileActivity(s,start);reconcileActivity(s,visible);assert.equal(s.conversations[a].state,'waiting');assert.equal(s.notices.length,count);
 apply(s,event(a,'stop',1500,'Stop',{fullyIdle:true}));assert.equal(reconcileActivity(s,visible),false);assert.equal(s.conversations[a].state,'done');
});

test('a cleared visible wait stays unconfirmed across snapshot replay',()=>{
 const s=initial(),start=event(a,'start',1000,'PreInvocation');
 apply(s,start);apply(s,event(a,'wait',2000,'VisibleState',{source:'visible-ui',public:'waiting'}));
 const clear=event(a,'clear',3000,'VisibleState',{source:'visible-ui',public:'wait-cleared'});
 assert.equal(apply(s,clear),true);
 assert.equal(reconcileActivity(s,start),false);
 assert.equal(reconcileActivity(s,clear),false);
 assert.equal(s.conversations[a].state,'unknown');
 const fresh=event(a,'fresh',4000,'PreInvocation');
 assert.equal(apply(s,fresh),true);
 assert.equal(s.conversations[a].state,'thinking');
});

test('recovered nonterminal state does not claim live activity, and a late Stop preserves a newer turn',()=>{
 const s=initial();
 const recovered=event(a,'recovered',1000,'PreInvocation',{recovered:true});
 assert.equal(apply(s,recovered),true);
 assert.equal(s.conversations[a].state,'unknown');
 apply(s,event(a,'new-turn',3000,'PreInvocation'));
 const stop=event(a,'late-stop',2000,'Stop',{fullyIdle:true,lateTerminal:true});
 assert.equal(apply(s,stop),true);
 assert.equal(apply(s,stop),false);
 assert.equal(s.conversations[a].lifecycleAt,3000);
 assert.equal(s.conversations[a].state,'thinking');
 assert.deepEqual(s.notices.map(n=>[n.id,n.kind]),[['late-stop','done']]);
});

test('a turn whose Stop never arrived expires without a notice and the next hook revives it',()=>{
 const hour=3600000,now=100*hour,s=initial();
 const start=event(a,'start',now-hour-1,'PreInvocation');
 apply(s,start);apply(s,event(b,'fresh',now-hour,'PreInvocation'));apply(s,event(c,'background',now-hour-1,'Stop',{fullyIdle:false}));
 assert.equal(expireStaleActivity(s,now),true);
 assert.deepEqual([a,b,c].map(id=>s.conversations[id].state),['unknown','thinking','working']);
 assert.equal(s.notices.length,0);assert.equal(expireStaleActivity(s,now),false);
 // A bridge snapshot replays the same hook; the old turn expires again.
 assert.equal(reconcileActivity(s,start),true);assert.equal(s.conversations[a].state,'thinking');
 assert.equal(expireStaleActivity(s,now),true);assert.equal(s.conversations[a].state,'unknown');
 apply(s,event(a,'progress',now,'PostToolUse'));assert.equal(s.conversations[a].state,'thinking');
 assert.equal(expireStaleActivity(s,now),false);
 apply(s,event(b,'public',now,'PublicProgress',{source:'public-transcript',public:'text'}));
 assert.equal(expireStaleActivity(s,now+hour),true);assert.equal(s.conversations[b].state,'thinking');assert.equal(s.conversations[c].state,'unknown');
});

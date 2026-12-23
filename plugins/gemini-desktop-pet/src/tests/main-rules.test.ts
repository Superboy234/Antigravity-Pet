import assert from 'node:assert/strict';
import test from 'node:test';
import {apply,initial,markUnconfirmed,reconcileActivity,type PetEvent} from '../core';
import {activityDestination,addedNotice,composerTarget,replyMayUseComposer,requestedConversation} from '../main-rules';

const cid='00000000-0000-4000-8000-000000000001';

test('a quick chat only ever targets a conversation id or a new chat', () => {
 assert.equal(requestedConversation(cid),cid);
 for(const nothing of [undefined,null,'',0,false])assert.equal(requestedConversation(nothing),undefined);
 for(const wrong of ['not-a-uuid',[cid],{cid},1,true])
  assert.throws(()=>requestedConversation(wrong),/Invalid conversation/);
});

test('reconnecting announces a new notice once and never a restored one', () => {
 const s=initial();
 const waiting=(id:string,at:number):PetEvent=>({version:1,cid,id,at,event:'PreToolUse',source:'hook',tool:'request_user_input'});
 const reconcile=(e:PetEvent)=>{
  const prior=s.notices.at(-1)?.id;
  assert.equal(reconcileActivity(s,e),true);
  return addedNotice(s.notices,prior)?.id;
 };
 const first=waiting('first',1000);
 assert.equal(reconcile(first),'first');
 markUnconfirmed(s);
 assert.equal(reconcile(first),undefined);
 assert.equal(s.conversations[cid].state,'waiting');
 apply(s,{version:1,cid,id:'next',at:2000,event:'PreInvocation',source:'hook'});
 assert.equal(reconcile(waiting('second',3000)),'second');
});

test('an update without any notice announces nothing', () => {
 assert.equal(addedNotice([],undefined),undefined);
});

test('a failed card reply never takes over a quick chat in use for another conversation', () => {
 const other='00000000-0000-4000-8000-000000000002';
 assert.equal(replyMayUseComposer(undefined,cid),true);
 assert.equal(replyMayUseComposer(undefined,undefined),true);
 for(const inUse of [true,false])assert.equal(replyMayUseComposer({target:cid,inUse},cid),true);
 for(const target of [other,undefined]){
  assert.equal(replyMayUseComposer({target,inUse:true},cid),false);
  assert.equal(replyMayUseComposer({target,inUse:false},cid),true);
 }
 assert.equal(replyMayUseComposer({target:other,inUse:false},undefined),false);
});

test('a new chat never opens on the conversation of a hidden draft', () => {
 const other='00000000-0000-4000-8000-000000000002';
 assert.equal(composerTarget(cid,{fresh:true},false),undefined);
 assert.equal(composerTarget(cid,{},false),cid);
 assert.equal(composerTarget(cid,{cid:other},false),other);
 assert.equal(composerTarget(cid,{fresh:true},true),cid);
 assert.equal(composerTarget(cid,{cid:other},true),cid);
});

test('the card of a child conversation opens the same conversation as its notice', () => {
 const parent='00000000-0000-4000-8000-000000000002',s=initial();
 assert.equal(activityDestination(s.notices,cid,undefined),cid);
 assert.equal(activityDestination(s.notices,cid,parent),parent);
 apply(s,{version:1,cid,id:'done',at:1000,event:'Stop',source:'hook',fullyIdle:true});
 assert.equal(activityDestination(s.notices,cid,undefined),cid);
 s.notices[0].target={cid:parent};
 assert.equal(activityDestination(s.notices,cid,undefined),parent);
 assert.equal(activityDestination(s.notices,parent,undefined),parent);
});

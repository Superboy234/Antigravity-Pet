import assert from 'node:assert/strict';
import test from 'node:test';
import {apply,initial,toastExpired} from '../core';

const cid='00000000-0000-4000-8000-000000000001';
test('old results raise no toast, a wait does for as long as it is open',()=>{
 const s=initial(),hook=(event:string,at:number,extra={})=>apply(s,{version:1,id:event+at,cid,at,event,source:'hook',...extra});
 hook('Stop',1000,{fullyIdle:true});
 const done=s.notices[0];
 assert.equal(toastExpired(s,done,61000),false);assert.equal(toastExpired(s,done,61001),true);
 hook('PreToolUse',2000,{tool:'request_user_input'});
 const waiting=s.notices[1];
 assert.equal(waiting.kind,'waiting');assert.equal(toastExpired(s,waiting,9000000),false);
 s.conversations[cid].state='unknown';assert.equal(toastExpired(s,waiting,9000000),false);
 hook('PostToolUse',3000);assert.equal(toastExpired(s,waiting,3001),true);
});

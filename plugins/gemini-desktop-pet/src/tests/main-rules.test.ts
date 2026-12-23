import assert from 'node:assert/strict';
import test from 'node:test';
import {requestedConversation} from '../main-rules';

const cid='00000000-0000-4000-8000-000000000001';

test('a quick chat only ever targets a conversation id or a new chat', () => {
 assert.equal(requestedConversation(cid),cid);
 for(const nothing of [undefined,null,'',0,false])assert.equal(requestedConversation(nothing),undefined);
 for(const wrong of ['not-a-uuid',[cid],{cid},1,true])
  assert.throws(()=>requestedConversation(wrong),/Invalid conversation/);
});

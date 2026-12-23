import assert from 'node:assert/strict';
import test from 'node:test';
import {noReplies,replyReducer,type ReplyAction} from '../card-view';

const play = (...actions:ReplyAction[]) => actions.reduce(replyReducer,noReplies);
const shown = (state:ReturnType<typeof play>) => state.cid===null?undefined:state.drafts[state.cid];

test('opening the reply box of another conversation never shows text written for the first', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'open',cid:'b'});
  assert.equal(state.cid,'b');
  assert.equal(shown(state)?.text??'','');
  assert.equal(shown(replyReducer(state,{type:'open',cid:'a'}))?.text,'for A');
});

test('a send result only reaches the conversation it was sent to', () => {
  const sending = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'});
  assert.deepEqual(shown(sending),{text:'for B',error:'',sending:false});

  const failed = replyReducer(sending,{type:'failed',cid:'a',error:'unconfirmed'});
  assert.equal(failed.cid,'b');
  assert.deepEqual(shown(failed),{text:'for B',error:'',sending:false});
  assert.deepEqual(failed.drafts.a,{text:'for A',error:'unconfirmed',sending:false});

  const sent = replyReducer(sending,{type:'sent',cid:'a'});
  assert.equal(sent.cid,'b');
  assert.deepEqual(shown(sent),{text:'for B',error:'',sending:false});
  assert.equal(sent.drafts.a,undefined);
});

test('closing a reply box discards only its own draft, and a late result does not bring it back', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'},{type:'close',cid:'a'});
  assert.equal(state.cid,'b');
  assert.equal(shown(state)?.text,'for B');
  assert.equal(replyReducer(state,{type:'failed',cid:'a',error:'late'}),state);
  const closed = replyReducer(state,{type:'close',cid:'b'});
  assert.equal(closed.cid,null);
  assert.deepEqual(closed.drafts,{});
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {frontActivity,noReplies,replyReducer,type ActivityItem,type ReplyAction} from '../card-view';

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

test('closing a reply box discards only its own draft', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'},{type:'close',cid:'a'});
  assert.equal(state.cid,'b');
  assert.equal(shown(state)?.text,'for B');
  const closed = replyReducer(state,{type:'close',cid:'b'});
  assert.equal(closed.cid,null);
  assert.deepEqual(closed.drafts,{});
});

test('a reply whose card is covered or closed while sending returns with its text when the send fails', () => {
  const failed = {text:'for A',error:'refused',sending:false};
  for(const type of ['hide','close'] as const){
    const covered = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},{type,cid:'a'});
    const back = replyReducer(covered,{type:'failed',cid:'a',error:'refused'});
    assert.equal(back.cid,'a');
    assert.deepEqual(shown(back),failed);
    // The mini chat or menu is still open: the undelivered text waits for its card.
    assert.equal(replyReducer(back,{type:'hide',cid:'a'}),back);
    assert.deepEqual(replyReducer(back,{type:'close',cid:'a'}),noReplies);
    assert.deepEqual(replyReducer(covered,{type:'sent',cid:'a'}),noReplies);
  }
});

test('an undelivered reply waits until the reply box of another conversation is closed', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},{type:'close',cid:'a'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'},{type:'failed',cid:'a',error:'refused'});
  assert.equal(state.cid,'b');
  assert.deepEqual(shown(state),{text:'for B',error:'',sending:false});
  const next = replyReducer(state,{type:'close',cid:'b'});
  assert.equal(next.cid,'a');
  assert.equal(shown(next)?.text,'for A');
});

test('covering a card whose reply was never sent closes the reply as before', () => {
  assert.deepEqual(play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'x'},{type:'hide',cid:'a'}),noReplies);
});

test('the conversation being replied to stays in front unless a question is pending', () => {
  const a:ActivityItem = {cid:'a',status:'done',title:'a'}, b:ActivityItem = {cid:'b',status:'working',title:'b'};
  assert.equal(frontActivity([b,a],'a'),a);
  assert.equal(frontActivity([b,a],null),b);
  assert.equal(frontActivity([b],'a'),b);
  assert.equal(frontActivity([],'a'),undefined);
  const asking:ActivityItem = {...b,status:'waiting',question:{cid:'b',id:'q',question:'Run?',options:[]}};
  assert.equal(frontActivity([asking,a],'a'),asking);
});

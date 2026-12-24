import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {frontActivity,noReplies,replyReducer,type ReplyAction} from '../card-logic';
import {CardView,type ActivityItem} from '../card-view';
import {mountWindow} from './window-dom';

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

test('discarding a reply drops only its own draft', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'},{type:'discard',cid:'a'});
  assert.equal(state.cid,'b');
  assert.equal(shown(state)?.text,'for B');
  const closed = replyReducer(state,{type:'discard',cid:'b'});
  assert.equal(closed.cid,null);
  assert.deepEqual(closed.drafts,{});
});

test('a reply put away while sending keeps its text and error when the send fails, and stays closed', () => {
  const failed = {text:'for A',error:'refused',sending:false};
  for(const type of ['close','discard'] as const){
    const away = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},{type,cid:'a'});
    assert.equal(away.cid,null);
    const back = replyReducer(away,{type:'failed',cid:'a',error:'refused'});
    assert.equal(back.cid,null);
    assert.deepEqual(back.drafts.a,failed);
    const reopened = replyReducer(back,{type:'open',cid:'a'});
    assert.deepEqual(shown(reopened),failed);
    assert.deepEqual(replyReducer(reopened,{type:'close',cid:'a'}),back);
    assert.deepEqual(replyReducer(away,{type:'sent',cid:'a'}),noReplies);
  }
});

test('an undelivered reply never opens its box when another reply box is closed', () => {
  const state = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'for A'},{type:'send',cid:'a'},{type:'close',cid:'a'},
    {type:'open',cid:'b'},{type:'edit',cid:'b',text:'for B'},{type:'failed',cid:'a',error:'refused'});
  assert.equal(state.cid,'b');
  assert.deepEqual(shown(state),{text:'for B',error:'',sending:false});
  const next = replyReducer(state,{type:'close',cid:'b'});
  assert.equal(next.cid,null);
  assert.equal(next.drafts.a.text,'for A');
});

const item = (cid:string):ActivityItem => ({cid,status:'working',title:cid});

/** Mounts the real card. `finish` answers the reply being sent; `focus` lists the card-focus requests. */
async function mountCard(...cids:string[]) {
  const focus:boolean[] = [], banner:string[] = [], sent:any[] = [];
  let finish:(result:unknown)=>void = () => {};
  const view = await mountWindow((operation,value) => {
    if(operation==='card-focus')focus.push(value.focusable);
    if(operation==='inline-reply')sent.push(value);
    if(operation==='inline-reply')return new Promise(resolve => { finish = resolve; });
  });
  const show = (activities:ActivityItem[],extra={}) => view.render(createElement(CardView,{onError(error:Error){ banner.push(error.message); },data:{
    state:{settings:{notifications:true},notices:[]},activities,...extra}}));
  await show(cids.map(item));
  return {...view,focus,banner,sent,show,finish:(result:unknown) => view.settle(() => finish(result))};
}

test('a late send failure is shown on the closed card without taking the focus', async () => {
  const view = await mountCard('a','b');
  await view.press('追問回覆');
  await view.type(view.field()!,'for A');
  await view.submit(view.field()!);
  await view.emit('outside');
  assert.equal(view.fields(),0);
  // Another task has moved to the front by the time the result arrives.
  await view.show([item('b'),item('a')]);
  await view.finish({ok:false,error:'refused'});
  assert.equal(view.fields(),0);
  assert.deepEqual(view.focus,[false,true,false]);
  assert.deepEqual(view.alerts(),['refused']);
  assert.equal(view.host.all('STRONG')[0].textContent,'a');
  assert.deepEqual(view.banner,[]);

  await view.press('追問回覆');
  assert.equal(view.field()!.props.value,'for A');
  assert.deepEqual(view.alerts(),['refused']);
  await view.unmount();
});

test('a late send failure whose card is gone is still reported, and waits on the card', async () => {
  const view = await mountCard('a','b');
  await view.press('追問回覆');
  await view.type(view.field()!,'for A');
  await view.submit(view.field()!);
  await view.show([item('b')]);
  await view.finish({ok:false,error:'refused'});
  assert.deepEqual(view.banner,['refused']);
  assert.deepEqual(view.alerts(),[]);
  await view.show([item('b'),item('a')]);
  assert.deepEqual(view.alerts(),['refused']);
  await view.unmount();
});

test('a send failure while the reply box is open is shown in the box', async () => {
  const view = await mountCard('a');
  await view.press('追問回覆');
  await view.type(view.field()!,'for A');
  await view.submit(view.field()!);
  await view.finish({ok:false,error:'refused'});
  assert.equal(view.field()!.props.value,'for A');
  assert.deepEqual(view.alerts(),['refused']);
  assert.deepEqual(view.focus,[false,true]);
  await view.unmount();
});

test('sending a reply again names its unconfirmed send, but only while the words are the same', async () => {
  const view = await mountCard('a');
  const send = async (result:object) => { await view.submit(view.field()!); await view.finish(result); };
  await view.press('追問回覆');
  await view.type(view.field()!,'for A');
  await send({ok:false,error:'unconfirmed',operationId:'send-1'});
  await view.type(view.field()!,'for A and more');
  await send({ok:false,error:'waiting'});
  await view.type(view.field()!,'for A ');
  await send({ok:false,error:'waiting'});
  await send({ok:true});
  assert.deepEqual(view.sent.map(p => p.retryOf),[undefined,undefined,'send-1','send-1']);
  // Written again after it was delivered: a new message.
  await view.press('追問回覆');
  await view.type(view.field()!,'for A');
  await send({ok:true});
  assert.equal(view.sent.at(-1).retryOf,undefined);
  await view.unmount();
});

test('putting a reply box away keeps what was typed, and nothing for an empty box', () => {
  const away = play({type:'open',cid:'a'},{type:'edit',cid:'a',text:'x'},{type:'close',cid:'a'});
  assert.equal(away.cid,null);
  assert.equal(shown(replyReducer(away,{type:'open',cid:'a'}))?.text,'x');
  assert.deepEqual(play({type:'open',cid:'a'},{type:'edit',cid:'a',text:' '},{type:'close',cid:'a'}),noReplies);
});

test('a click elsewhere, the menu or a card that leaves keeps the reply; closing the box or the card drops it', async () => {
  const view = await mountCard('a');
  const interruptions:Array<() => Promise<unknown>> = [
    () => view.emit('outside'),
    async () => { await view.show([item('a')],{menuOpen:true}); await view.show([item('a')]); },
    async () => { await view.show([]); await view.show([item('a')]); },
  ];
  await view.press('追問回覆');
  await view.type(view.field()!,'half typed');
  for(const interrupt of interruptions){
    await interrupt();
    assert.equal(view.fields(),0);
    await view.press('追問回覆');
    assert.equal(view.field()!.props.value,'half typed');
  }
  const drops:Array<() => Promise<unknown>> = [
    () => view.press('關閉追問輸入框'),
    () => view.settle(() => view.field()!.props.onKeyDown({key:'Escape',preventDefault(){},stopPropagation(){}})),
    async () => { await view.press('忽略此活動提示'); await view.show([]); await view.show([item('a')]); },
  ];
  for(const drop of drops){
    await view.type(view.field()!,'not wanted');
    await drop();
    assert.equal(view.fields(),0);
    await view.press('追問回覆');
    assert.equal(view.field()!.props.value,'');
  }
  await view.unmount();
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

import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {draftBelongsElsewhere,menuHoldsSend,mergeFallbackDraft,MiniView} from '../mini-view';
import {mountWindow} from './window-dom';

test('a typed @ or / that matches nothing does not hold Enter and Send', () => {
  const noMatch = {typed:true,loaded:true,selectable:false};
  assert.equal(menuHoldsSend('operation',noMatch), false);
  assert.equal(menuHoldsSend('mention',noMatch), false);
});

test('an open menu holds Enter and Send while a choice is possible or expected', () => {
  assert.equal(menuHoldsSend('mention',{typed:true,loaded:true,selectable:true}), true);
  assert.equal(menuHoldsSend('operation',{typed:true,loaded:false,selectable:false}), true);
  assert.equal(menuHoldsSend('mention',{typed:false,loaded:true,selectable:false}), true);
  assert.equal(menuHoldsSend('project',{typed:true,loaded:true,selectable:false}), true);
  assert.equal(menuHoldsSend('prompt',{typed:true,loaded:true,selectable:false}), true);
  assert.equal(menuHoldsSend(null,{typed:false,loaded:false,selectable:false}), false);
});

test('a card reply handed over to the mini chat is added to a kept draft', () => {
  assert.equal(mergeFallbackDraft('草稿A','請順便跑測試'), '草稿A\n請順便跑測試');
  assert.equal(mergeFallbackDraft('草稿A\n','請順便跑測試'), '草稿A\n請順便跑測試');
  assert.equal(mergeFallbackDraft('','請順便跑測試'), '請順便跑測試');
  assert.equal(mergeFallbackDraft(' \n','請順便跑測試'), '請順便跑測試');
});

test('a draft stays behind when the mini chat turns to another conversation', () => {
  assert.equal(draftBelongsElsewhere({target:'x'},{target:undefined}), true);
  assert.equal(draftBelongsElsewhere({target:'x'},{target:'y'}), true);
  assert.equal(draftBelongsElsewhere({target:undefined},{target:'x'}), true);
  assert.equal(draftBelongsElsewhere({target:'x'},{target:'x'}), false);
});

test('a draft follows the conversation that its own first message created', () => {
  const receipt = (operationId:string,status:string) => ({operationId,status});
  assert.equal(draftBelongsElsewhere({target:undefined,receipt:receipt('1','pending')},{target:'x',receipt:receipt('1','confirmed')}), false);
  assert.equal(draftBelongsElsewhere({target:undefined,receipt:receipt('1','unknown')},{target:'x',receipt:receipt('1','confirmed')}), false);
  // An earlier chat created from here is another conversation by now.
  assert.equal(draftBelongsElsewhere({target:undefined,receipt:receipt('1','confirmed')},{target:'x',receipt:receipt('1','confirmed')}), true);
});

const X = '00000000-0000-4000-8000-000000000001', Y = '00000000-0000-4000-8000-000000000002';

/** Mounts the real quick chat. `update` is a broadcast; `leave` clicks elsewhere and returns the close request. `sent` answers a send. */
async function mountMini(target?:string,sent:() => unknown=() => ({ok:true})) {
  let data:any = {miniOpen:true,miniTarget:target,bridgeGeneration:1,health:{bridge:{ok:true}},
    layout:{area:{x:0,y:0,width:1000,height:800},scaleFactor:1},
    capabilities:{send:true,createWithoutProject:true,projectRouter:{},nativePlus:{}},
    state:{settings:{reducedMotion:true},conversations:{},notices:[]}};
  let closed:unknown;
  const view = await mountWindow((operation,value) => {
    if(operation==='mini-close')closed = value;
    if(operation==='send')return sent();
    return {ok:true};
  });
  const update = (change:object) => {
    data = {...data,...change};
    return view.render(createElement(MiniView,{data}));
  };
  await update({});
  return {...view,update,text:() => view.field()!.props.value,write:(value:string) => view.type(view.field()!,value),
    leave:async () => { closed = undefined; await view.emit('outside'); return closed; }};
}

test('a chat finished empty turns back to the draft that was set aside last', async () => {
  const view = await mountMini(X);
  await view.write('for X');
  assert.deepEqual(await view.leave(),{keepDraft:true});
  await view.update({miniTarget:undefined});
  assert.equal(view.text(),'');
  await view.write('for a new chat');
  await view.update({miniTarget:Y});
  // The new chat was set aside last, and it has no conversation id.
  assert.deepEqual(await view.leave(),{keepDraft:true,finished:true,next:undefined});
  await view.update({miniTarget:undefined});
  assert.equal(view.text(),'for a new chat');
  await view.write('');
  assert.deepEqual(await view.leave(),{keepDraft:true,finished:true,next:X});
  await view.update({miniTarget:X});
  assert.equal(view.text(),'for X');
  await view.write('');
  assert.equal(await view.leave(),undefined);
  await view.unmount();
});

test('failed card replies join their own conversation, even with the same words twice', async () => {
  const view = await mountMini(X);
  await view.write('for X');
  await view.update({miniTarget:Y,miniDraft:'continue'});
  assert.equal(view.text(),'continue');
  await view.update({miniTarget:X,miniDraft:'continue'});
  assert.equal(view.text(),'for X\ncontinue');
  await view.update({miniTarget:Y,miniDraft:undefined});
  assert.equal(view.text(),'continue');
  await view.unmount();
});

test('a confirmed send leaves only the card reply that joined its draft', async () => {
  const receipt = (status:string) => ({operationId:'send-x',target:X,cid:X,status});
  const view = await mountMini(X,() => ({status:'unknown',id:'send-x'}));
  await view.write('for X');
  await view.press('傳送訊息');
  await view.update({receipt:receipt('unknown'),miniUnknown:true});
  await view.update({miniDraft:'from the card'});
  assert.equal(view.text(),'for X\nfrom the card');
  await view.update({receipt:receipt('confirmed'),miniUnknown:false});
  assert.equal(view.text(),'from the card');
  await view.unmount();
});

test('two unconfirmed sends each clear their own draft once they are confirmed', async () => {
  const receipt = (id:string,cid:string,status:string) => ({operationId:id,target:cid,cid,status});
  let id = 'send-x';
  const view = await mountMini(X,() => ({status:'unknown',id}));
  await view.write('for X');
  await view.press('傳送訊息');
  await view.update({receipt:receipt('send-x',X,'unknown'),miniUnknown:true});
  assert.equal(view.text(),'for X');
  id = 'send-y';
  await view.update({miniTarget:Y,receipt:undefined,miniUnknown:false});
  await view.write('for Y');
  await view.press('傳送訊息');
  await view.update({receipt:receipt('send-y',Y,'unknown'),miniUnknown:true});
  // The first one was confirmed meanwhile. Its text must not be there to be sent again.
  await view.update({miniTarget:X,receipt:receipt('send-x',X,'confirmed'),miniUnknown:false});
  assert.equal(view.text(),'');
  await view.update({miniTarget:Y,receipt:receipt('send-y',Y,'unknown'),miniUnknown:true});
  assert.equal(view.text(),'for Y');
  await view.update({receipt:receipt('send-y',Y,'confirmed'),miniUnknown:false});
  assert.equal(view.text(),'');
  await view.unmount();
});

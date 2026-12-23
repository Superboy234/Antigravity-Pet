import assert from 'node:assert/strict';
import test from 'node:test';
import {draftBelongsElsewhere,menuHoldsSend,mergeFallbackDraft} from '../mini-view';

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

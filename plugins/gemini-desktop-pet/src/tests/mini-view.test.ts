import assert from 'node:assert/strict';
import test from 'node:test';
import {menuHoldsSend} from '../mini-view';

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

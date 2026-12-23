import assert from 'node:assert/strict';
import test from 'node:test';
import {idleAction} from '../idle-action';

const pet=(extra:object={})=>({active:0,blocked:false,visible:true,character:{id:'a',actions:{idle:{},wave:{},look:{}}},...extra});

test('the idle timer picks a declared idle action only while the pet is free', () => {
 assert.equal(idleAction(pet(),0),'wave');
 assert.equal(idleAction(pet(),.99),'look');
 assert.equal(idleAction(pet({active:1}),0),undefined);
 assert.equal(idleAction(pet({visible:false}),0),undefined);
 assert.equal(idleAction(pet({character:{id:'a',actions:{idle:{}}}}),0),undefined);
});

test('the idle timer asks for nothing while the scheduler would refuse it', () => {
 // A failed task that is no longer active leaves the active count at 0 for as long as it is listed.
 assert.equal(idleAction(pet({blocked:true}),0),undefined);
});

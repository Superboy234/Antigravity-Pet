import assert from 'node:assert/strict';
import test from 'node:test';
import {idleAction} from '../idle-action';

const frame=(extra:object={})=>({activeCount:0,actionBlocked:false,state:{settings:{visible:true}},
 character:{actions:{idle:{},wave:{},look:{}}},...extra});

test('the idle timer picks a declared idle action only while the pet is free', () => {
 assert.equal(idleAction(frame(),false,0),'wave');
 assert.equal(idleAction(frame(),false,.99),'look');
 assert.equal(idleAction(frame(),true,0),undefined);
 assert.equal(idleAction(frame({activeCount:1}),false,0),undefined);
 assert.equal(idleAction(frame({state:{settings:{visible:false}}}),false,0),undefined);
 assert.equal(idleAction(frame({character:{actions:{idle:{}}}}),false,0),undefined);
});

test('the idle timer asks for nothing while the scheduler would refuse it', () => {
 // A failed task that is no longer active leaves activeCount at 0 for as long as it is listed.
 assert.equal(idleAction(frame({actionBlocked:true}),false,0),undefined);
});

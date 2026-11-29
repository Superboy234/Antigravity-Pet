import test from 'node:test';import assert from 'node:assert/strict';import {VisibilityGate} from '../visibility';
test('overlapping capture and lock preserve initial visibility until both end',()=>{const gate=new VisibilityGate<string>();gate.suppress('capture',{main:true,panel:'settings',mini:'draft'});gate.suppress('lock',{main:false});assert.equal(gate.resume('capture'),undefined);assert.equal(gate.active,true);assert.deepEqual(gate.resume('lock'),{main:true,panel:'settings',mini:'draft'});assert.equal(gate.active,false);assert.equal(gate.resume('lock'),undefined);});
test('repeated capture extends suppression without overwriting visible-window snapshot',()=>{const gate=new VisibilityGate<number>();gate.suppress('capture',{main:true,mini:7});gate.suppress('capture',{main:false});assert.deepEqual(gate.resume('capture'),{main:true,mini:7});});
test('showing the main window is deferred until both locks and capture clear',()=>{
 const gate=new VisibilityGate<string>();
 assert.equal(gate.deferMain(),false);
 gate.suppress('lock',{main:false});
 gate.suppress('capture',{main:false,panel:'ignored'});
 assert.equal(gate.deferMain(),true);
 assert.equal(gate.resume('lock'),undefined);
 assert.deepEqual(gate.resume('capture'),{main:true});
 assert.equal(gate.deferMain(),false);
});
test('explicit auxiliary open during suppression replaces stale reference without inventing main visibility',()=>{const gate=new VisibilityGate<string>();assert.equal(gate.defer('mini','before'),false);gate.suppress('lock',{main:false,mini:'old'});assert.equal(gate.defer('mini','new'),true);assert.deepEqual(gate.resume('lock'),{main:false,mini:'new'});});
test('capture restores focus only to the original mini, and an overlapping lock clears that intent',()=>{
 const gate=new VisibilityGate<string>();
 gate.suppress('capture',{main:true,mini:'original',focusedMini:'original'});
 gate.suppress('capture',{main:false});
 assert.equal(gate.resume('capture')?.focusedMini,'original');
 gate.suppress('capture',{main:true,mini:'original',focusedMini:'original'});
 gate.defer('mini','replacement');
 assert.deepEqual(gate.resume('capture'),{main:true,mini:'replacement'});
 gate.suppress('capture',{main:true,mini:'original',focusedMini:'original'});
 gate.suppress('lock',{main:false});
 assert.equal(gate.resume('lock'),undefined);
 assert.deepEqual(gate.resume('capture'),{main:true,mini:'original'});
});

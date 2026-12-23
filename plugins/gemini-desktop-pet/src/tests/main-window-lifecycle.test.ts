import assert from 'node:assert/strict';
import test from 'node:test';
import {acquireInstanceLock,crashReloadDelay} from '../window-lifecycle';

function clock(){let time=0;return {now:()=>time,sleep:(ms:number)=>{time+=ms;}};}

test('a managed launch outlasts a quitting owner but not a healthy one',()=>{
 let tries=0;
 const {now,sleep}=clock();
 assert.equal(acquireInstanceLock(()=>++tries===5,{waitMs:6000,now,sleep}),true);assert.equal(now(),1000);
 tries=0;const second=clock();
 assert.equal(acquireInstanceLock(()=>{tries++;return false;},{waitMs:6000,...second}),false);
 assert.equal(second.now(),6000);assert.equal(tries,25);
});

test('a manual launch does not wait, and an orphaned one stops at once',()=>{
 const sleep=()=>assert.fail('must not wait');
 assert.equal(acquireInstanceLock(()=>false,{sleep}),false);
 assert.equal(acquireInstanceLock(()=>false,{waitMs:6000,hostGone:()=>true,sleep}),false);
});

test('renderer crashes reload at once, then after a wait, then stop',()=>{
 const crashes:number[]=[];
 assert.equal(crashReloadDelay(crashes,1000),0);
 assert.equal(crashReloadDelay(crashes,2000),10000);
 assert.equal(crashReloadDelay(crashes,12500),0);
 assert.equal(crashReloadDelay(crashes,13000),10000);
 assert.equal(crashReloadDelay(crashes,23500),0);
 assert.equal(crashReloadDelay(crashes,24000),undefined);
 assert.equal(crashReloadDelay(crashes,24000+600001),0);
});

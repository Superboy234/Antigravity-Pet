import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import Module from 'node:module';
import test from 'node:test';
import {initial,type Notice} from '../core';
import {ForegroundTracker} from '../foreground';

process.env.GEMINI_PET_TEST='1';
const cid='00000000-0000-4000-8000-000000000001';
const toasts:any[]=[];let supported=true;
class Toast extends EventEmitter {static isSupported(){return supported;}constructor(readonly options:any){super();}show(){toasts.push(this);}}
const load=(Module as any)._load;
(Module as any)._load=function(request:string,...rest:unknown[]){return request==='electron'?{Notification:Toast}:load.call(this,request,...rest);};
const {SystemNotices}=require('../system-notices') as typeof import('../system-notices');
(Module as any)._load=load;

function setup(){
 toasts.length=0;supported=true;
 const state=initial(),foreground=new ForegroundTracker(),opened:string[]=[],health:string[]=[];
 const notices=new SystemNotices({state:()=>state,foreground,open:async n=>{opened.push(n.id);throw Error('closed');},setHealth:(source,_,code)=>health.push(source+':'+code)});
 const add=(id:string,kind:Notice['kind']='done')=>{const n:Notice={id,cid,at:Date.now(),kind,title:'',caption:''};state.notices.push(n);notices.queue(n);return n;};
 return {state,foreground,notices,opened,health,add};
}

test('a toast waits for the next foreground sample, or 4.5 seconds without one',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_000_000});
 const {add}=setup();
 add('a');t.mock.timers.tick(4499);assert.equal(toasts.length,0);
 t.mock.timers.tick(1);assert.equal(toasts.length,1);assert.equal(toasts[0].options.body,'有工作已完成');
});

test('a sample shows waiting toasts at once, except for the conversation in view',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_000_000});
 const {foreground,notices,add}=setup();
 add('a');t.mock.timers.tick(10);
 foreground.accept({ok:true,foreground:true,cid,observedAt:Date.now()});notices.foregroundSampled();
 assert.equal(toasts.length,0);
 t.mock.timers.tick(10);add('b','error');t.mock.timers.tick(10);
 foreground.accept({ok:true,foreground:false,observedAt:Date.now()});notices.foregroundSampled();
 assert.deepEqual(toasts.map(toast=>toast.options.body),['有工作發生錯誤']);
 t.mock.timers.tick(10000);assert.equal(toasts.length,1);
});

test('settings, a cleared notice and quitting all withhold the toast',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_000_000});
 const {state,notices,add}=setup();
 state.settings.systemNotifications=false;add('off');state.settings.systemNotifications=true;
 supported=false;add('unsupported');supported=true;
 state.settings.notificationTypes=['error'];add('type');
 add('cleared','error');state.notices=[];
 t.mock.timers.tick(5000);add('late','error');notices.close();t.mock.timers.tick(5000);
 assert.equal(toasts.length,0);
});

test('a click opens the notice and reports a failure, but does nothing while quitting',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_000_000});
 const {notices,add,opened,health}=setup();
 add('a');t.mock.timers.tick(4500);toasts[0].emit('click');await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(opened,['a']);assert.deepEqual(health,['navigation:open-failed']);
 notices.close();toasts[0].emit('click');assert.deepEqual(opened,['a']);
});

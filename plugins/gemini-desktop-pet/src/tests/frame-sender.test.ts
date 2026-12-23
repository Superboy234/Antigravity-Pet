import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import Module from 'node:module';
import test from 'node:test';
import {FrameSender,windowConstants} from '../frames';

const base={version:'1',buildHash:'',character:{id:'cat',actions:{idle:1}},characters:[{id:'cat',name:'Cat'}],avatarDataUri:'data:x'};
const health=(at:number,ok=true)=>({bridge:{ok,at,code:'connected'}});
function setup(){
 const sent:any[][]=[],target={};
 return {sent,target,sender:new FrameSender<object>((_,...message)=>sent.push(message))};
}
const channels=(sent:any[][])=>sent.splice(0).map(m=>m[0]);

test('each window receives only the constants its view reads',()=>{
 const keys=(role:Parameters<typeof windowConstants>[0])=>Object.keys(windowConstants(role,base)).sort();
 assert.deepEqual(keys('card'),['buildHash','version']);assert.deepEqual(keys('mini'),['buildHash','version']);
 assert.deepEqual(keys('overlay'),['buildHash','character','version']);
 assert.deepEqual(keys('companion'),['avatarDataUri','buildHash','version']);
 assert.deepEqual(keys('settings'),['avatarDataUri','buildHash','character','characters','version']);
});

test('constants precede the first frame and are repeated only when they change or the document does',()=>{
 const {sent,target,sender}=setup(),constants=(extra={})=>windowConstants('settings',{...base,characters:[...base.characters],...extra});
 sender.deliver(target,constants(),{health:health(1),n:1});assert.deepEqual(channels(sent),['pet:constants','pet:state']);
 sender.deliver(target,constants(),{health:health(1),n:2});assert.deepEqual(channels(sent),['pet:state']);
 sender.deliver(target,constants({character:{id:'dog',actions:{}}}),{health:health(1),n:2});assert.deepEqual(channels(sent),['pet:constants','pet:state']);
 sender.forget(target);
 sender.deliver(target,constants({character:{id:'dog',actions:{}}}),{health:health(1),n:2});assert.deepEqual(channels(sent),['pet:constants','pet:state']);
});

test('an unchanged frame is skipped until the renderer holds something else',()=>{
 const {sent,target,sender}=setup(),other={};
 const send=(at=1,ok=true,times=false,to:object=target)=>sender.deliver(to,{},{health:health(at,ok),n:1},times);
 assert.equal(send(),true);assert.equal(send(),false);
 assert.equal(send(2),false);assert.equal(send(2,false),true);
 assert.equal(send(2,false,true),true);assert.equal(send(3,false,true),true);
 sender.invalidate(target);sent.length=0;
 assert.equal(send(3,false,true),true);assert.deepEqual(channels(sent),['pet:state']);
 assert.equal(send(1,true,false,other),true);
});

test('a failed send is not remembered as delivered',()=>{
 let fail=true;const sent:string[]=[],target={};
 const sender=new FrameSender<object>((_,channel)=>{if(fail)throw Error('gone');sent.push(channel);});
 assert.throws(()=>sender.deliver(target,{},{health:{}}));fail=false;
 assert.equal(sender.deliver(target,{},{health:{}}),true);assert.deepEqual(sent,['pet:constants','pet:state']);
});

test('the preload merges constants, ignores frames from another document and passes complete frames through',()=>{
 const ipcRenderer=new EventEmitter();let api:any;
 const load=(Module as any)._load;
 (Module as any)._load=function(request:string,...rest:unknown[]){
  return request==='electron'?{ipcRenderer,webUtils:{},contextBridge:{exposeInMainWorld:(_:string,value:unknown)=>{api=value;}}}:load.call(this,request,...rest);
 };
 try{require('../preload');}finally{(Module as any)._load=load;}
 assert.deepEqual(Object.keys(api),['invoke','onFileTransfer','on']);
 const seen:unknown[]=[],off=api.on('state',(value:unknown)=>seen.push(value));
 ipcRenderer.emit('pet:state',{},{n:0},7);assert.deepEqual(seen,[]);
 ipcRenderer.emit('pet:constants',{},{revision:7,constants:{character:'cat'}});
 ipcRenderer.emit('pet:state',{},{n:1},7);
 ipcRenderer.emit('pet:state',{},{n:2},8);
 ipcRenderer.emit('pet:state',{},{n:3,character:'mock'});
 assert.deepEqual(seen,[{character:'cat',n:1},{n:3,character:'mock'}]);
 const visible:unknown[]=[];api.on('visibility',(value:unknown)=>visible.push(value));
 ipcRenderer.emit('pet:visibility',{},undefined);ipcRenderer.emit('pet:visibility',{},false);assert.deepEqual(visible,[undefined,false]);
 off();ipcRenderer.emit('pet:state',{},{n:4},7);assert.equal(seen.length,2);
 assert.throws(()=>api.on('constants',()=>{}),/Unsupported event/);
});

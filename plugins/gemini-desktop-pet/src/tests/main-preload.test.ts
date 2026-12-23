import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import Module from 'node:module';
import test,{after} from 'node:test';
import {transferPlan} from '../file-transfer';

const listeners=new Map<string,(event:any)=>unknown>(),invoked:any[][]=[];
class Element {closest(){return this;}}
class HTMLTextAreaElement extends Element {}
class ClipboardEvent {isTrusted=true;prevented=false;target=new HTMLTextAreaElement();constructor(public clipboardData:unknown){}preventDefault(){this.prevented=true;}}
class DragEvent {}
const page={Element,HTMLTextAreaElement,ClipboardEvent,DragEvent,
 document:{addEventListener:(name:string,handler:any)=>listeners.set(name,handler),removeEventListener(){}}};
Object.assign(globalThis,page);
let pet:any;
const load=(Module as any)._load;
(Module as any)._load=function(request:string,...rest:unknown[]){
 return request==='electron'?{contextBridge:{exposeInMainWorld:(_:string,api:unknown)=>{pet=api;}},
  webUtils:{getPathForFile:(file:any)=>file.localPath??''},
  ipcRenderer:Object.assign(new EventEmitter(),{invoke:async(...args:unknown[])=>{invoked.push(args);return {item:{id:'1'}};}})}:load.call(this,request,...rest);
};
require('../preload');
after(()=>{(Module as any)._load=load;for(const name of Object.keys(page))delete (globalThis as any)[name];});

const picture={name:'image.png',type:'image/png',size:3,arrayBuffer:async()=>new ArrayBuffer(3)};
async function paste(files:unknown[],text:string,slots:number|{slots:number;code?:string}){
 const reports:any[]=[];invoked.length=0;
 const stop=pet.onFileTransfer((source:any,hasText:boolean)=>transferPlan({source,hasText,slots}),(value:unknown)=>reports.push(value));
 const event=new ClipboardEvent({files,getData:()=>text});
 await listeners.get('paste')!(event);stop();
 return {prevented:event.prevented,reports,transfers:invoked.filter(call=>call[1]==='attach-transfer').length};
}

test('text copied together with its picture is pasted as text',async()=>{
 assert.deepEqual(await paste([picture],'A1\tB1',5),{prevented:false,reports:[],transfers:0});
 assert.deepEqual(await paste([picture],'A1\tB1',0),{prevented:false,reports:[],transfers:0});
});

test('a picture alone and a copied file are still attached',async()=>{
 assert.equal((await paste([picture],'',5)).transfers,1);
 const file=await paste([{...picture,localPath:'C:\\a.png'}],'C:\\a.png',5);
 assert.equal(file.transfers,1);assert.equal(file.prevented,true);
});

test('no room is explained when the page gives a reason and stays silent for a plain number',async()=>{
 assert.deepEqual((await paste([picture],'',0)).reports,[]);
 assert.deepEqual((await paste([picture],'',{slots:0,code:'media-limit'})).reports,[{busy:false,items:[],code:'media-limit'}]);
 assert.equal((await paste([picture],'',{slots:1})).transfers,1);
 // Text next to a picture is pasted as text, so there is nothing to explain.
 assert.deepEqual(await paste([picture],'A1',{slots:0,code:'media-limit'}),{prevented:false,reports:[],transfers:0});
 // Copied files bring their names as text and are still files.
 assert.deepEqual((await paste([{...picture,localPath:'C:\\a.png'}],'C:\\a.png',{slots:0,code:'media-limit'})).reports,[{busy:false,items:[],code:'media-limit'}]);
});

test('a drop never opens in the window, and one with no room says why',async()=>{
 const drop=async(name:string,slots:number|{slots:number;code?:string})=>{
  const reports:any[]=[],stop=pet.onFileTransfer((source:any,hasText:boolean)=>transferPlan({source,hasText,slots}),(value:unknown)=>reports.push(value));
  const dataTransfer={files:[picture],types:['Files'],getData:()=>'',dropEffect:''};
  const event=Object.assign(new DragEvent(),{isTrusted:true,prevented:false,target:new Element(),dataTransfer,preventDefault(){this.prevented=true;}});
  await listeners.get(name)!(event);stop();
  return {prevented:event.prevented,reports,effect:dataTransfer.dropEffect};
 };
 const refused={slots:0,code:'media-limit'};
 assert.deepEqual(await drop('drop',refused),{prevented:true,reports:[{busy:false,items:[],code:'media-limit'}],effect:''});
 assert.deepEqual(await drop('drop',0),{prevented:true,reports:[],effect:''});
 assert.equal((await drop('dragover',refused)).effect,'copy');
 assert.equal((await drop('dragover',0)).effect,'none');
 assert.equal((await drop('dragover',2)).effect,'copy');
});

test('the page cannot request an attachment by path',async()=>{
 invoked.length=0;
 await assert.rejects(pet.invoke('attach-transfer',{source:'drop',path:'C:\\secret.txt'}));
 assert.deepEqual(invoked,[]);
 await pet.invoke('mini-ready');assert.equal(invoked.length,1);
});

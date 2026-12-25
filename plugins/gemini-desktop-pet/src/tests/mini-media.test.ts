import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import test,{beforeEach} from 'node:test';

const requests:Array<{op:string;params:any}>=[];
let caps:any,reply:(op:string,params:any)=>any;
const load=(Module as any)._load;
(Module as any)._load=function(request:string,...rest:unknown[]){
 return request==='./bridge'?{capabilities:()=>caps,request:async(op:string,params:any)=>{requests.push({op,params});return reply(op,params);}}:load.call(this,request,...rest);
};
const {MiniMedia}=require('../mini-media') as typeof import('../mini-media');
(Module as any)._load=load;

let id=0;const host={current:true,generation:1,connected:true};
const open=()=>{const media=new MiniMedia({current:()=>host.current,generation:()=>host.generation,connected:()=>host.connected}),owner={} as Electron.BrowserWindow;media.open(owner);return {media,owner};};
const released=()=>requests.filter(r=>r.op==='context.release').map(r=>r.params.ids);
beforeEach(()=>{requests.length=0;Object.assign(host,{current:true,generation:1,connected:true});
 caps={fileExtensions:['txt','png'],fileTransfers:['paste']};reply=()=>({status:'confirmed',value:{id:'m'+ ++id}});});

test('a window releases only what it attached, and each item once',async()=>{
 const {media,owner}=open();
 const first:any=await media.attach(owner,'file','a.txt'),second:any=await media.attach(owner,'file','b.txt');
 media.release(owner,['foreign',first.item.id]);media.release(owner,'nonsense');media.release(owner);media.release(owner);
 assert.deepEqual(released(),[[first.item.id],[second.item.id]]);
});

test('nothing is released without a connection or after a reconnect dropped it',async()=>{
 const {media,owner}=open();
 await media.attach(owner,'file','a.txt');media.forget(owner);media.release(owner);
 await media.attach(owner,'file','a.txt');host.connected=false;media.release(owner);
 assert.deepEqual(released(),[]);
});

test('a file that arrives for a closed window or after a reconnect is not kept',async()=>{
 const {media,owner}=open();
 reply=op=>{if(op==='context.attach')host.current=false;return {status:'confirmed',value:{id:'late'}};};
 assert.deepEqual(await media.attach(owner,'file','a.txt'),{code:'attachment-unavailable'});assert.deepEqual(released(),[['late']]);
 host.current=true;reply=()=>{host.generation++;return {status:'confirmed',value:{id:'stale'}};};
 assert.deepEqual(await media.attach(owner,'file','a.txt'),{code:'attachment-reconnect'});assert.equal(released().length,1);
});

test('pasted bytes reach the bridge as a named file that is gone afterwards',async()=>{
 const {media,owner}=open();let file='',text='';
 reply=(_,params)=>{file=params.path;text=fs.readFileSync(file,'utf8');return {status:'failed',code:'refused'};};
 assert.deepEqual(await media.transfer(owner,{source:'paste' as any,name:'a*b.TXT',bytes:Buffer.from('hello')}),{code:'refused'});
 assert.equal(path.basename(file),'clipboard-a_b.txt');assert.equal(text,'hello');assert.equal(fs.existsSync(path.dirname(file)),false);
});

test('a transfer that cannot be verified never reaches the bridge',async()=>{
 const {media,owner}=open(),bytes=Buffer.from('x'),source='paste' as any;
 const code=async(value:any)=>(await media.transfer(owner,value) as any).code;
 assert.equal(await code({source:'drop',bytes}),'file-transfer-unverified');
 assert.equal(await code({source,bytes:Buffer.alloc(0)}),'file-too-large');
 assert.equal(await code({source,name:'a.exe',bytes}),'media-type-unverified');
 host.current=false;assert.equal(await code({source,mimeType:'image/png',bytes}),'attachment-unavailable');
 caps.fileExtensions=[];assert.equal(await code({source,name:'a.txt',bytes}),'media-type-unverified');
 assert.deepEqual(requests,[]);
});

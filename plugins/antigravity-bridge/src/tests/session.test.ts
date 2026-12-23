import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import net from 'node:net';import {EventEmitter} from 'node:events';import {randomUUID} from 'node:crypto';
import {BridgeClient,BridgeSession} from '../client';import {BridgeServer} from '../server';import {BridgeService} from '../service';import {result} from '../protocol';
const cid='00000000-0000-4000-8000-000000000003';
const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
// Only the unresponsive-read test wants a read to time out. Elsewhere a short read timeout just makes the session
// reconnect whenever the machine is busy, which changes the sequence of events a test observes.
const patientRead=5000;
async function until(check:()=>boolean){const end=Date.now()+4000;while(!check()){if(Date.now()>end)throw Error('condition-timeout');await delay(10);}}
async function fixture(data=createTestDirectory(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-session-'+randomUUID():path.join(data,'ipc.sock')){
 const token=randomUUID(),service=new BridgeService(data,{configured:false,call:async()=>({}) as any});
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));const server=new BridgeServer(service,{data,address,token});await server.listen();return {data,address,service,server};
}

test('subscription uses a cursor, recovers missed lifecycle once, and detects a new server epoch',async()=>{
 let f=await fixture();const client=new BridgeClient({data:f.data,address:f.address,timeout:1000}),session=new BridgeSession(client,{retryMs:30,refreshMs:1000,readTimeoutMs:patientRead});
 const ids:string[]=[],statuses:boolean[]=[],current:string[][]=[],subscriptions:any[]=[];let gaps=0;
 const handle=f.service.handle.bind(f.service);f.service.handle=async(r,o)=>{if(r.op==='events.subscribe')subscriptions.push(r.params);return handle(r,o);};
 f.service.events.accept({version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'});
 session.on('event',e=>{if(e.kind==='activity')ids.push(e.value.id);});session.on('status',s=>statuses.push(s));session.on('gap',()=>gaps++);session.on('reconcile',v=>current.push(v.map((e:any)=>e.id)));
 try{
  session.start();await until(()=>session.connected);assert.deepEqual(ids,['start']);
  client.close();await until(()=>statuses.includes(false));f.service.events.accept({version:1,id:'stop',cid,at:2000,event:'Stop',source:'hook',fullyIdle:true});
  await until(()=>session.connected&&ids.includes('stop'));assert.deepEqual(ids,['start','stop']);assert.ok(subscriptions.at(-1).after>0);assert.equal(subscriptions.at(-1).instanceId,f.service.events.instanceId);assert.ok(current.at(-1)?.includes('stop'));
  await f.server.close();await until(()=>!session.connected);f=await fixture(f.data,f.address);await until(()=>session.connected);assert.ok(gaps>=1);assert.deepEqual(current.at(-1),[]);
  f.service.events.accept({version:1,id:'new-epoch-start',cid,at:3000,event:'PreInvocation',source:'hook'});await until(()=>ids.includes('new-epoch-start'));assert.equal(ids.filter(id=>id==='start').length,1);
 }finally{session.close();await f.server.close();}
});

test('an in-flight mutation becomes unknown on disconnect and subscription recovery never resends it',async()=>{
 const f=await fixture();const client=new BridgeClient({data:f.data,address:f.address,timeout:1000}),session=new BridgeSession(client,{retryMs:30,refreshMs:1000,readTimeoutMs:patientRead});let calls=0,complete:()=>void=()=>{};
 const handle=f.service.handle.bind(f.service);f.service.handle=async(r,o)=>{if(r.op!=='chat.send')return handle(r,o);calls++;await new Promise<void>(resolve=>{complete=resolve;});return result(r.id,'confirmed','test-only');};
 try{session.start();await until(()=>session.connected);const request=client.request('chat.send',{cid,text:'fixture-only'});await until(()=>calls===1);client.close();const answer=await request;assert.equal(answer.status,'unknown');await until(()=>session.connected);await delay(80);assert.equal(calls,1);}finally{complete();session.close();await f.server.close();}
});

test('requests issued while a replacement connection is still authenticating wait for its handshake',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000});
 try{
  assert.equal((await client.request('health')).status,'confirmed');
  // The closed socket has not reported 'close' yet when the next request replaces it.
  client.close();
  const first=client.request('health'),connectedBeforeHandshake=client.connected,second=client.request('health');
  const outcome=(await Promise.allSettled([first,second])).map(r=>r.status==='rejected'?'rejected/'+r.reason.message:r.value.status==='confirmed'?'confirmed':r.value.status+'/'+r.value.code);
  assert.deepEqual({connectedBeforeHandshake,outcome},{connectedBeforeHandshake:false,outcome:['confirmed','confirmed']});
  assert.equal(client.connected,true);
 }finally{client.close();await f.server.close();}
});

test('a connected but unresponsive read invalidates cached capabilities without waiting for socket closure',async()=>{
 const f=await fixture();const client=new BridgeClient({data:f.data,address:f.address,timeout:1000}),session=new BridgeSession(client,{retryMs:1000,refreshMs:20,readTimeoutMs:60});let hang=false;
 const handle=f.service.handle.bind(f.service);f.service.handle=async(r,o)=>{if(hang&&r.op==='capabilities')await new Promise(()=>{});return handle(r,o);};
 try{session.start();await until(()=>session.connected);assert.ok(session.capabilities);hang=true;await until(()=>!session.connected);assert.equal(session.capabilities,undefined);}finally{session.close();await f.server.close();}
});

test('subscription reconciles its snapshot before buffered events that arrived during the read',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000});
 const session=new BridgeSession(client,{retryMs:30,readTimeoutMs:patientRead});
 const changes:string[]=[];
 const handle=f.service.handle.bind(f.service);
 const hook={version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'};
 f.service.events.accept(hook);
 f.service.handle=async(r,o)=>{
  const response=await handle(r,o);
  if(r.op==='events.subscribe')f.service.events.accept({...hook,id:'stop',at:2000,event:'Stop',fullyIdle:true});
  return response;
 };
 session.on('event',e=>{if(e.kind==='activity')changes.push(e.value.id);});
 session.on('reconcile',events=>{changes.push('snapshot:'+events.map((e:any)=>e.id).join(','));});
 try{
  session.start();await until(()=>session.connected);
  assert.deepEqual(changes,['start','snapshot:start','stop']);
 }finally{session.close();await f.server.close();}
});

test('a clipped snapshot establishes a new cursor without treating gaps as complete replay',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000});
 const session=new BridgeSession(client,{retryMs:30,readTimeoutMs:patientRead});
 const ids:string[]=[];let gaps=0;
 f.service.events.accept({version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'});
 for(let n=0;n<40;n++)f.service.events.accept({version:1,id:'p'+n,cid,at:1100+n,event:'PublicProgress',source:'public-transcript',public:'a'.repeat(32000)});
 session.on('event',e=>{if(e.kind==='activity')ids.push(e.value.id);});
 session.on('gap',()=>gaps++);
 try{
  session.start();await until(()=>session.connected);
  assert.equal(gaps,1);assert.ok(!ids.includes('run'));assert.equal(ids.at(-1),'p39');
  f.service.events.accept({version:1,id:'stop',cid,at:2000,event:'Stop',source:'hook',fullyIdle:true});
  await until(()=>ids.includes('stop'));assert.equal(gaps,1);
 }finally{session.close();await f.server.close();}
});

test('a native health event during subscription refreshes the initial capabilities',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000});
 const session=new BridgeSession(client,{retryMs:30,refreshMs:10000,readTimeoutMs:patientRead});
 const handle=f.service.handle.bind(f.service);let nativeConnected=false,reads=0;
 f.service.handle=async(r,o)=>{
  const response=await handle(r,o);
  if(r.op==='capabilities'){
   reads++;
   return result(r.id,'confirmed','ok',{...(response.value as object),connected:nativeConnected});
  }
  if(r.op==='events.subscribe'){
   nativeConnected=true;
   f.service.events.setHealth('native-rpc',true,'fixture-ready');
  }
  return response;
 };
 try{
  session.start();await until(()=>session.connected&&session.capabilities?.connected===true);
  assert.equal(reads,2);
 }finally{session.close();await f.server.close();}
});

test('a truncated current snapshot reports a gap before reconciling and still connects',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000});
 const session=new BridgeSession(client,{retryMs:30,readTimeoutMs:200}),order:string[]=[];
 const handle=f.service.handle.bind(f.service);
 f.service.events.accept({version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'});
 f.service.handle=async(r,o)=>{
  const response=await handle(r,o);
  return r.op==='events.subscribe'?{...response,value:{...(response.value as object),gap:false,currentTruncated:true}}:response;
 };
 session.on('gap',()=>order.push('gap'));session.on('status',s=>order.push('status-'+s));session.on('reconcile',()=>order.push('reconcile'));
 try{
  session.start();await until(()=>session.connected);
  assert.deepEqual(order,['gap','status-false','reconcile','status-true']);
 }finally{session.close();await f.server.close();}
});

test('a request that replaces a closing connection waits for hello and restores the subscription',async()=>{
 const data=createTestDirectory(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-session-'+randomUUID():path.join(data,'ipc.sock'),connections:string[][]=[];
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token:randomUUID()}));
 const server=net.createServer(socket=>{
  const ops:string[]=[];connections.push(ops);let buffer='';
  socket.setEncoding('utf8').on('error',()=>{}).on('data',chunk=>{
   buffer+=chunk;let i:number;
   while((i=buffer.indexOf('\n'))>=0){
    const m=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);ops.push(m.hello?'hello':m.op);
    if(ops[0]!=='hello'){socket.destroy();return;}
    socket.write(JSON.stringify(m.hello?{hello:1,ok:true}:result(m.id,'confirmed','ok',m.op==='events.subscribe'?{instanceId:'one',sequence:0,gap:false,events:[],current:[],health:{sources:{}}}:{}))+'\n');
   }
  });
 });
 await new Promise<void>(r=>server.listen(address,r));
 const client=new BridgeClient({data,address,timeout:1000}),session=new BridgeSession(client,{retryMs:30,readTimeoutMs:500}),statuses:boolean[]=[];
 session.on('status',s=>statuses.push(s));
 try{
  session.start();await until(()=>session.connected);
  client.close();const first=client.request('health');assert.equal(client.connected,false);const second=client.request('chat.send',{cid,text:'fixture-only'});
  assert.deepEqual((await Promise.all([first,second])).map(r=>r.status),['confirmed','confirmed']);
  await until(()=>connections.slice(1).flat().includes('events.subscribe')&&session.connected);
  assert.ok(connections.every(ops=>ops[0]==='hello'));assert.equal(connections.flat().filter(op=>op==='chat.send').length,1);
  assert.deepEqual(statuses,[true,false,true]);
 }finally{session.close();await new Promise(r=>server.close(r));}
});

function fakeSession(){
 const client=Object.assign(new EventEmitter(),{
  connected:false,reads:0,reply:(op:string):unknown=>{throw Error('down');},
  async request(op:string){client.reads++;const value=client.reply(op);client.connected=true;return result(randomUUID(),'confirmed','ok',value);},
  close(){client.connected=false;},
 });
 const session=new BridgeSession(client as any,{retryMs:5}),log:string[]=[];
 for(const name of ['event','gap','reconcile'])session.on(name,()=>log.push(name));
 session.on('status',s=>log.push(String(s)));
 return {client,session,log};
}
const replay=(sequence:number)=>({instanceId:'one',sequence,gap:false,events:Array.from({length:sequence},(_,i)=>({apiVersion:1,instanceId:'one',sequence:i+1,kind:'activity',at:1,value:{}})),current:[],health:{sources:{}}});

test('retries during an outage report the disconnected state once',async()=>{
 const {client,session,log}=fakeSession(),down=client.reply;
 try{
  session.start();await until(()=>client.reads>=5);assert.deepEqual(log,['false']);
  client.reply=op=>op==='capabilities'?{}:replay(0);await until(()=>session.connected);
  client.reply=down;client.reads=0;client.emit('disconnect');await until(()=>client.reads>=5);
  assert.deepEqual(log,['false','reconcile','true','false']);
 }finally{session.close();}
});

test('a catch-up that delivers state and then fails is still reported as unconfirmed',async()=>{
 const {client,session,log}=fakeSession();
 try{
  session.start();await until(()=>client.reads>=3);log.length=0;
  // The buffered event is invalid, so catch-up fails after the replay was delivered.
  client.reply=op=>{if(op==='capabilities')return {};client.emit('event',{apiVersion:1,sequence:3,kind:'other'});return replay(2);};
  await until(()=>log.includes('false'));assert.deepEqual(log.slice(0,4),['event','event','reconcile','false']);
 }finally{session.close();}
});

test('a bridge that ran for hours on heartbeats still replays activity to a client that starts later',async()=>{
 const f=await fixture(),client=new BridgeClient({data:f.data,address:f.address,timeout:1000}),session=new BridgeSession(client,{retryMs:30,readTimeoutMs:500}),kinds:string[]=[];let gaps=0;
 f.service.events.accept({version:1,id:'stop',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true});
 for(let n=0;n<1500;n++)f.service.events.publish('foreground',{ok:true,observedAt:n});
 session.on('event',e=>kinds.push(e.kind==='activity'?e.value.id:e.kind));session.on('gap',()=>gaps++);
 try{
  session.start();await until(()=>session.connected);assert.equal(gaps,1);assert.equal(kinds.filter(k=>k==='stop').length,1);assert.equal(kinds.at(-1),'foreground');
  f.service.events.accept({version:1,id:'next',cid,at:2000,event:'PreInvocation',source:'hook'});await until(()=>kinds.includes('next'));assert.equal(gaps,1);
 }finally{session.close();await f.server.close();}
});

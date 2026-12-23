import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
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

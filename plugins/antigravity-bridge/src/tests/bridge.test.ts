import {createTestDirectory} from './scratch';
import {DESKTOP_229_HASH} from '../version';
import {pathToFileURL} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';import {BridgeServer,openCompanion} from '../server';import {BridgeClient} from '../client';import {OperationJournal} from '../journal';import {ContextStore} from '../context';import {hookEvent,safeEvent} from '../events';import {LocalRpc} from '../rpc';import {result,BridgeRequest} from '../protocol';
import type {CompanionDescription} from '../companion-contract';
import type {EventSnapshot} from '../protocol';
const temp=()=>createTestDirectory();const cid='00000000-0000-4000-8000-000000000003';

test('a malformed peer cannot stop another authenticated client',async()=>{
 const data=temp(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-invalid-'+randomUUID():path.join(data,'ipc.sock'),token=randomUUID();
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));
 const service=new BridgeService(data,{configured:false,call:async()=>({}) as any});
 const server=new BridgeServer(service,{address,data,token});await server.listen();
 const healthy=new BridgeClient({address,data,timeout:1000});
 const peer=()=>{const socket=net.createConnection(address);socket.on('error',()=>{});return socket;};
 try{
  const unauthenticated=peer();
  const closed=new Promise(resolve=>unauthenticated.once('close',resolve));
  unauthenticated.write('null\n');await closed;
  const authenticated=peer();
  try{
   const received=new Promise<string>(resolve=>{let data='';authenticated.setEncoding('utf8');authenticated.on('data',chunk=>{data+=chunk;if(data.split('\n').length>=3)resolve(data);});});
   authenticated.write(JSON.stringify({hello:1,token})+'\nnull\n');
   const [hello,invalid]=(await received).split('\n').map(line=>line&&JSON.parse(line));
   assert.equal(hello.ok,true);assert.equal(invalid.code,'invalid-request');
   assert.equal((await healthy.request('health')).status,'confirmed');
  }finally{authenticated.destroy();}
 }finally{healthy.close();await server.close();}
});

test('idle unauthenticated peers cannot keep a client out, and authenticated peers are never displaced',async()=>{
 const data=temp(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-slots-'+randomUUID():path.join(data,'ipc.sock'),token=randomUUID();
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));
 const service=new BridgeService(data,{configured:false,call:async()=>({}) as any});
 const server=new BridgeServer(service,{address,data,token});await server.listen();
 const client=new BridgeClient({address,data,timeout:1000}),late=new BridgeClient({address,data,timeout:1000}),idle:net.Socket[]=[];
 const attempt=(from:BridgeClient)=>from.request('health').then(r=>r.status,(error:Error)=>'rejected/'+error.message);
 try{
  for(let n=0;n<32;n++){
   const socket=net.createConnection(address);socket.on('error',()=>{});idle.push(socket);
   await new Promise(resolve=>socket.once('connect',resolve));
  }
  const accepted=Date.now()+2000;
  while((server as any).peers.size<32){if(Date.now()>accepted)throw Error('peers-not-accepted');await new Promise(resolve=>setTimeout(resolve,5));}
  const displaced=new Promise(resolve=>idle[0].once('close',resolve));
  assert.equal(await attempt(client),'confirmed');
  await displaced;
  await Promise.all(idle.slice(1).map(socket=>new Promise(resolve=>{socket.once('data',resolve);socket.write(JSON.stringify({hello:1,token})+'\n');})));
  assert.match(await attempt(late),/^rejected\//);
  assert.equal(await attempt(client),'confirmed');
 }finally{for(const socket of idle)socket.destroy();client.close();late.close();await server.close();}
});

test('a companion setup failure keeps work events and verified legacy chat available on the same pipe',async()=>{
 const data=temp(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-companion-init-'+randomUUID():path.join(data,'ipc.sock');
 const token=randomUUID(),dispatches:string[]=[];
 const malformedScope=path.join(data,'companion-scope.json');
 fs.writeFileSync(malformedScope,'{broken');
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));
 fs.writeFileSync(path.join(data,'validated-capabilities.json'),JSON.stringify({apiVersion:1,bridgeVersion:'0.3.0',
  appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['chat.send']}));
 const rpc={configured:true,async call(method:string){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='SendUserCascadeMessage')dispatches.push(method);
  return {};
 }};
 const service=new BridgeService(data,rpc as any,undefined,false,async()=>DESKTOP_229_HASH);
 const companion=openCompanion(data,rpc as any,{AGY_BRIDGE_COMPANION_NATIVE_QA:'1',AGY_BRIDGE_COMPANION_RESOURCES:path.join(data,'missing')});
 const server=new BridgeServer(service,{data,address,token},companion);
 const client=new BridgeClient({data,address,timeout:1000});
 try{
  await service.initialize();await server.listen();
  const description=await client.request<CompanionDescription>('backend.v1.describe');
  assert.equal(description.value?.code,'companion-native-setup-unavailable');
  assert.equal(description.value?.capabilities.send.health,'unavailable');
  assert.equal((await client.request('backend.v1.turns.submit',{})).code,'native-companion-unverified');
  assert.deepEqual(dispatches,[]);
  service.events.accept({version:1,id:'legacy-event',cid,event:'PreInvocation',source:'hook',at:Date.now()});
  const events=await client.request<EventSnapshot>('events.snapshot');
  assert.ok(events.value?.current?.some(event=>event.cid===cid));
  const sent=await client.request('chat.send',{cid,text:'legacy loopback fixture'});
  assert.equal(sent.status,'confirmed');
  assert.deepEqual(dispatches,['SendUserCascadeMessage']);
  assert.equal(fs.readFileSync(malformedScope,'utf8'),'{broken');
  assert.equal(fs.existsSync(path.join(data,'native-companion.json')),false);
  assert.equal(fs.existsSync(path.join(data,'companion/backend.json')),false);
 }finally{client.close();await server.close();}
});

test('create receipt retains its CID before first send and is queryable after a Bridge replacement',async()=>{
 const data=temp();let release!:()=>void,entered!:()=>void;let sends=0;
 const paused=new Promise<void>(resolve=>release=resolve),registered=new Promise<void>(resolve=>entered=resolve);
 const rpc={configured:true,async call(method:string){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='StartCascade')return {cascadeId:cid};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='JetboxWriteSummary'){entered();await paused;}
  if(method==='SendUserCascadeMessage')sends++;
  return {};
 }};
 const make=()=>new BridgeService(data,rpc as any,undefined,true,async()=>DESKTOP_229_HASH);
 const first=make(),replacement=make();await first.initialize();
 const send=req('chat.create',{text:'fixture only'}),lookup=req('chat.receipt',{operationId:send.id});
 const operation=first.handle(send,'old');
 try{
  await registered;
  assert.deepEqual((await first.handle(lookup,'old')).value,{operationId:send.id,phase:'created',cid,status:'pending',code:'attempted'});
  assert.deepEqual((await replacement.handle(lookup,'new')).value,{operationId:send.id,phase:'created',cid,status:'unknown',code:'interrupted-result-unknown'});
  assert.equal((await replacement.handle(send,'new')).status,'unknown');assert.equal(sends,0);
  release();assert.equal((await operation).status,'confirmed');
  assert.deepEqual((await replacement.handle(lookup,'new')).value,{operationId:send.id,phase:'finished',cid,status:'confirmed',code:'accepted-by-antigravity'});
  assert.equal(sends,1);
 }finally{release();await operation;first.close();replacement.close();}
});

test('shutdown lets a dispatched operation save its receipt before releasing the pipe',async()=>{
 const data=temp(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-handoff-'+randomUUID():path.join(data,'ipc.sock'),token=randomUUID();
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));
 let release!:()=>void,entered!:()=>void;
 const paused=new Promise<void>(resolve=>release=resolve),dispatched=new Promise<void>(resolve=>entered=resolve);
 const rpc={configured:true,async call(method:string){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='SendUserCascadeMessage'){entered();await paused;}
  return {};
 }};
 const service=new BridgeService(data,rpc as any,undefined,true,async()=>DESKTOP_229_HASH);
 await service.initialize();const server=new BridgeServer(service,{address,data,token});await server.listen();
 const client=new BridgeClient({address,data,timeout:1000});const id=randomUUID();
 try{
  const dispatchedCall=client.request('chat.send',{cid,text:'fixture only'},id);
  await dispatched;
  const stopping=server.close(()=>assert.equal(new OperationJournal(data).lookup(id)?.status,'confirmed'));
  assert.equal((await client.request('health')).code,'bridge-stopping');
  release();await dispatchedCall;await stopping;
 }finally{release();client.close();await server.close();}
});
const req=(op:BridgeRequest['op'],params?:unknown):BridgeRequest=>({apiVersion:1,id:randomUUID(),op,params});
test('PDF upload requires format, transfer and model proof and sends the saved artifact reference',async t=>{
 const data=temp(),file=path.join(data,'attachment.pdf'),oversized=path.join(data,'oversized.pdf');
 const content='%PDF-1.7\nsynthetic fixture';
 fs.writeFileSync(file,content);fs.closeSync(fs.openSync(oversized,'w'));fs.truncateSync(oversized,10*1024*1024+1);
 const calls:Array<{method:string;body:any}>=[];
 let supported=false;
 const rpc={configured:true,async call(method:string,body:unknown){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='GetUserStatus')return {userStatus:{cascadeModelConfigData:{clientModelConfigs:[
   {modelOrAlias:{model:246},supportedMimeTypes:{'application/pdf':supported}},
  ]}}};
  calls.push({method,body});
  return method==='SaveMediaAsArtifact'?{uri:'file:///artifact/attachment.pdf'}:{};
 }};
 const service=new BridgeService(data,rpc as any,undefined,false,async()=>DESKTOP_229_HASH);
 t.after(()=>service.close());
 const proof=(...formats:string[])=>fs.writeFileSync(path.join(data,'validated-capabilities.json'),JSON.stringify({
  apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['chat.send','context.file',...formats],
 }));
 const call=(op:BridgeRequest['op'],params:unknown)=>service.handle(req(op,params),'owner');
 await service.initialize();
 proof();
 assert.equal((await call('context.attach',{kind:'file',path:file})).code,'media-type-unverified');
 proof('context.file.pdf');
 assert.equal((await call('context.attach',{kind:'file',path:file,source:'drop'})).code,'file-transfer-unverified');
 assert.equal((await call('context.attach',{kind:'file',path:oversized})).code,'file-too-large');
 proof('context.file.pdf','context.file.drop');
 const attached=await call('context.attach',{kind:'file',path:file,source:'drop'});
 assert.equal(attached.status,'confirmed');
 const contextIds=[(attached.value as {id:string}).id];
 assert.equal((await call('chat.send',{cid,text:'',contextIds})).code,'model-media-unavailable');
 assert.equal(calls.length,0);
 supported=true;
 assert.equal((await call('chat.send',{cid,text:'',contextIds})).status,'confirmed');
 assert.deepEqual(calls.map(x=>x.method),['SaveMediaAsArtifact','SendUserCascadeMessage']);
 assert.equal(Buffer.from(calls[0].body.media.inlineData,'base64').toString(),content);
 assert.deepEqual(calls[1].body.media,[{mimeType:'application/pdf',displayName:'attachment.pdf',description:'attachment.pdf',
  mediaId:calls[0].body.media.mediaId,uri:'file:///artifact/attachment.pdf'}]);
});
test('navigation returns the verified observation time and fails closed without confirmation',async()=>{
 const observedAt=Date.now(),targets:(string|undefined)[]=[];
 let confirmed=true;
 const platform={
  available:()=>true,
  open:async(target?:string)=>{
   targets.push(target);
   if(!confirmed)throw Error('platform-result-unconfirmed');
   return {observedAt};
  },
  foreground:async()=>{},
  observe:async()=>({}),
 };
 const service=new BridgeService(temp(),undefined,platform);
 try{
  const opened=await service.handle(req('navigation.open',{cid}),'owner');
  assert.equal(opened.status,'confirmed');
  assert.deepEqual(opened.value,{observedAt});
  confirmed=false;
  const failed=await service.handle(req('navigation.open',{cid}),'owner');
  assert.equal(failed.status,'failed');
  assert.equal(failed.value,undefined);
  assert.deepEqual(targets,[cid,cid]);
 }finally{service.close();}
});
test('a concurrent send cannot enter while another request is checking the same conversation',async()=>{
 let release!:()=>void,sends=0;const gate=new Promise<void>(resolve=>release=resolve);
 const rpc={configured:true,async call(method:string){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings'){await gate;return {userSettings:{lastSelectedCascadeModel:246}};}
  if(method==='SendUserCascadeMessage')sends++;
  return {};
 }};
 const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();
 try{
  const first=service.handle(req('chat.send',{cid,text:'one'}),'first');
  const second=service.handle(req('chat.send',{cid,text:'two'}),'second');release();
  const results=await Promise.all([first,second]);
  assert.equal(results[0].status,'confirmed');assert.equal(results[1].code,'send-in-progress');assert.equal(sends,1);
 }finally{service.close();}
});
test('an unacknowledged native create is unknown even without a returned CID',async()=>{
 let creates=0;
 const rpc={configured:true,async call(method:string){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='StartCascade'){creates++;throw Error('rpc-connection-failed');}
  assert.notEqual(method,'SendUserCascadeMessage');return {};
 }};
 const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();
 try{
  const request=req('chat.create',{text:'create once'});
  assert.equal((await service.handle(request,'owner')).status,'unknown');
  assert.equal((await service.handle(request,'owner')).code,'create-result-unknown');
  assert.equal(creates,1);
 }finally{service.close();}
});
test('durable mutation journal does not replay after timeout or process restart',async()=>{const dir=temp(),request=req('chat.send',{cid,text:'PRIVATE'});let calls=0;const one=new OperationJournal(dir);assert.equal((await one.run(request,async()=>{calls++;return result(request.id,'unknown','send-result-unknown',{cid});})).status,'unknown');const restarted=new OperationJournal(dir);assert.equal((await restarted.run(request,async()=>{calls++;return result(request.id,'confirmed','wrong');})).status,'unknown');assert.equal(calls,1);const raw=fs.readFileSync(path.join(dir,'operations',request.id+'.json'),'utf8');assert.ok(!raw.includes('PRIVATE'));assert.equal((await restarted.run({...request,params:{cid,text:'DIFFERENT'}},async()=>result(request.id,'confirmed','wrong'))).code,'request-id-conflict');});
test('concurrent duplicate requests share a single side effect',async()=>{const j=new OperationJournal(temp()),r=req('chat.create',{text:'hello'});let calls=0;const task=()=>j.run(r,async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,15));return result(r.id,'confirmed','accepted',{cid});});const answers=await Promise.all([task(),task()]);assert.equal(calls,1);assert.equal(answers[0].status,answers[1].status);});
test('a temporary Windows lock retries only the journal replacement and preserves the original receipt',
 {skip:process.platform!=='win32'},async t=>{
 const dir=temp(),r=req('chat.send',{cid,text:'test'}),file=path.join(dir,'operations',r.id+'.json');
 const journal=new OperationJournal(dir),rename=fs.renameSync;
 const names:fs.PathLike[]=[];
 let dispatches=0;
 const replace=t.mock.method(fs,'renameSync',(source:fs.PathLike,destination:fs.PathLike)=>{
  if(dispatches && destination===file){
   names.push(source);
   assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).status,'pending');
   if(names.length<3)throw Object.assign(Error('temporary Windows file lock'),{code:'EPERM'});
  }
  rename(source,destination);
 });
 try{
  const receipt=await journal.run(r,async()=>{dispatches++;return result(r.id,'confirmed','accepted',{cid});});
  assert.equal(receipt.status,'confirmed');
 }finally{replace.mock.restore();}
 assert.equal(names.length,3);
 assert.equal(new Set(names).size,1);
 const restarted=new OperationJournal(dir);
 const receipt=await restarted.run(r,async()=>{assert.fail('request must not be dispatched again');});
 assert.equal(receipt.status,'confirmed');
 assert.equal(dispatches,1);
 assert.deepEqual(fs.readdirSync(path.dirname(file)),[path.basename(file)]);
});
test('a journal write failure after dispatch or an unreadable receipt cannot permit replay',async t=>{
 const dir=temp(),r=req('chat.send',{cid,text:'test'}),file=path.join(dir,'operations',r.id+'.json');
 const journal=new OperationJournal(dir);
 const rename=fs.renameSync;let attempts=0,dispatched=false;
 const replace=t.mock.method(fs,'renameSync',(src:fs.PathLike,dest:fs.PathLike)=>{
  if(dispatched&&dest===file){attempts++;throw Object.assign(Error('fixture-final-write-failed'),{code:'EPERM'});}
  rename(src,dest);
 });
 try{
  const receipt=await journal.run(r,async()=>{dispatched=true;return result(r.id,'confirmed','accepted',{cid});});
  assert.equal(receipt.status,'unknown');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).status,'pending');
 }finally{replace.mock.restore();}
 assert.equal(attempts,process.platform==='win32'?4:1);
 assert.deepEqual(fs.readdirSync(path.dirname(file)),[path.basename(file)]);
 const restarted=new OperationJournal(dir);
 const noReplay=async()=>{assert.fail('request must not be dispatched again');};
 assert.equal((await restarted.run(r,noReplay)).code,'interrupted-result-unknown');
 fs.writeFileSync(file,'corrupt');
 assert.equal((await restarted.run(r,noReplay)).code,'journal-result-unknown');
});
test('native create checks outside membership and sends first message exactly once',async()=>{const calls:Array<{method:string;body:any}>=[];const rpc={configured:true,async call(method:string,body:any){calls.push({method,body});if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:'MODEL_GOOGLE_GEMINI_2_5_PRO'}};if(method==='ListProjects')return {projectIds:['outside-of-project']};if(method==='StartCascade')return {cascadeId:cid};if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};return {};}};const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();try{const r=req('chat.create',{text:'single'});const first=await service.handle(r,'owner'),second=await service.handle(r,'owner');assert.equal(first.status,'confirmed');assert.equal(second.status,'confirmed');assert.equal(calls.filter(x=>x.method==='StartCascade').length,1);assert.equal(calls.filter(x=>x.method==='SendUserCascadeMessage').length,1);const start=calls.find(x=>x.method==='StartCascade')!.body;assert.deepEqual(start.projectEnvConfig,{projectId:'outside-of-project',defaultProjectEnvironment:{}});assert.equal(start.source,21);assert.equal(start.requestedModel,246);const summary=calls.find(x=>x.method==='JetboxWriteSummary')!;assert.equal(summary.body.cascadeId,cid);assert.equal(summary.body.summary.trajectoryMetadata.projectId,'outside-of-project');assert.ok(calls.findIndex(x=>x.method==='JetboxWriteSummary')<calls.findIndex(x=>x.method==='SendUserCascadeMessage'));const registration=calls.find(x=>x.method==='UpdateConversationAnnotations')!;assert.equal(registration.body.mergeAnnotations,true);assert.deepEqual(Object.keys(registration.body.annotations),['lastUserViewTime']);assert.deepEqual(start.workspaceUris,[]);}finally{service.close();}});
test('wrong project after creation retains CID and never sends prompt',async()=>{let sent=false;const rpc={configured:true,async call(method:string){if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:'MODEL_GOOGLE_GEMINI_2_5_PRO'}};if(method==='ListProjects')return {projectIds:[]};if(method==='StartCascade')return {cascadeId:cid};if(method==='GetConversationMetadata')return {metadata:{projectId:'00000000-0000-4000-8000-000000000004'}};if(method==='SendUserCascadeMessage')sent=true;return {};}};const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();try{const r=await service.handle(req('chat.create',{text:'do not send'}),'owner');assert.equal(r.status,'unknown');assert.equal((r.value as any).cid,cid);assert.equal(sent,false);}finally{service.close();}});
test('scope references are typed and valid only for their owning connection',async()=>{
 const folder=temp(),store=new ContextStore({configured:false,call:async()=>({}) as any});
 const item=await store.attach('a','folder',folder);
 assert.deepEqual(store.resolve('a',[item.id]).items,[{item:{file:{absoluteUri:pathToFileURL(folder).href}}}]);
 assert.throws(()=>store.resolve('b',[item.id]),/context-expired/);
 store.dropOwner('a');
 assert.throws(()=>store.resolve('a',[item.id]),/context-expired/);
});

test('verified local attachments preserve native types and do not enable mention search',async()=>{
 const data=temp(),folder=path.join(data,'測試 #1'),file=path.join(folder,'fixture.TXT');
 const wrongType=path.join(folder,'fixture.pdf'),tooLarge=path.join(folder,'large.txt');
 fs.mkdirSync(folder);fs.writeFileSync(file,'附件');fs.writeFileSync(wrongType,'fixture');fs.writeFileSync(tooLarge,Buffer.alloc(1048577));
 const sends:any[]=[];
 const rpc={configured:true,async call(method:string,body:unknown){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='SendUserCascadeMessage')sends.push(body);
  assert.notEqual(method,'SearchFiles');return {};
 }};
 const service=new BridgeService(data,rpc as any,undefined,false,async()=>DESKTOP_229_HASH);
 const proof={apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['chat.send','context.file','context.folder']};
 await service.initialize();
 try{
  const request=(op:BridgeRequest['op'],params:unknown)=>service.handle(req(op,params),'owner');
  assert.equal((await request('context.attach',{kind:'file',path:file})).code,'context-unavailable');
  fs.writeFileSync(path.join(data,'validated-capabilities.json'),JSON.stringify(proof));
  assert.equal((await request('context.attach',{kind:'file',path:wrongType})).code,'media-type-unverified');
  assert.equal((await request('context.attach',{kind:'file',path:tooLarge})).code,'file-too-large');
  assert.equal((await request('context.attach',{kind:'folder',path:file})).code,'not-directory');
  assert.equal((await request('context.candidates',{kind:'file',query:'fixture'})).code,'context-unavailable');
  const selectedFile=await request('context.attach',{kind:'file',path:file});
  const selectedFolder=await request('context.attach',{kind:'folder',path:folder});
  assert.equal(selectedFile.status,'confirmed');assert.equal(selectedFolder.status,'confirmed');
  assert.deepEqual(Object.keys(selectedFile.value as object).sort(),['id','kind','label']);
  const ids=[selectedFile.value,selectedFolder.value].map(item=>(item as {id:string}).id);
  const sent=await request('chat.send',{cid,text:'inspect attachments',contextIds:ids});
  assert.equal(sent.status,'confirmed');assert.equal(sends.length,1);
  assert.deepEqual(sends[0].items,[{item:{file:{absoluteUri:pathToFileURL(fs.realpathSync(folder)).href}}},{text:'inspect attachments'}]);
  const [{mediaId,...media}]=sends[0].media;
  assert.ok(mediaId);
  assert.deepEqual(media,{mimeType:'text/plain',displayName:'fixture.TXT',inlineData:Buffer.from('附件').toString('base64')});
 }finally{service.close();}
});
test('image artifacts are staged only on send and retained on an unknown send receipt',async()=>{
 const data=temp(),file=path.join(data,'fixture.PNG');
 fs.writeFileSync(file,'local-image');
 const calls:{method:string;body:any}[]=[];
 let failArtifact=false,saveIndex=0;
 const rpc={configured:true,async call(method:string,body:unknown){
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  calls.push({method,body});
  if(method==='SaveMediaAsArtifact'){
   if(++saveIndex===2&&failArtifact)throw Error('staging failed');
   return {uri:'file:///fixture/'+saveIndex+'.png'};
  }
  if(method==='SendUserCascadeMessage')throw Error('native receipt lost');
  return {};
 }};
 const platform={available:()=>true,open:async()=>({observedAt:Date.now()}),foreground:async()=>{},observe:async()=>({}),
  imagesAvailable:()=>true,prepareImage:async()=>({inlineData:'AQ==',thumbnail:'Ag=='})};
 const service=new BridgeService(data,rpc as any,platform,false,async()=>DESKTOP_229_HASH);
 const proof={apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['chat.send','context.file']};
 const proofFile=path.join(data,'validated-capabilities.json');
 await service.initialize();
 try{
  const request=(op:BridgeRequest['op'],params:unknown)=>service.handle(req(op,params),'owner');
  const attach=()=>request('context.attach',{kind:'file',path:file});
  fs.writeFileSync(proofFile,JSON.stringify(proof));
  assert.equal((await attach()).code,'media-type-unverified');
  fs.writeFileSync(proofFile,JSON.stringify({...proof,capabilities:[...proof.capabilities,'context.file.png']}));
  const ids=[];
  for(let i=0;i<2;i++){
   const attached=await attach();
   assert.equal(attached.status,'confirmed');
   assert.deepEqual(Object.keys(attached.value as object).sort(),['id','kind','label']);
   ids.push((attached.value as {id:string}).id);
  }
  assert.equal(calls.length,0);
  failArtifact=true;
  assert.equal((await request('chat.send',{cid,text:'image',contextIds:ids})).code,'image-artifact-unavailable');
  assert.deepEqual(calls.map(x=>x.method),['SaveMediaAsArtifact','SaveMediaAsArtifact','DeleteMediaArtifact']);
  assert.deepEqual(calls.at(-1)?.body,{uri:'file:///fixture/1.png'});
  failArtifact=false;
  const send=req('chat.send',{cid,text:'image',contextIds:[ids[0]]});
  assert.equal((await service.handle(send,'owner')).status,'unknown');
  assert.equal((await service.handle(send,'owner')).status,'unknown');
  assert.deepEqual(calls.slice(3).map(x=>x.method),['SaveMediaAsArtifact','SendUserCascadeMessage']);
  const [{mediaId,...image}]=calls.at(-1)?.body.media;
  assert.ok(mediaId);
  assert.deepEqual(image,{mimeType:'image/png',inlineData:'AQ==',thumbnail:'Ag==',displayName:'fixture.PNG',uri:'file:///fixture/3.png'});
 }finally{service.close();}
});
test('public events exclude raw prompts, arguments and private reasoning',()=>{const event=hookEvent({conversationId:cid,thinking:'SECRET',prompt:'SECRET',toolCall:{name:'read_file',args:{x:'SECRET'}},fullyIdle:true},'Stop');assert.ok(event);assert.ok(!JSON.stringify(event).includes('SECRET'));const sanitized=safeEvent({...event,thinking:'SECRET',raw:'SECRET'});assert.ok(!JSON.stringify(sanitized).includes('SECRET'));assert.equal(hookEvent({conversationId:cid,fullyIdle:true,terminationReason:'error'},'Stop')?.error,true);assert.equal(hookEvent({conversationId:cid,error:'SECRET'},'PostToolUse')?.error,false);});
test('RPC rejects remote, credentials and arbitrary endpoint paths',()=>{for(const endpoint of ['https://example.com:123','http://user:pass@localhost:12','http://localhost:12/path','http://localhost:12/?token=x'])assert.equal(new LocalRpc(endpoint).configured,false);assert.equal(new LocalRpc('127.0.0.1:12').configured,true);});
test('authenticated IPC correlates requests and cleanly shuts down',async()=>{const data=temp(),address=process.platform==='win32'?'\\\\.\\pipe\\agy-test-'+randomUUID():path.join(data,'ipc.sock'),token=randomUUID();fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));const service=new BridgeService(data,{configured:false,call:async()=>({}) as any});const server=new BridgeServer(service,{address,data,token});await server.listen();const client=new BridgeClient({address,data,timeout:1000});try{const r=await client.request<any>('capabilities');assert.equal(r.status,'confirmed');assert.equal(r.value.apiVersion,1);assert.equal(r.value.capabilities['chat.createOutside'].state,'unverified');const socket=net.createConnection(address);socket.write(JSON.stringify({hello:1,token:'invalid'})+'\n');await new Promise(resolve=>socket.once('close',resolve));}finally{client.close();await server.close();}});

test('missing selected model fails before creating or sending a native conversation',async()=>{let mutated=false;const rpc={configured:true,call:async(method:string)=>{if(['StartCascade','SendUserCascadeMessage'].includes(method))mutated=true;if(method==='ListProjects')return {projectIds:[]};return {};}};const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();try{const r=await service.handle(req('chat.create',{text:'do not send'}),'owner');assert.equal(r.code,'selected-model-unavailable');assert.equal(r.status,'failed');assert.equal(mutated,false);}finally{service.close();}});

test('verified Desktop plain text uses native TextOrScopeItem rather than official system injection',async()=>{const calls:Array<{method:string;body:any}>=[];const rpc={configured:true,call:async(method:string,body:any)=>{calls.push({method,body});if(method==='ListProjects')return {projectIds:[]};if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};return {};}};const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);await service.initialize();try{const response=await service.handle(req('chat.send',{cid,text:'normal user follow-up'}),'owner');assert.equal(response.status,'confirmed');assert.deepEqual(calls.find(c=>c.method==='SendUserCascadeMessage')?.body.items,[{text:'normal user follow-up'}]);assert.equal(calls.filter(c=>c.method==='StartCascade').length,0);assert.equal(service.capabilities().capabilities['chat.send'].transport,'native-rpc');}finally{service.close();}});

test('uninitialized or disconnected bridge never falls back to system-message injection',async()=>{const service=new BridgeService(temp(),{configured:false,call:async()=>({}) as any},undefined,false,async()=>DESKTOP_229_HASH);assert.equal(service.capabilities().capabilities['chat.send'].state,'unavailable');const answer=await service.handle(req('chat.send',{cid,text:'retain'}),'owner');assert.equal(answer.status,'failed');assert.equal(answer.code,'native-unavailable');await service.initialize();assert.equal(service.capabilities().capabilities['chat.send'].state,'unavailable');service.close();});

test('live proof requires matching App and bridge versions, and health loss disables chat',async()=>{
 const data=temp();let healthy=true;const rpc={configured:true,call:async()=>{if(!healthy)throw Error('offline');return {projectIds:[]};}};
 const service=new BridgeService(data,rpc as any,undefined,false,async()=>DESKTOP_229_HASH);await service.initialize();
 const proof={apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['chat.send','chat.createOutside']};const file=path.join(data,'validated-capabilities.json');
 try{fs.writeFileSync(file,JSON.stringify(proof));assert.equal(service.capabilities().capabilities['chat.send'].state,'available');fs.writeFileSync(file,JSON.stringify({...proof,bridgeVersion:'0.4.0'}));assert.equal(service.capabilities().capabilities['chat.send'].state,'unverified');fs.writeFileSync(file,JSON.stringify({...proof,appHash:'wrong'}));assert.equal(service.capabilities().capabilities['chat.createOutside'].state,'unverified');fs.writeFileSync(file,JSON.stringify(proof));healthy=false;await service.refreshNative();assert.equal(service.capabilities().capabilities['chat.send'].state,'unavailable');assert.equal(service.capabilities().capabilities['chat.send'].transport,'native-rpc');}finally{service.close();}
});

test('a timeout before anything is dispatched is a definite failure, a timeout while creating stays unknown',async()=>{
 const dispatched:string[]=[];
 let slow='';
 const rpc={configured:true,async call(method:string){
  if(['StartCascade','SendUserCascadeMessage'].includes(method))dispatched.push(method);
  if(method===slow)throw Error('rpc-timeout');
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  return {};
 }};
 const service=new BridgeService(temp(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);
 await service.initialize();
 const run=async(op:'chat.send'|'chat.create',params:unknown)=>{
  const request=req(op,params),answer=await service.handle(request,'owner');
  const receipt=(await service.handle(req('chat.receipt',{operationId:request.id}),'owner')).value as {status:string;phase:string};
  return [answer.status,answer.code,receipt.status,receipt.phase,dispatched.splice(0)];
 };
 try{
  slow='GetConversationMetadata';
  assert.deepEqual(await run('chat.send',{cid,text:'fixture'}),['failed','pre-send-unavailable','failed','finished',[]]);
  slow='StartCascade';
  assert.deepEqual(await run('chat.create',{text:'fixture'}),['unknown','create-result-unknown','unknown','creating',['StartCascade']]);
  slow='SendUserCascadeMessage';
  assert.deepEqual(await run('chat.send',{cid,text:'fixture'}),['unknown','send-result-unknown','unknown','sending',['SendUserCascadeMessage']]);
 }finally{service.close();}
});

import {createTestDirectory} from './scratch';
import {DESKTOP_229_HASH} from '../version';
import test,{type TestContext} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';import {OperationJournal} from '../journal';import type {BridgeRequest} from '../protocol';

const cid='00000000-0000-4000-8000-000000000003',projectId='00000000-0000-4000-8000-000000000010';
const req=(op:BridgeRequest['op'],params?:unknown):BridgeRequest=>({apiVersion:1,id:randomUUID(),op,params});
const project={id:projectId,backendType:1,projectResources:{resources:[{folderUri:'file:///C:/fixture'}]}};

async function fixture(t:TestContext,{failing={},preferences,metadataProject='outside-of-project'}:{failing?:Record<string,string>;preferences?:()=>Promise<any>;metadataProject?:string}={}){
 const calls:Array<{method:string;body:any;timeout?:number}>=[],data=createTestDirectory();
 const rpc={configured:true,...(preferences?{selectedPreferences:preferences}:{}),async call(method:string,body:any,timeout?:number){
  calls.push({method,body,timeout});
  if(Object.hasOwn(failing,method))throw Error(failing[method]);
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246,cascadeAutoExecutionPolicy:3}};
  if(method==='GetConversationMetadata')return {metadata:{projectId:metadataProject}};
  if(method==='ReadProject')return {project};
  if(method==='StartCascade')return {cascadeId:cid};
  return {};
 }};
 const service=new BridgeService(data,rpc as any,undefined,true,async()=>DESKTOP_229_HASH);
 t.after(()=>service.close());await service.initialize();
 const count=(method:string)=>calls.filter(call=>call.method===method).length;
 return {service,calls,count,data,failing};
}

for(const [method,metadataProject] of [['GetConversationMetadata','outside-of-project'],['ReadProject',projectId]])
 test(`a ${method} timeout before dispatch is a failed send and keeps its receipt`,async t=>{
  const {service,count,data,failing}=await fixture(t,{failing:{[method]:'rpc-timeout'},metadataProject});
  const request=req('chat.send',{cid,text:'fixture only'});
  const first=await service.handle(request,'owner');
  assert.deepEqual([first.status,first.code],['failed','pre-send-unavailable']);
  assert.equal(new OperationJournal(data).lookup(request.id)?.status,'failed');
  delete failing[method];
  assert.equal((await service.handle(request,'owner')).code,'pre-send-unavailable');
  assert.equal(count('SendUserCascadeMessage'),0);
 });

test('a project timeout before StartCascade is a failed create',async t=>{
 const {service,count}=await fixture(t,{failing:{ReadProject:'rpc-timeout'}});
 const response=await service.handle(req('chat.create',{text:'fixture only',projectId}),'owner');
 assert.deepEqual([response.status,response.code],['failed','pre-send-unavailable']);
 assert.equal(count('StartCascade')+count('SendUserCascadeMessage'),0);
});

test('a timeout at or after dispatch stays unknown and is never replayed',async t=>{
 for(const [op,method,code] of [['chat.send','SendUserCascadeMessage','send-result-unknown'],['chat.create','StartCascade','create-result-unknown'],
  ['chat.create','JetboxWriteSummary','created-send-unconfirmed'],['chat.create','SendUserCascadeMessage','send-result-unknown']] as const){
  const {service,count}=await fixture(t,{failing:{[method]:'rpc-timeout'}});
  const request=req(op,{text:'fixture only',...(op==='chat.send'?{cid}:{})});
  for(let i=0;i<2;i++){const response=await service.handle(request,'owner');assert.deepEqual([response.status,response.code],['unknown',code]);}
  assert.equal(count(method),1);
  if(method!=='SendUserCascadeMessage')assert.equal(count('SendUserCascadeMessage'),0);
 }
});

test('other preflight codes are reported unchanged',async t=>{
 const {service}=await fixture(t,{failing:{GetConversationMetadata:'rpc-connection-failed'}});
 const response=await service.handle(req('chat.send',{cid,text:'fixture only'}),'owner');
 assert.deepEqual([response.status,response.code],['failed','rpc-connection-failed']);
});

test('an unreadable live selection stops a send instead of using other stored settings',async t=>{
 let reads=0;
 const {service,count}=await fixture(t,{preferences:async()=>{reads++;throw Error('native-snapshot-unavailable');}});
 const response=await service.handle(req('chat.send',{cid,text:'fixture only'}),'owner');
 assert.deepEqual([response.status,response.code],['failed','selected-preferences-unavailable']);
 assert.equal(reads,2);assert.equal(count('SendUserCascadeMessage'),0);
 assert.equal((await service.handle(req('chat.inspect',{cid}),'owner')).status,'confirmed');
});

test('a failed viewed-time annotation does not withhold the first message',async t=>{
 const {service,calls,count}=await fixture(t,{failing:{UpdateConversationAnnotations:'rpc-timeout'}});
 const request=req('chat.create',{text:'fixture only'});
 for(let i=0;i<2;i++)assert.equal((await service.handle(request,'owner')).status,'confirmed');
 assert.equal(count('StartCascade'),1);assert.equal(count('SendUserCascadeMessage'),1);
 assert.equal(calls.find(call=>call.method==='UpdateConversationAnnotations')?.timeout,2000);
});

test('a missed health probe disables native features at once and retries after 1, 2 and 4 seconds',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const {service,count,failing}=await fixture(t);
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 const step=async(ms:number)=>{t.mock.timers.tick(ms);await flush();return count('ListProjects');};
 failing.ListProjects='rpc-timeout';
 await service.refreshNative();
 assert.equal(service.capabilities().connected,false);assert.equal(count('ListProjects'),2);
 assert.equal(await step(999),2);assert.equal(await step(1),3);
 assert.equal(await step(1999),3);assert.equal(await step(1),4);
 assert.equal(await step(3999),4);assert.equal(await step(1),5);
 assert.equal(await step(60000),5);
 delete failing.ListProjects;await service.refreshNative();
 assert.equal(service.capabilities().connected,true);assert.equal(await step(60000),6);
 failing.ListProjects='rpc-timeout';await service.refreshNative();
 delete failing.ListProjects;assert.equal(await step(1000),8);
 assert.equal(service.capabilities().connected,true);
 failing.ListProjects='rpc-timeout';await service.refreshNative();
 service.close();assert.equal(await step(60000),9);
});

test('an invalid probe response is retried and a probe that fails during close is not',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let calls=0,fail:((error:Error)=>void)|undefined,response:unknown={};
 const rpc={configured:true,call:async()=>{calls++;return response;}};
 const service=new BridgeService(createTestDirectory(),rpc as any,undefined,false,async()=>DESKTOP_229_HASH);t.after(()=>service.close());
 await service.refreshNative();assert.equal(service.capabilities().connected,false);
 response={projectIds:[]};t.mock.timers.tick(1000);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2);assert.equal(service.capabilities().connected,true);
 response=new Promise((_,reject)=>fail=reject);
 const probe=service.refreshNative();service.close();fail!(Error('rpc-timeout'));await probe;
 t.mock.timers.tick(60000);assert.equal(calls,3);
});

import {createTestDirectory} from './scratch';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';
import {ContextStore} from '../context';
import {BridgeRequest} from '../protocol';
import {DESKTOP_229_HASH} from '../version';

const local='00000000-0000-4000-8000-000000000001';
const remote='00000000-0000-4000-8000-000000000002';
const cid='00000000-0000-4000-8000-000000000003';
const archived='00000000-0000-4000-8000-000000000004';
const a='file:///C:/fixture-a',b='file:///C:/fixture-b';
const localRow={id:local,name:'Fixture',settings:{artifactReviewMode:'ARTIFACT_REVIEW_MODE_ALWAYS'},
 projectResources:{resources:[{folderUri:a},{gitFolder:{folderUri:b}}]}};

test('named creation requires its own proof, rejects remote projects, and registers the actual local workspace',async()=>{
 const calls:Array<{method:string;body:any}>=[];
 const rpc={configured:true,async call<T>(method:string,body:any):Promise<T>{
  calls.push({method,body});
  const remoteRow={id:remote,name:'Remote fixture',backendType:'BACKEND_TYPE_REMOTE_AICODE',projectResources:{resources:[{folderUri:'file:///C:/unrelated'}]}};
  const responses:Record<string,unknown>={
   ListProjects:{projectIds:['outside-of-project',local,remote,archived]},
   ReadProjects:{projects:[localRow,remoteRow,{id:archived,archived:true},{id:'outside-of-project'}]},
   ReadProject:{project:body.id===local?localRow:remoteRow},
   GetUserSettings:{userSettings:{lastSelectedCascadeModel:246,artifactReviewMode:2}},
   StartCascade:{cascadeId:cid,projectEnvInfo:{workspaceUris:[a,b]}},
   GetConversationMetadata:{metadata:{projectId:local,workspaceUris:[a,b]}},
  };
  return (responses[method]??{}) as T;
 }};
 const data=createTestDirectory();
 const service=new BridgeService(data,rpc,undefined,false,async()=>DESKTOP_229_HASH);
 await service.initialize();
 const request=(op:BridgeRequest['op'],params?:unknown)=>service.handle({apiVersion:1,id:randomUUID(),op,params},'owner');
 const proof={apiVersion:1,appVersion:'2.29.0',bridgeVersion:'0.3.0',appHash:DESKTOP_229_HASH};
 const writeProof=(...capabilities:string[])=>fs.writeFileSync(path.join(data,'validated-capabilities.json'),JSON.stringify({...proof,capabilities}));
 try{
  writeProof('chat.createOutside','chat.send');
  const list=(await request('projects.list')).value as any[];
  assert.deepEqual(list.map(p=>[p.id,p.canApply,p.workspaceUris]),[['outside-of-project',false,[]],[local,true,[a,b]],[remote,false,[]]]);
  assert.equal((await request('projects.apply',{projectId:local})).code,'project-route-unverified');
  assert.equal((await request('chat.create',{text:'blocked',projectId:local})).code,'project-route-unverified');
  writeProof('chat.createOutside','chat.send','projects.apply');
  assert.equal((await request('projects.apply',{projectId:remote})).code,'project-route-unverified');
  assert.equal((await request('chat.create',{text:'blocked',projectId:remote})).code,'project-route-unverified');
  assert.equal(calls.filter(c=>c.method==='StartCascade').length,0);
  assert.equal((await request('projects.apply',{projectId:local})).code,'selection-validated');
  assert.equal((await request('chat.create',{text:'first',projectId:local})).status,'confirmed');
  assert.deepEqual(calls.find(c=>c.method==='StartCascade')?.body.projectEnvConfig,{projectId:local,defaultProjectEnvironment:{}});
  assert.deepEqual(calls.find(c=>c.method==='JetboxWriteSummary')?.body.summary.trajectoryMetadata,{projectId:local,workspaceUris:[a,b]});
  assert.equal((await request('chat.send',{cid,text:'same target'})).status,'confirmed');
  assert.equal((await request('chat.send',{cid,text:'blocked',projectId:remote})).code,'project-move-unverified');
  const sends=calls.filter(c=>c.method==='SendUserCascadeMessage');
  assert.equal(sends.length,2);
  assert.ok(sends.every(c=>c.body.cascadeConfig.plannerConfig.toolConfig.notifyUser.artifactReviewMode===1));
 }finally{service.close();}
});

test('file and rule mentions use the native workspace list of the current conversation',async()=>{
 const searchBodies:unknown[]=[],ruleBodies:unknown[]=[];
 const rpc={configured:true,async call<T>(method:string,body:unknown):Promise<T>{
  if(method==='SearchFiles')searchBodies.push(body);
  if(method==='GetAllRules')ruleBodies.push(body);
  const responses:Record<string,unknown>={
   GetConversationMetadata:{metadata:{projectId:local,workspaceUris:[a,b,a,'https://example.invalid/']}},
   SearchFiles:{results:[{absoluteUri:`${a}/sample.txt`},{absoluteUri:'file://other-machine/c/remote.txt'},{absoluteUri:`${a}/bad%ZZ`}]},
  };
  return (responses[method]??{}) as T;
 }};
 const store=new ContextStore(rpc);
 const files=await store.candidates('owner',{kind:'mention',query:'sample',cid});
 assert.deepEqual(files.map(row=>row.label),['sample.txt']);
 assert.deepEqual(searchBodies,[a,b].map(workspaceUri=>({query:'sample',workspaceUri,includeDirectories:true,maxResults:30,conversationId:cid})));
 await store.candidates('owner',{kind:'mention',query:'rules:',cid});
 assert.deepEqual(ruleBodies,[{workspaceUris:[a,b]}]);
 await assert.rejects(()=>store.candidates('owner',{kind:'mention',query:'sample',cid,projectId:remote}),/project-move-unverified/);
});

test('verified Rules and Conversation are separate native sources',async()=>{
 const calls:string[]=[];
 const rpc={configured:true,async call<T>(method:string):Promise<T>{
  calls.push(method);
  if(method==='GetAllRules')return {memories:[{memoryId:'test-rule',textMemory:{content:'synthetic'}}]} as T;
  return {results:[{cascadeId:cid,title:'Test conversation'}]} as T;
 }};
 const store=new ContextStore(rpc);
 const categories=await store.candidates('owner',{kind:'mention',query:'@'});
 assert.deepEqual(categories.map(row=>row.category),['rules:','conversation:']);
 const rules=await store.candidates('owner',{kind:'mention',query:'@rules:'});
 assert.deepEqual(store.resolve('owner',[rules[0].id]).items,[{item:{rule:{rulePath:'test-rule',ruleName:'test-rule',description:'synthetic'}}}]);
 const items=await store.candidates('owner',{kind:'mention',query:'@conversation:test'});
 assert.deepEqual(calls,['GetAllRules','SearchConversations']);
 assert.deepEqual(store.resolve('owner',[items[0].id]).items,[{item:{conversation:{id:cid,title:'Test conversation'}}}]);
});

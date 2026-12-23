import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';
import {ContextStore, type RpcClient} from '../context';
import {mcpPromptCapability} from '../native-candidates';
import {OUTSIDE_PROJECT} from '../projects';
import type {BridgeRequest} from '../protocol';
import {BRIDGE_VERSION,DESKTOP_231_CAPABILITIES,DESKTOP_231_HASH,DESKTOP_231_PROOF} from '../version';
import {createTestDirectory} from './scratch';

const cid='00000000-0000-4000-8000-000000000001';
const projectId='00000000-0000-4000-8000-000000000002';
const route={cid,projectId,workspaceUris:['file:///C:/fixture'],cascadeConfig:{}};
const sha='a'.repeat(64);
const prompt=mcpPromptCapability('test-notes','fixture',[{name:'subject',required:true}]);
const proofBase={apiVersion:1,appVersion:'2.31.0',appHash:DESKTOP_231_HASH,bridgeVersion:BRIDGE_VERSION};

test('2.31 proof is fingerprint-bound and enables only proven granular keys and ready formats',async()=>{
 const data=createTestDirectory(),file=path.join(data,DESKTOP_231_PROOF);
 const rpc:RpcClient={configured:true,call:async()=>({projectIds:[]}) as any};
 const service=new BridgeService(data,rpc,undefined,false,async()=>DESKTOP_231_HASH);
 const entries=['context.mention','context.operation','context.mention.rule','context.file.pdf','context.file.drop',
  'context.file.mp4','context.file.paste','context.operation.system.browser-vision',prompt,'projects.move','appearance.typeface'];
 const capabilityEvidence=Object.fromEntries(entries.filter(key=>key!=='context.file.paste').map(key=>[key,sha]));
 const caps=()=>service.capabilities().capabilities;
 const write=(metadata:Record<string,unknown>={})=>fs.writeFileSync(file,JSON.stringify({
  ...proofBase,capabilities:[...DESKTOP_231_CAPABILITIES,...entries],...metadata,
 }));
 await service.initialize();
 try{
  write();
  assert.equal(caps()['context.mention'].state,'unverified');
  assert.equal(caps()['context.operation'].state,'unverified');
  assert.deepEqual(caps()['context.file'].fileExtensions,['txt']);
  assert.deepEqual(caps()['context.file'].fileTransfers,[]);
  assert.equal(caps()['appearance.typeface'].state,'unverified');
  write({packageHash:sha,capabilityEvidence});
  assert.equal(caps()['context.mention'].state,'available');
  assert.equal(caps()['context.operation'].state,'available');
  assert.equal(caps()['projects.move'].state,'unavailable');
  assert.deepEqual(caps()['context.file'].fileExtensions,['txt','pdf']);
  assert.deepEqual(caps()['context.file'].fileTransfers,['drop']);
  assert.equal(caps()['appearance.typeface'].state,process.platform==='win32'?'available':'unverified');
  write({packageHash:sha,capabilityEvidence,appHash:'b'.repeat(64)});
  assert.equal(caps()['chat.send'].state,'unverified');
  assert.equal(caps()['appearance.typeface'].state,'unverified');
 }finally{service.close();}
});

test('2.31 context proof restricts discovery and rechecks native items at send',async()=>{
 let ruleContent='original';
 const rpc:RpcClient={configured:true,async call(method){
  const results:Record<string,any>={
   GetConversationMetadata:{metadata:{projectId,workspaceUris:route.workspaceUris}},
   GetAllRules:{memories:[{memoryId:'fixture-rule',textMemory:{content:ruleContent}}]},
   GetUserSettings:{userSettings:{lastSelectedCascadeModel:246}},
   ReadProject:{project:{id:projectId}},
   GetSlashCommands:{commands:[{info:{name:'plan',type:1}},{info:{name:'unproven',type:1}},{info:{name:'skill-fixture',type:2}}]},
   ListMcpPrompts:{prompts:[{serverName:'test-notes',name:'fixture',arguments:[{name:'subject',required:true}]}]},
   GetMcpPrompt:{messages:[{role:'user',text:'fixture'}]},
   SearchFiles:{results:[{absoluteUri:'file:///C:/fixture/test.txt'},{absoluteUri:'file:///C:/other/foreign.txt'}]},
  };
  return (results[method]??{}) as any;
 }};
 const store=new ContextStore(rpc);
 const verified=new Set(['context.mention.rule','context.mention.file','context.operation.system.plan',prompt]);
 const options={desktop231:true,verifiedOperations:verified,verifiedOperationsOnly:true};
 const mentions=await store.candidates('peer',{kind:'mention',cid,query:'rules:'},options);
 assert.equal(mentions.length,1);
 assert.deepEqual((await store.candidates('peer',{kind:'mention',cid,query:'test'},options)).map(item=>item.label),['test.txt']);
 const rules=await store.prepare('peer',[mentions[0].id],[],verified,route,false,true);
 assert.equal(rules.items[0].item.rule.description,'original');
 ruleContent='changed';
 await assert.rejects(store.prepare('peer',[mentions[0].id],[],verified,route,false,true),/native-context-changed/);

 const commands=await store.candidates('peer',{kind:'operation',cid,query:''},options);
 assert.deepEqual(commands.map(item=>item.label),['plan','test-notes · fixture']);
 const configured=store.configurePrompt('peer',commands[1].id,{subject:'fixture'},verified);
 const scopes=await store.prepare('peer',[commands[0].id,configured.id],[],verified,route,false,true);
 assert.equal(scopes.items[0].item.slashCommand.info.name,'plan');
 assert.deepEqual(scopes.items[1].item.mcpPrompt.messages,[{role:'user',text:'fixture'}]);
 await assert.rejects(store.prepare('peer',[configured.id],[],new Set(),route,false,true),/context-unverified/);
});

test('closing a peer during image preparation cannot restore its context',async()=>{
 const data=createTestDirectory(),file=path.join(data,'fixture.png'),controller=new AbortController();
 fs.writeFileSync(file,'isolated');
 let complete!:()=>void;
 const gate=new Promise<void>(resolve=>complete=resolve);
 const store=new ContextStore({configured:false,call:async()=>({}) as any},async()=>{
  await gate;
  return {inlineData:'eA==',thumbnail:'eA=='};
 });
 const pending=store.attach('old','file',file,['png'],controller.signal);
 controller.abort();store.dropOwner('old');complete();
 await assert.rejects(pending,/connection-closed/);
 const item=await store.attach('new','file',file,['png']);
 await assert.rejects(store.prepare('new',[item.id],['jpg'],new Set(['context.file']),
  {projectId:OUTSIDE_PROJECT,workspaceUris:[],cascadeConfig:{}},false,true),/context-unverified/);
 assert.equal(store.resolve('new',[item.id]).media.length,1);
});

test('transfer permissions are checked again before sending the attachment',async()=>{
 const data=createTestDirectory(),file=path.join(data,randomUUID()+'.txt');
 fs.writeFileSync(file,'fixture');
 const store=new ContextStore({configured:false,call:async()=>({}) as any});
 const item=await store.attach('peer','file',file,['txt'],undefined,'drop');
 await assert.rejects(store.prepare('peer',[item.id],['txt'],new Set(['context.file']),route,false,true),/context-unverified/);
 const payload=await store.prepare('peer',[item.id],['txt'],new Set(['context.file','context.file.drop']),route,false,true);
 assert.equal(payload.media.length,1);
});

test('the 2.31 JPEG proof covers a .jpeg file name and nothing unproven',async()=>{
 const data=createTestDirectory(),file=path.join(data,'photo.jpeg'),proofFile=path.join(data,DESKTOP_231_PROOF);
 fs.writeFileSync(file,'isolated');
 const sends:any[]=[],prepared:string[]=[];
 const rpc:RpcClient={configured:true,async call(method,body){
  if(method==='ListProjects')return {projectIds:[]} as any;
  if(method==='GetConversationMetadata')return {metadata:{projectId:OUTSIDE_PROJECT}} as any;
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}} as any;
  if(method==='SaveMediaAsArtifact')return {uri:'file:///fixture/photo.jpeg'} as any;
  if(method==='SendUserCascadeMessage')sends.push(body);
  return {} as any;
 }};
 const platform={available:()=>false,open:async()=>({observedAt:Date.now()}),foreground:async()=>{},observe:async()=>({}),
  imagesAvailable:()=>true,prepareImage:async(_file:string,extension:string)=>{prepared.push(extension);return {inlineData:'AQ==',thumbnail:'Ag=='};}};
 const service=new BridgeService(data,rpc,platform,false,async()=>DESKTOP_231_HASH);
 const call=(op:BridgeRequest['op'],params:unknown)=>service.handle({apiVersion:1,id:randomUUID(),op,params},'owner');
 const extensions=()=>service.capabilities().capabilities['context.file'].fileExtensions;
 await service.initialize();
 try{
  fs.writeFileSync(proofFile,JSON.stringify({...proofBase,capabilities:DESKTOP_231_CAPABILITIES.filter(key=>key!=='context.file.jpg')}));
  assert.deepEqual(extensions(),['txt','png']);
  assert.equal((await call('context.attach',{kind:'file',path:file})).code,'media-type-unverified');
  fs.writeFileSync(proofFile,JSON.stringify({...proofBase,capabilities:DESKTOP_231_CAPABILITIES}));
  assert.deepEqual(extensions(),['txt','png','jpg','jpeg']);
  const attached=await call('context.attach',{kind:'file',path:file});
  assert.equal(attached.code,'ok');
  assert.deepEqual(prepared,['jpeg']);
  const sent=await call('chat.send',{cid,text:'image',contextIds:[(attached.value as {id:string}).id]});
  assert.equal(sent.status,'confirmed');
  assert.equal(sends.length,1);
  assert.equal(sends[0].media[0].mimeType,'image/jpeg');
  assert.equal(sends[0].media[0].displayName,'photo.jpeg');
 }finally{service.close();}
});

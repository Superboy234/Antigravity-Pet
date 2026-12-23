import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';
import type {RpcClient} from '../context';
import {BRIDGE_VERSION,DESKTOP_231_CAPABILITIES,DESKTOP_231_HASH,DESKTOP_231_PROOF,
 DESKTOP_2312_HASH,DESKTOP_2312_PROOF,DESKTOP_2321_HASH,DESKTOP_2321_PROOF,DESKTOP_2340_HASH,DESKTOP_2340_PROOF,
 DESKTOP_2340_ZH_CN_HASH,DESKTOP_2340_ZH_CN_PROOF,DESKTOP_2351_HASH,DESKTOP_2351_PROOF,
 DESKTOP_2352_HASH,DESKTOP_2400_HASH,desktopScopedProfileForFingerprint,desktopVersionForFingerprint} from '../version';
import {createTestDirectory} from './scratch';

for(const {appVersion,appHash,proofName} of [
 {appVersion:'2.31.2',appHash:DESKTOP_2312_HASH,proofName:DESKTOP_2312_PROOF},
 {appVersion:'2.32.1',appHash:DESKTOP_2321_HASH,proofName:DESKTOP_2321_PROOF},
 {appVersion:'2.34.0',appHash:DESKTOP_2340_HASH,proofName:DESKTOP_2340_PROOF},
 {appVersion:'2.34.0',appHash:DESKTOP_2340_ZH_CN_HASH,proofName:DESKTOP_2340_ZH_CN_PROOF},
 {appVersion:'2.35.1',appHash:DESKTOP_2351_HASH,proofName:DESKTOP_2351_PROOF},
])test(proofName+' requires a matching proof and does not enable unvalidated capabilities',async()=>{
 const data=createTestDirectory();
 const rpc:RpcClient={configured:true,call:async()=>({projectIds:[]}) as any,
  activitySnapshot:async()=>[],questionSnapshot:async()=>undefined};
 const proof={apiVersion:1,bridgeVersion:BRIDGE_VERSION,appVersion,appHash,
  capabilities:[...DESKTOP_231_CAPABILITIES,'context.file.pdf','appearance.typeface','projects.apply']};
 const proofFile=path.join(data,proofName);
 const service=new BridgeService(data,rpc,undefined,false,async()=>appHash);
 fs.writeFileSync(path.join(data,DESKTOP_231_PROOF),JSON.stringify({...proof,appVersion:'2.31.0',appHash:DESKTOP_231_HASH}));
 if(appHash===DESKTOP_2321_HASH)
  fs.writeFileSync(path.join(data,DESKTOP_2312_PROOF),JSON.stringify({...proof,appVersion:'2.31.2',appHash:DESKTOP_2312_HASH,bridgeVersion:'0.3.27'}));
 await service.initialize();
 const caps=()=>service.capabilities().capabilities;
 try{
  assert.equal(service.capabilities().appVersion,appVersion);
  assert.equal(service.capabilities().connected,true);
  assert.equal(caps()['chat.send'].state,['2.34.0','2.35.1'].includes(appVersion)?'unavailable':'unverified');
  const otherLocale=appHash===DESKTOP_2340_HASH?DESKTOP_2340_ZH_CN_HASH:DESKTOP_2340_HASH;
  for(const wrong of [{appVersion:'2.31.0'},{appHash:DESKTOP_231_HASH},{appHash:otherLocale},{bridgeVersion:'0.3.24'},{apiVersion:2}]){
   fs.writeFileSync(proofFile,JSON.stringify({...proof,...wrong}));
   assert.equal(caps()['chat.createOutside'].state,'unverified');
   assert.equal(caps()['activity.read'].state,'unavailable');
  }
  fs.writeFileSync(proofFile,JSON.stringify(proof));
  for(const name of ['chat.send','chat.createOutside','activity.read','question.answer','context.file','context.folder'] as const){
   assert.equal(caps()[name].state,'available',name);
  }
  assert.deepEqual(caps()['context.file'].fileExtensions,['txt']);
  assert.deepEqual(caps()['context.file'].fileTransfers,[]);
  assert.equal(caps()['appearance.typeface'].state,'unverified');
  assert.equal(caps()['projects.apply'].state,'unverified');
 }finally{service.close();}
 assert.equal(desktopVersionForFingerprint(DESKTOP_231_HASH),'2.31.0');
 assert.equal(desktopVersionForFingerprint(appHash.slice(1)+'0'),undefined);
});

test('navigation on newer builds resolves the destination project and falls back for incomplete metadata',async()=>{
 for(const appHash of [DESKTOP_2352_HASH,DESKTOP_2400_HASH,'f'.repeat(64)]){
  const cid=randomUUID(),projectId=randomUUID();
  let valid=true,lookups=0;
  const rpc:RpcClient={configured:true,async call(method,params){
   if(method==='ListProjects')return {projectIds:[projectId]} as any;
   assert.equal(method,'GetConversationMetadata');
   assert.deepEqual(params,{conversationId:cid});
   lookups++;
   return {metadata:valid?{projectId}:{projectId:'invalid'}} as any;
  }};
  const platform={available:()=>true,foreground:async()=>{},observe:async()=>({}),
   async open(target?:string,readProject?:()=>Promise<string|undefined>,history?:boolean){
    assert.equal(target,cid);
    assert.equal(history,false);
    assert.equal(await readProject?.(),valid&&appHash!=='f'.repeat(64)?projectId:undefined);
    return {observedAt:Date.now()};
   }};
  const service=new BridgeService(createTestDirectory(),rpc,platform,false,async()=>appHash);
  try{
   await service.initialize();
   for(valid of [true,false]){
    const response=await service.handle({apiVersion:1,id:randomUUID(),op:'navigation.open',params:{cid}},'fixture');
    assert.equal(response.status,'confirmed');
   }
   assert.equal(lookups,appHash==='f'.repeat(64)?0:2);
   assert.equal(service.capabilities().capabilities['chat.send'].state,'unavailable');
  }finally{service.close();}
 }
});

test('validation mode keeps a new or missing Desktop fingerprint outside the legacy capability gates',async()=>{
 for(const [appHash,expectedVersion] of [
  [DESKTOP_2340_HASH,'2.34.0'],[DESKTOP_2340_ZH_CN_HASH,'2.34.0'],
  [DESKTOP_2352_HASH,'2.35.2'],[DESKTOP_2400_HASH,'2.40.0'],['c'.repeat(64),'unverified'],[undefined,'unverified']
 ] as const){
  const data=createTestDirectory();
  fs.writeFileSync(path.join(data,DESKTOP_2321_PROOF),JSON.stringify({apiVersion:1,bridgeVersion:BRIDGE_VERSION,
   appVersion:'2.32.1',appHash:DESKTOP_2321_HASH,capabilities:DESKTOP_231_CAPABILITIES}));
  const calls:string[]=[];
  const rpc:RpcClient={configured:true,async call(method){
   calls.push(method);
   if(method!=='ListProjects')throw Error('unexpected-native-call');
   return {projectIds:[]} as any;
  }};
  const service=new BridgeService(data,rpc,undefined,true,async()=>appHash);
  try{
   await service.initialize();
   const {appVersion,capabilities}=service.capabilities();
   assert.equal(appVersion,expectedVersion);
   if(expectedVersion!=='2.34.0')assert.equal(desktopScopedProfileForFingerprint(appHash),undefined);
   assert.equal(capabilities['projects.list'].state,'available');
   assert.equal(capabilities.events.state,'available');
   for(const name of ['chat.send','chat.createOutside','activity.read','question.answer','permission.answer','context.file','context.folder'] as const)
    assert.notEqual(capabilities[name].state,'available',name);
   for(const [op,params,expected] of [
    ['chat.create',{text:'fixture'},'background-create-unverified'],
    ['chat.send',{cid:randomUUID(),text:'fixture'},'native-chat-send-unverified'],
    ['projects.apply',{projectId:randomUUID()},'project-route-unverified'],
   ] as const){
    const response=await service.handle({apiVersion:1,id:randomUUID(),op,params},'fixture');
    assert.equal(response.status,'failed');
    assert.equal(response.code,expected);
   }
   assert.deepEqual(calls,['ListProjects']);
  }finally{service.close();}
 }
});

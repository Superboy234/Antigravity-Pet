import test from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';
import {LocalRpc} from '../rpc';import {cascadeConfig, companionCascadeConfig} from '../settings';
test('native initial state is reduced to model/policy preferences before leaving transport',async()=>{
 let closed=false;const server=http.createServer((req,res)=>{
  assert.equal(req.url,'/exa.language_server_pb.LanguageServerService/JetboxSubscribeToState');assert.equal(req.headers['content-type'],'application/connect+json');
  req.resume();req.once('end',()=>{res.writeHead(200,{'content-type':'application/connect+json'});
   const raw=Buffer.from(JSON.stringify({appState:{lastSelectedAgentModel:'MODEL_GOOGLE_GEMINI_2_5_PRO',privateField:'SECRET'},userConfig:{userSettings:{autoExecutionPolicy:'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',artifactReviewMode:'ARTIFACT_REVIEW_MODE_ALWAYS',useAiCredits:false},secret:'SECRET'},state:{otherSecret:'SECRET'}}));const header=Buffer.alloc(5);header.writeUInt32BE(raw.length,1);res.write(header.subarray(0,2));setTimeout(()=>res.write(Buffer.concat([header.subarray(2),raw])),5);
  });res.once('close',()=>{closed=true;});
 });await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const address=server.address() as any;const value=await new LocalRpc('127.0.0.1:'+address.port).selectedPreferences();assert.deepEqual(value,{model:'MODEL_GOOGLE_GEMINI_2_5_PRO',policy:'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',review:'ARTIFACT_REVIEW_MODE_ALWAYS',useAiCredits:false});assert.ok(!JSON.stringify(value).includes('SECRET'));
  // The fixture never ends the stream, so only the client can close it. Wait for that instead of assuming it lands within one 10 ms tick.
  for(const deadline=Date.now()+5000;!closed&&Date.now()<deadline;)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(closed,true);}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('activity snapshot transport returns explicit public scalars and drops other summaries and waiting content',async()=>{
 const cid='00000000-0000-4000-8000-000000000003';const server=http.createServer((req,res)=>{req.resume();req.once('end',()=>{
  assert.equal(req.url,'/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries');
  const raw=Buffer.from(JSON.stringify({updates:{[cid]:{status:'CASCADE_RUN_STATUS_RUNNING',notFullyIdle:true,summary:'SECRET',annotations:{title:'  QA sidebar title ',private:'SECRET'},waitingSteps:[{private:'SECRET'}]},other:{summary:'SECRET'}}})),header=Buffer.alloc(5);header.writeUInt32BE(raw.length,1);res.writeHead(200,{'content-type':'application/connect+json'});res.write(Buffer.concat([header,raw]));
 });});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const rpc=new LocalRpc('127.0.0.1:'+(server.address() as any).port),value=await rpc.activitySnapshot([cid]);
  assert.equal(value.length,1);assert.equal(value[0].state,'waiting');assert.equal(value[0].title,undefined);assert.ok(!JSON.stringify(value).includes('SECRET'));
  const titled=await rpc.activitySnapshot([cid],true);
  assert.deepEqual(titled.map(row=>[row.cid,row.title]),[[cid,'QA sidebar title']]);assert.ok(!JSON.stringify(titled).includes('SECRET'));
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('actual native enum preferences become numeric config without inventing permissive defaults',async()=>{
 const config=await cascadeConfig({configured:true,call:async()=>({}) as any,selectedPreferences:async()=>({model:'MODEL_GOOGLE_GEMINI_2_5_PRO',policy:'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',review:'ARTIFACT_REVIEW_MODE_ALWAYS',useAiCredits:false})});
 assert.equal(config.plannerConfig.planModel,246);assert.equal(config.plannerConfig.toolConfig.runCommand.autoCommandConfig.autoExecutionPolicy,1);assert.equal(config.plannerConfig.toolConfig.notifyUser.artifactReviewMode,1);assert.equal(config.plannerConfig.useAiCredits,false);
 const bad=await cascadeConfig({configured:true,call:async()=>({}) as any,selectedPreferences:async()=>({model:'SECRET',policy:'UNKNOWN',review:'UNKNOWN'})});assert.equal(bad.plannerConfig.planModel,undefined);assert.equal(bad.plannerConfig.toolConfig,undefined);
});

test('companion accepts the current model only when the account catalogue lists it as available', async () => {
 const projectId = '00000000-0000-4000-8000-000000000010';
 const preferred = {modelOrAlias:{model:'MODEL_PLACEHOLDER_M418'}};
 const fallback = {modelOrAlias:{model:246}};
 let catalog: unknown = [preferred, fallback];
 let disconnected = false;
 const rpc = {configured:true, selectedPreferences:async () => ({model:1418}), async call(method:string, body:unknown) {
  if (method === 'ReadProject') return {project:{id:projectId}};
  if (method === 'GetUserSettings') return {userSettings:{lastSelectedCascadeModel:246}};
  assert.equal(method,'GetUserStatus');
  assert.deepEqual(body,{});
  if (disconnected) throw Error('rpc-timeout');
  return {userStatus:{cascadeModelConfigData:{clientModelConfigs:catalog}}};
 }} as Parameters<typeof companionCascadeConfig>[0];
 assert.equal((await companionCascadeConfig(rpc,projectId)).plannerConfig.planModel,1418);
 for (const rows of [[fallback], [{...preferred,disabled:true},fallback], [preferred,preferred]]) {
  catalog = rows;
  await assert.rejects(companionCascadeConfig(rpc,projectId), /^Error: companion-native-model-unavailable$/);
 }
 catalog = null;
 await assert.rejects(companionCascadeConfig(rpc,projectId), /companion-native-model-catalog-unavailable/);
 disconnected = true;
 await assert.rejects(companionCascadeConfig(rpc,projectId), /companion-native-model-catalog-unavailable/);
});

test('summary inspection returns only explicit CID membership, never summaries or waiting steps',async()=>{
 const cid='00000000-0000-4000-8000-000000000003';const server=http.createServer((req,res)=>{req.resume();req.once('end',()=>{
  assert.equal(req.url,'/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries');
  const raw=Buffer.from(JSON.stringify({updates:{[cid]:{summary:'SECRET-TITLE',waitingSteps:[{private:'SECRET'}]}}})),header=Buffer.alloc(5);header.writeUInt32BE(raw.length,1);res.writeHead(200,{'content-type':'application/connect+json'});res.write(Buffer.concat([header,raw]));
 });});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const rpc=new LocalRpc('127.0.0.1:'+(server.address() as any).port);assert.equal(await rpc.summaryPresent(cid),true);assert.equal(await rpc.summaryPresent('00000000-0000-4000-8000-000000000004'),false);}
 finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

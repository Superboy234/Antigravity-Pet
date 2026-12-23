import test from 'node:test';import assert from 'node:assert/strict';
import path from 'node:path';import {pathToFileURL} from 'node:url';
import {mcpPromptCapability,nativeCandidates,prepareNativeScope} from '../native-candidates';
import {ContextStore} from '../context';
import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';
import {DESKTOP_229_HASH} from '../version';
import type {BridgeRequest,ContextItem} from '../protocol';
import {createTestDirectory} from './scratch';
const cid='57e2d580-df43-4eda-b90f-a05b06594033';
function rpc(responses:Record<string,unknown>){const calls:Array<{method:string;body:any}>=[];return {calls,call:async<T=any>(method:string,body:unknown)=>{calls.push({method,body});const value=responses[method];if(value instanceof Error)throw value;return (value??{}) as T;}};}
test('bare mentions expose navigation categories, not fake file candidates or eager private data',async()=>{
 const client=rpc({});const rows=await nativeCandidates(client,{kind:'mention',query:''});assert.deepEqual(rows,[{kind:'mention',label:'Rules',category:'rules:'},{kind:'mention',label:'Conversation',category:'conversation:'}]);assert.equal(client.calls.length,0);assert.equal(rows.some(r=>r.scope),false);
});
test('rules use native project/global mapping and retain text only in server-side scope',async()=>{
 const client=rpc({GetAllRules:{memories:[{memoryId:'global-rule',textMemory:{content:'USER-SELECTABLE-CONTENT'}},{memoryId:'project-rule',scope:{projectScope:{absoluteFilePath:'file:///C:/rules/one.md',filePath:'rules/one.md'}},textMemory:{content:'PROJECT-CONTENT'}}]}});
 const rows=await nativeCandidates(client,{kind:'mention',query:'rules:'},{workspaceUris:['file:///C:/project']});assert.equal(rows.length,2);assert.deepEqual(client.calls[0].body,{workspaceUris:['file:///C:/project']});assert.equal(rows[0].label,'global-rule');assert.equal(rows[0].scope?.rule.rulePath,'global-rule');assert.equal(rows[1].scope?.rule.rulePath,'file:///C:/rules/one.md');assert.equal(rows[1].scope?.rule.ruleName,'rules/one.md');assert.ok(!rows.some(r=>r.label.includes('CONTENT')));
});
test('conversation native cascadeId is preserved and malformed IDs discarded',async()=>{
 const client=rpc({SearchConversations:{results:[{cascadeId:cid,title:'Correct conversation'},{cascadeId:'../bad',title:'Bad'}]}});const rows=await nativeCandidates(client,{kind:'mention',query:'conversation:hello'});assert.equal(rows.length,1);assert.equal(rows[0].scope?.conversation.id,cid);assert.deepEqual(client.calls[0],{method:'SearchConversations',body:{query:'hello',limit:30}});
});
test('protobuf omitted repeated fields normalize to empty arrays',async()=>{
 const client=rpc({});assert.deepEqual(await nativeCandidates(client,{kind:'mention',query:'rules:'}),[]);assert.deepEqual(await nativeCandidates(client,{kind:'mention',query:'conversation:'}),[]);assert.deepEqual(await nativeCandidates(client,{kind:'operation',query:''},{cascadeConfig:{}}),[]);
});
test('actions merge native slash, workflow and MCP with parameters from prompt discovery',async()=>{
 const client=rpc({GetSlashCommands:{commands:[{info:{name:'browser',type:'SLASH_COMMAND_TYPE_SYSTEM'},title:'Browser'},{info:{name:'needs'},arguments:[{name:'x',required:true}]}]},GetAllWorkflows:{workflows:[{name:'Review',path:'file:///C:/review.md',content:'SELECTED-WORKFLOW-CONTENT'}]},ListMcpPrompts:{prompts:[{serverName:'notes',name:'optional',arguments:[]},{serverName:'notes',name:'required',arguments:[{name:'subject',required:true}]}]}});
 const rows=await nativeCandidates(client,{kind:'operation',query:'',cid},{cascadeConfig:{plannerConfig:{}},workspaceUris:['file:///C:/project']});assert.equal(rows.length,5);assert.equal(rows.find(r=>r.label==='needs')?.disabled,true);assert.deepEqual(rows.find(r=>r.label==='notes · required')?.promptArguments,[{name:'subject',required:true}]);assert.equal(rows.find(r=>r.label==='Review')?.scope?.recipe.systemPrompt,'SELECTED-WORKFLOW-CONTENT');assert.equal(client.calls.some(c=>c.method==='GetMcpPrompt'),false);assert.equal(client.calls.find(c=>c.method==='GetSlashCommands')?.body.cascadeId,cid);
});
test('missing native cascade config skips invalid slash RPC while preserving independent sources',async()=>{
 const client=rpc({GetAllWorkflows:{workflows:[{name:'Workflow',path:'file:///C:/w.md',content:'CONTENT'}]}}),errors:string[]=[];const rows=await nativeCandidates(client,{kind:'operation',query:''},{onSourceError:(s,c)=>errors.push(s+':'+c)});assert.equal(rows.length,1);assert.equal(client.calls.some(c=>c.method==='GetSlashCommands'),false);assert.deepEqual(errors,['GetSlashCommands:candidate-config-required']);
});
test('browser is the native slash scope and does not fetch unrelated workflow/MCP sources',async()=>{
 const client=rpc({GetSlashCommands:{commands:[{info:{name:'browser',type:'SLASH_COMMAND_TYPE_SYSTEM'},title:'Browser'},{info:{name:'plan'}}]}});const rows=await nativeCandidates(client,{kind:'browser',query:''},{cascadeConfig:{},browserEnabled:true});assert.equal(rows.length,1);assert.equal(rows[0].scope?.slashCommand.info.name,'browser');assert.deepEqual(client.calls.map(c=>c.method),['GetSlashCommands']);
});

test('browser discovery does not create a fallback or enable an unverified scope through Actions',async()=>{
 for(const response of [{},new Error('unavailable')]){
  const rows=await nativeCandidates(rpc({GetSlashCommands:response}),{kind:'browser',query:''},{cascadeConfig:{},browserEnabled:true});
  assert.deepEqual(rows,[]);
 }
 const discovery=rpc({GetSlashCommands:{commands:[{info:{name:'browser',type:1},title:'Browser'}]}});
 const actions=await nativeCandidates(discovery,{kind:'operation',query:''},{cascadeConfig:{}});
 assert.deepEqual(actions,[{kind:'operation',label:'Browser',disabled:true}]);
});
test('browser selection requires proof and rechecks native policy and Chrome before sending',async()=>{
 const responses={
  GetConversationMetadata:{metadata:{}},
  GetMendelFlags:{experimentConfig:{experiments:[{keyString:'enable-browser-subagent-v2'}]}},
  FetchAdminControls:{adminControlsApplicable:true,browserControls:{browserEnabled:true}},
  GetSlashCommands:{commands:[{info:{name:'browser',type:1,definitionPath:'/native',ignored:true}}]},
  CheckDevToolsActivePort:{exists:false},
 };
 const client=rpc(responses);
 const store=new ContextStore({...client,configured:true,conversationCloud:async id=>id!==cid});
 const query={kind:'browser' as const,query:'',cid};
 const verified=new Set(['context.browser']);
 const options={browserEnabled:true,verifiedOperations:verified};
 const route={cid,workspaceUris:[],cascadeConfig:{}};
 assert.equal((await store.candidates('owner',query,{browserEnabled:true}))[0].disabled,true);
 assert.equal(client.calls.some(c=>c.method==='FetchAdminControls'),false);
 const [row]=await store.candidates('owner',query,options);
 assert.equal(row.disabled,undefined);
 assert.equal(client.calls.some(c=>c.method==='CheckDevToolsActivePort'),false);
 const select=[row.id];
 await assert.rejects(()=>store.prepare('owner',select,[],new Set(),route),/browser-policy-unverified/);
 await assert.rejects(()=>store.prepare('owner',select,[],verified,{...route,cid:'8a83a0ec-6942-4e8b-b83a-e4844b31ea3d'}),/browser-route-unverified/);
 responses.FetchAdminControls.browserControls.browserEnabled=false;
 await assert.rejects(()=>store.prepare('owner',select,[],verified,route),/browser-policy-denied/);
 assert.equal(client.calls.some(c=>c.method==='CheckDevToolsActivePort'),false);
 responses.FetchAdminControls.browserControls.browserEnabled=true;
 await assert.rejects(()=>store.prepare('owner',select,[],verified,route),/browser-chrome-not-ready/);
 responses.CheckDevToolsActivePort.exists=true;
 const prepared=await store.prepare('owner',select,[],verified,route);
 assert.deepEqual(prepared.items,[{item:{slashCommand:{info:{name:'browser',type:1,definitionPath:'/native'},argumentValues:{}}}}]);
 assert.deepEqual(client.calls.at(-1),{method:'CheckDevToolsActivePort',body:{}});
});
test('production Actions enables skills and workflows and leaves unverified command families disabled',async()=>{
 const workflowPath=path.resolve('workspace/legacy.md');
 const client=rpc({GetSlashCommands:{commands:[
  {info:{name:'shared',type:'SLASH_COMMAND_TYPE_SKILL'}},
  {info:{name:'with-argument',type:2},arguments:[{name:'target',required:true}]},
  {info:{name:'system',type:1}},
 ]},GetAllWorkflows:{workflows:[{name:'shared',path:workflowPath,content:'superseded'},{name:'legacy',path:workflowPath,content:'synthetic'}]},
 ListMcpPrompts:{prompts:[{serverName:'example',name:'remote-prompt'}]}});
 const rows=await nativeCandidates(client,{kind:'operation',query:''},{cascadeConfig:{},verifiedOperationsOnly:true});
 assert.deepEqual(rows.map(row=>[row.label,row.disabled===true]),[['shared',false],['with-argument',true],['system',true],['legacy',false],['example · remote-prompt',true]]);
 assert.equal(rows.find(row=>row.label==='legacy')?.scope?.recipe.uri,pathToFileURL(workflowPath).href);
 assert.ok(rows.every(row=>!row.disabled||row.scope===undefined));
});
test('MCP prompt resolution uses native ProtoJSON message fields only on explicit preparation',async()=>{
 const response={messages:[{role:'user',text:'SELECTED-NATIVE-PROMPT'}]};
 const client=rpc({ListMcpPrompts:{prompts:[{serverName:'notes',name:'test',arguments:[]}]},GetMcpPrompt:response});
 const [row]=await nativeCandidates(client,{kind:'operation',query:'test'});
 assert.equal(client.calls.some(c=>c.method==='GetMcpPrompt'),false);
 const scope=await prepareNativeScope(client,row.scope!);
 assert.deepEqual(scope.mcpPrompt.messages,response.messages);
 assert.deepEqual(client.calls.at(-1),{method:'GetMcpPrompt',body:{serverName:'notes',name:'test',arguments:{}}});
 response.messages[0]=Object.assign({role:'user',text:'ambiguous'},{media:{mimeType:'image/png'}});
 await assert.rejects(()=>prepareNativeScope(client,row.scope!),/invalid-prompt-result/);
});
test('parameterized MCP prompt attachment uses validated owner-scoped values and an exact proof',async()=>{
 const args=[{name:'subject',required:true},{name:'optional'}];
 const verified=new Set([mcpPromptCapability('notes','test',args)]);
 const prompts=[{serverName:'notes',name:'test',arguments:args},{serverName:'other',name:'test',arguments:args}];
 const messages=[{role:'user',text:'fixture'}];
 const client=rpc({ListMcpPrompts:{prompts},GetMcpPrompt:{messages}});
 const store=new ContextStore({...client,configured:true});
 const [draft,unverified]=await store.candidates('owner',{kind:'operation',query:'test'},{verifiedOperationsOnly:true,verifiedOperations:verified});
 assert.equal(unverified.disabled,true);
 assert.throws(()=>store.configurePrompt('other',draft.id,{subject:'value'},verified),/context-expired/);
 assert.throws(()=>store.configurePrompt('owner',draft.id,{subject:'   '},verified),/prompt-arguments-required/);
 assert.throws(()=>store.configurePrompt('owner',draft.id,{subject:'value',unexpected:'value'},verified),/invalid-prompt-arguments/);
 const attached=store.configurePrompt('owner',draft.id,{subject:'first\nsecond',optional:''},verified);
 assert.notEqual(attached.id,draft.id);
 assert.equal(attached.promptArguments,undefined);
 await assert.rejects(()=>store.prepare('owner',[draft.id],[],verified),/prompt-arguments-required/);
 await assert.rejects(()=>store.prepare('owner',[attached.id],[],new Set()),/mcp-prompt-unverified/);
 assert.equal(client.calls.some(c=>c.method==='GetMcpPrompt'),false);
 const prepared=await store.prepare('owner',[attached.id],[],verified);
 const values={subject:'first\nsecond'};
 assert.deepEqual(client.calls.at(-1),{method:'GetMcpPrompt',body:{serverName:'notes',name:'test',arguments:values}});
 assert.deepEqual(prepared.items[0].item.mcpPrompt.argumentValues,values);
 assert.deepEqual(prepared.items[0].item.mcpPrompt.messages,messages);
 assert.deepEqual(client.calls.slice(-2).map(call=>call.method),['ListMcpPrompts','GetMcpPrompt']);
 prompts[0]={...prompts[0],arguments:[{name:'renamed',required:true}]};
 await assert.rejects(()=>store.prepare('owner',[attached.id],[],verified),/mcp-prompt-changed/);
 assert.equal(client.calls.at(-1)?.method,'ListMcpPrompts');
 assert.equal(client.calls.filter(call=>call.method==='GetMcpPrompt').length,1);
});
test('verified native system commands are rechecked against the destination before send',async()=>{
 const native={commands:[
  {info:{name:'grill-me',type:1,displayName:'First',unknownField:'not in the descriptor'}},
  {info:{name:'boost',type:1}},
  {info:{name:'browser',type:1}},
  {info:{name:'browser-vision',type:1}},
  {info:{name:'btw',type:1}},
  {info:{name:'schedule',type:1},arguments:[{name:'when'}]},
  {info:{name:'plugin-action',type:1,plugin:{name:'example'}}},
  {info:{name:'duplicate',type:1}},
  {info:{name:'duplicate',type:1}},
 ]};
 const client=rpc({GetSlashCommands:native});
 const store=new ContextStore({...client,configured:true});
 const verified=new Set(['grill-me','schedule','plugin-action','duplicate','browser-vision','btw'].map(name=>'context.operation.system.'+name));
 const rows=await store.candidates('owner',{kind:'operation',query:''},{verifiedOperationsOnly:true,verifiedOperations:verified});
 assert.deepEqual(rows.map(row=>[row.label,!!row.disabled]),[['First',false],['boost',true],['browser',true],
  ['browser-vision',true],['btw',true],['schedule',true],['plugin-action',true],['duplicate',true],['duplicate',true]]);
 const route={cid,workspaceUris:['file:///C:/fixture'],cascadeConfig:{plannerConfig:{planModel:246}}};
 native.commands[0].info.displayName='Current';
 const context=await store.prepare('owner',[rows[0].id],[],verified,route);
 assert.deepEqual(client.calls.at(-1),{method:'GetSlashCommands',body:{workspaceUris:route.workspaceUris,cascadeId:cid,cascadeConfig:route.cascadeConfig}});
 assert.deepEqual(context.items,[{item:{slashCommand:{info:{name:'grill-me',type:1,displayName:'Current'},argumentValues:{}}}}]);
 native.commands.push({info:{name:'grill-me',type:1}});
 await assert.rejects(()=>store.prepare('owner',[rows[0].id],[],verified,route),/system-command-unavailable/);
 native.commands.pop();
 Object.assign(native.commands[0].info,{definitionPath:'/different'});
 await assert.rejects(()=>store.prepare('owner',[rows[0].id],[],verified,route),/system-command-unavailable/);
 native.commands.shift();
 await assert.rejects(()=>store.prepare('owner',[rows[0].id],[],verified,route),/system-command-unavailable/);
 await assert.rejects(()=>store.prepare('owner',[rows[0].id],[],new Set(),route),/system-command-unverified/);
});
test('one source failure preserves other actions and reports stable error codes',async()=>{
 const client=rpc({GetSlashCommands:new Error('PRIVATE-SERVER-ERROR'),GetAllWorkflows:{workflows:[{name:'Available',path:'file:///C:/a.md',content:'CONTENT'}]}}),errors:string[]=[];const rows=await nativeCandidates(client,{kind:'operation',query:''},{cascadeConfig:{},onSourceError:(s,c)=>errors.push(s+':'+c)});assert.equal(rows.length,1);assert.deepEqual(errors,['GetSlashCommands:candidate-source-unavailable']);
});

test('shortened conversation titles and prompt descriptions reach the native send as valid text',async()=>{
 const items:any[]=[];
 const client=rpc({
  ListProjects:{projectIds:[]},
  GetConversationMetadata:{metadata:{projectId:'outside-of-project'}},
  GetUserSettings:{userSettings:{lastSelectedCascadeModel:246}},
  SearchConversations:{results:[{cascadeId:cid,title:'t'.repeat(239)+'😀 more'}]},
  ListMcpPrompts:{prompts:[{serverName:'notes',name:'draft',arguments:[{name:'subject',description:'d'.repeat(499)+'😀 more'}]}]},
  GetMcpPrompt:{messages:[{role:'user',text:'fixture'}]},
 });
 const service=new BridgeService(createTestDirectory(),{configured:true,call:async(method:string,body:any)=>{
  if(method==='SendUserCascadeMessage')items.push(...body.items);
  return client.call(method,body);
 }},undefined,true,async()=>DESKTOP_229_HASH);
 await service.initialize();
 try{
  const request=(op:BridgeRequest['op'],params:unknown)=>service.handle({apiVersion:1,id:randomUUID(),op,params},'owner');
  const pick=async(kind:string,query:string)=>((await request('context.candidates',{kind,query,cid})).value as ContextItem[])[0].id;
  const conversation=await pick('mention','conversation:t');
  const prompt=await request('context.configurePrompt',{id:await pick('operation',''),values:{}});
  const sent=await request('chat.send',{cid,text:'fixture',contextIds:[conversation,(prompt.value as ContextItem).id]});
  assert.equal(sent.code,'accepted-by-antigravity');
 }finally{service.close();}
 const title=items[0].item.conversation.title,description=items[1].item.mcpPrompt.arguments[0].description;
 assert.deepEqual([title,description].map(text=>/\p{Surrogate}/u.test(text)),[false,false]);
 assert.deepEqual([title,description],['t'.repeat(239)+'😀','d'.repeat(499)+'😀']);
});

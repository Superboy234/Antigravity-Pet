// Isolated UI acceptance harness. All App RPCs are local deterministic fakes.
// Does not connect to Antigravity, install plugins, or touch maintained state.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),workspace=path.resolve(root,'../../.work/qa/gemini-desktop-pet'); fs.mkdirSync(workspace,{recursive:true});
const chatOutcomes=process.argv.includes('--chat-outcomes');
const closeInFlight=process.argv.includes('--close-inflight');
const captureMini=process.argv.includes('--capture-mini');
const attachments=process.argv.includes('--attachments');
const dragAcceptance=process.argv.includes('--drag-acceptance');
const edgeStart=process.argv.includes('--edge-start=top-left')?-100000:process.argv.includes('--edge-start')?100000:100;
const recordCharacter=process.argv.includes('--record-character-window');
const mode=attachments?'attachment-ui':chatOutcomes?'chat-outcomes':closeInFlight?'close-inflight':captureMini?'capture-mini':dragAcceptance?'drag-acceptance':recordCharacter?'character-window':null;
const base=mode?fs.mkdtempSync(path.join(workspace,'pet-v3-'+mode+'-')):path.join(workspace,'pet-v3-interaction-test');
const data=path.join(base,'pet'),bridgeData=path.join(base,'bridge');
const scope='pet-ui-acceptance-'+randomUUID();process.env.AGY_BRIDGE_DATA=bridgeData;process.env.AGY_BRIDGE_PIPE_SCOPE=scope;
const {BridgeService}=require('../../antigravity-bridge/dist/service'),{BridgeServer}=require('../../antigravity-bridge/dist/server'),{pipeAddress}=require('../../antigravity-bridge/dist/address'),{DESKTOP_229_HASH}=require('../../antigravity-bridge/dist/version');
const {initial}=require('../dist/core');let service,server,child;const conversations=new Set(),projectId='00000000-0000-4000-8000-000000000010';
const report={scope:'OFFLINE UI TEST ONLY; not live Antigravity evidence',at:new Date().toISOString(),sends:[],attempts:[],navigation:[],foreground:0};
function save(){fs.writeFileSync(path.join(base,'harness-report.json'),JSON.stringify(report,null,2));}
const rpc={configured:true,async call(method,body){
 if(method==='ListProjects')return {projectIds:['outside-of-project',projectId]};
 if(method==='ReadProjects')return {projects:[{id:'outside-of-project',name:'Outside of Project'},{id:projectId,name:'UI 測試專案',backendType:1}]};
 if(method==='ReadProject')return {project:{id:projectId,name:'UI 測試專案',backendType:1,settings:{artifactReviewMode:1}}};
 if(method==='GetUserSettings')return {userSettings:chatOutcomes&&report.attempts.length===1?{}:{lastSelectedCascadeModel:246,cascadeAutoExecutionPolicy:1,artifactReviewMode:1}};
 if(method==='SearchFiles')return {results:[]};
 if(method==='GetAllRules')return {memories:[{memoryId:'UI 測試規則',textMemory:{content:'Offline UI test rule.'}}]};
 if(method==='SearchConversations')return {results:[{cascadeId:'00000000-0000-4000-8000-000000000003',title:'UI 測試對話'}]};
 if(method==='GetSlashCommands')return {commands:[{info:{name:'browser',type:1},title:'Browser'},{info:{name:'needs-argument',type:2},title:'需要參數的操作',arguments:[{name:'value',required:true}]},{info:{name:'test-operation',type:2},title:'UI 測試操作'}]};
 if(method==='GetAllWorkflows')return {workflows:[]};if(method==='ListMcpPrompts')return {prompts:[]};
 if(method==='StartCascade'){const cid=randomUUID();conversations.add(cid);return {cascadeId:cid};}
 if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project',workspaceUris:[]},numSteps:0};
 if(method==='SendUserCascadeMessage'){
  report.sends.push({cid:body.cascadeId,textItemCount:body.items.filter(x=>typeof x.text==='string').length,textLength:body.items.reduce((sum,x)=>sum+(x.text?.length??0),0),scopeCount:body.items.filter(x=>x.item).length,mediaCount:body.media?.length??0});save();
  if(attachments){
   const {pathToFileURL}=require('node:url');
   report.attachmentCheck={textMedia:body.media?.[0]?.mimeType==='text/plain'&&Buffer.from(body.media[0].inlineData,'base64').toString()==='fixture only\n',folderScope:body.items.some(x=>x.item?.file?.absoluteUri===pathToFileURL(path.join(base,'sample folder')).href)};
   save();
  }
  if(chatOutcomes&&report.attempts.length===3)throw Error('rpc-timeout');
  if(chatOutcomes&&report.attempts.length===2){
   const until=Date.now()+25000;
   while(!fs.existsSync(path.join(base,'accept-send'))&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50));
   if(!fs.existsSync(path.join(base,'accept-send')))throw Error('rpc-timeout');
  }
  if(closeInFlight&&report.sends.length===1){
   const release=path.join(base,'release-first-send'),deadline=Date.now()+42000;
   while(!fs.existsSync(release)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
   if(!fs.existsSync(release))throw Error('rpc-timeout');
  }
  service.events.accept({version:1,id:randomUUID(),cid:body.cascadeId,at:Date.now(),event:'PreInvocation',source:'hook'});
  setTimeout(()=>service.events.accept({version:1,id:randomUUID(),cid:body.cascadeId,at:Date.now(),event:'Stop',source:'hook',fullyIdle:true,public:'離線 UI 測試回覆；沒有連接 Antigravity。'}),150);return {};
 }
 return {};
}};
(async()=>{fs.mkdirSync(data,{recursive:true});fs.mkdirSync(bridgeData,{recursive:true});
 if(attachments){fs.mkdirSync(path.join(base,'sample folder'));fs.writeFileSync(path.join(base,'sample file.txt'),'fixture only\n');}
 const state=initial();state.settings.x=edgeStart;state.settings.y=edgeStart;state.settings.systemNotifications=false;state.settings.idleActions=false;if(chatOutcomes)state.settings.sendKey='ctrl-enter';fs.writeFileSync(path.join(data,'state.json'),JSON.stringify(state));
 const token=randomUUID();fs.writeFileSync(path.join(bridgeData,'access.json'),JSON.stringify({token}));
 const capabilities=['chat.send','chat.createOutside','context.file','context.folder'];
 if(!attachments)capabilities.push('context.mention','context.operation','context.browser','projects.apply');
 fs.writeFileSync(path.join(bridgeData,'validated-capabilities.json'),JSON.stringify({apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities}));
 service=new BridgeService(bridgeData,rpc,{available:()=>true,observe:async()=>({ok:true,foreground:false}),open:async cid=>{report.navigation.push(cid??null);save();},foreground:async()=>{report.foreground++;save();}},false,async()=>DESKTOP_229_HASH);await service.initialize();
 if(chatOutcomes||closeInFlight){const handle=service.handle.bind(service);service.handle=async(request,owner)=>{
  if(request.op!=='chat.create'&&request.op!=='chat.send')return handle(request,owner);
  const attempt={op:request.op,status:'pending'};report.attempts.push(attempt);save();
  const result=await handle(request,owner);attempt.status=result.status;attempt.code=result.code;save();
  // The journal has the new CID, but the second window's create acknowledgement was lost.
  if(closeInFlight&&request.op==='chat.create'&&report.attempts.length===2&&result.status==='confirmed')
   return {...result,status:'unknown',code:'bridge-disconnected',value:undefined};
  if(closeInFlight&&request.op==='chat.send'&&result.status==='confirmed')return {...result,value:{cid:report.sends[0].cid}};
  return result;
 };}
 server=new BridgeServer(service,{address:pipeAddress(),data:bridgeData,token});await server.listen();save();
 const electron=process.env.GEMINI_PET_ELECTRON;if(!electron||!fs.existsSync(electron))throw Error('existing-electron-required');
 const entry=closeInFlight?'scripts/close-inflight-electron.cjs':captureMini?'scripts/capture-mini-electron.cjs':'dist/main.js';
 const appArgs=[path.join(root,entry),...(recordCharacter?['--record-character-window']:[]),...(dragAcceptance?['--measure-pointer']:[])];
 child=spawn(electron,appArgs,{cwd:root,windowsHide:false,stdio:['ignore','pipe','pipe'],env:{...process.env,GEMINI_PET_TEST:'1',GEMINI_PET_DATA:data}});
 child.stdout.on('data',chunk=>process.stdout.write(chunk));child.stderr.on('data',chunk=>process.stderr.write(chunk));
 fs.writeFileSync(path.join(base,'harness-runtime.json'),JSON.stringify({pid:process.pid,childPid:child.pid,data,started:Date.now(),isolated:true},null,2));
 child.on('exit',async code=>{report.exited=code;save();await server.close();process.exit(code??1);});
 const stop=()=>{fs.mkdirSync(path.join(data,'inbox'),{recursive:true});fs.writeFileSync(path.join(data,'inbox',randomUUID()+'.json'),JSON.stringify({event:'quit'}));};
 process.on('SIGINT',stop);process.on('SIGTERM',stop);setTimeout(stop,20*60*1000).unref();
 console.log(JSON.stringify({ready:true,data,bridgeData,isolated:true,realAppMessages:false}));
})().catch(async error=>{console.error(error.message);if(child)child.kill();if(server)await server.close();process.exitCode=1;});

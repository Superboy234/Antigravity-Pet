// Two independent follow-ups in existing synthetic CIDs. Never resend.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),work=path.resolve(root,'../../work'),bridge=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_DATA=bridge;
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient,BridgeSession}=require('../../antigravity-bridge/dist/client');
const {initial}=require('../dist/core');
const client=new BridgeClient({timeout:45000}),session=new BridgeSession(client);
const runs=[
 {cid:'dbc92231-28f1-4c7c-b9bb-c854fc788d8a',projectKind:'outside',seconds:25},
 {cid:'90e7e9f7-2e37-450c-904b-843c60b21af2',projectKind:'project',seconds:35},
].map(run=>{const id=randomUUID();return {...run,id,begin:`PET_MULTI_BEGIN_${id.slice(0,8)}`,end:`PET_MULTI_END_${id.slice(0,8)}`};});
const cids=runs.map(run=>run.cid),guard=path.join(bridge,'concurrent-activity-validation-attempt.json');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function read(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}}
async function until(check,timeout=10000){
 const deadline=Date.now()+timeout;
 do{const answer=check();if(answer)return answer;await delay(70);}while(Date.now()<deadline);
 throw Error('observer-timeout');
}
function inbox(data,event){
 const dir=path.join(data,'inbox');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,randomUUID()+'.json');
 fs.writeFileSync(file+'.tmp',JSON.stringify(event));fs.renameSync(file+'.tmp',file);
}
async function inspectPet(data){
 const file=path.join(data,'ui-test-observation.json'),prior=read(file)?.at??0;
 inbox(data,{event:'test-inspect',inspectLive:true});
 return until(()=>{const row=read(file);return row?.at>prior&&row.live&&row;},2800);
}
function markerCounts(run){
 const log=path.join(os.homedir(),'.gemini','antigravity','brain',run.cid,'.system_generated','logs','transcript.jsonl');
 const inputs=new Set(),replies=new Set(),systems=new Set();
 if(fs.existsSync(log))for(const line of fs.readFileSync(log,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','PLANNER_RESPONSE','SYSTEM_MESSAGE'].includes(row?.type)||typeof row.content!=='string'||!row.content.includes(run.end))continue;
  const key=row.step_index??line.length;
  if(row.type==='USER_INPUT')inputs.add(key);
  if(row.type==='PLANNER_RESPONSE')replies.add(key);
  if(row.type==='SYSTEM_MESSAGE')systems.add(key);
 }
 return {userInputs:inputs.size,publicReplies:replies.size,systemMessages:systems.size};
}
async function assertIdle(){
 const results=await client.request('activity.inspect',{cids});
 assert.equal(results.status,'confirmed');
 assert.ok(cids.every(cid=>results.value?.some(row=>row.cid===cid&&row.present&&row.state==='idle')),'Both test conversations must be idle.');
}

async function main(){
 assert.ok(!fs.existsSync(guard),'A concurrent attempt exists. Observe it without resending.');
 const exe=process.env.GEMINI_PET_ELECTRON;
 assert.ok(exe&&fs.existsSync(exe),'Existing Electron runtime required.');
 const cap=(await client.request('capabilities')).value;
 assert.equal(cap?.appVersion,'2.29.0');
 assert.equal(cap.capabilities['chat.send']?.state,'available');
 assert.equal(cap.capabilities['activity.read']?.state,'available');
 for(const run of runs){
  const chat=(await client.request('chat.inspect',{cid:run.cid})).value;
  assert.ok(chat?.nativeSummaryPresent&&chat.selectedModelConfigured&&chat.projectKind===run.projectKind);
 }
 await assertIdle();
 const data=fs.mkdtempSync(path.join(work,'pet-v3-live-concurrent-')),state=initial(),floor=Date.now();
 state.settings.systemNotifications=false;state.settings.idleActions=false;state.settings.x=100;state.settings.y=100;
 fs.writeFileSync(path.join(data,'state.json'),JSON.stringify(state));
 const child=spawn(exe,[path.join(root,'dist/main.js'),'--observe-live-activity'],{cwd:root,windowsHide:false,stdio:'ignore',env:{...process.env,
  GEMINI_PET_TEST:'1',GEMINI_PET_TEST_CIDS:cids.join(','),GEMINI_PET_TEST_EVENT_FLOOR:String(floor),GEMINI_PET_DATA:data}});
 const terminal=new Promise(resolve=>{
  child.once('exit',(code,signal)=>resolve({code,signal}));
  child.once('error',()=>resolve({code:null,signal:null,failedToStart:true}));
 });
 const events=[],samples=[];let started=Infinity,disconnectedAt=0,restoredAt=0;
 session.on('event',event=>{
  const v=event.value,run=runs.find(r=>r.cid===v?.cid);
  if(event.kind!=='activity'||!run||v.at<started)return;
  events.push({cid:run.cid,at:v.at,event:v.event,source:v.source,fullyIdle:v.fullyIdle,error:v.error,
   tool:v.event==='PostToolUse'&&v.tool==='run_command'?'run_command':undefined,
   begin:typeof v.public==='string'&&v.public.includes(run.begin),end:typeof v.public==='string'&&v.public.includes(run.end)});
 });
 session.start();
 let report;
 try{
  await until(()=>read(path.join(data,'runtime.json'))?.pid&&session.connected,20000);
  const readyDeadline=Date.now()+20000;
  let ready;
  do{ready=await inspectPet(data);if(ready.connection?.ok)break;await delay(300);}while(Date.now()<readyDeadline);
  assert.ok(ready.connection?.ok&&ready.main?.visible&&!ready.live.foregroundCid,'Pet or foreground scope not ready.');
  await assertIdle();
  started=Date.now();
  const intent={started,runs,status:'intent-recorded',retry:false};
  fs.writeFileSync(guard,JSON.stringify(intent,null,2),{flag:'wx'});
  const results=await Promise.all(runs.map(async run=>{
   const text=`這是桌寵並行活動驗證。請公開簡短說明「${run.begin}」，然後只執行一次 powershell.exe -NoProfile -Command "Start-Sleep -Seconds ${run.seconds}"。不讀寫檔案，不使用網路。工具完成後只回覆「${run.end}」。若目前權限要求核准，保留提示，勿繞過。`;
   try{const result=await client.request('chat.send',{cid:run.cid,text},run.id);return {cid:run.cid,status:result.status,code:result.code};}
   catch{return {cid:run.cid,status:'unknown',code:'request-unconfirmed'};}
  }));
  fs.writeFileSync(guard,JSON.stringify({...intent,results},null,2));
  const deadline=started+125000;
  let doneSamples=0;
  while(Date.now()<deadline){
   const [native,pet]=await Promise.all([client.request('activity.inspect',{cids},undefined,12000).catch(()=>null),inspectPet(data).catch(()=>null)]);
   if(!pet){samples.push({at:Date.now(),native:native?.value?.map(row=>({cid:row.cid,state:row.state,mode:row.mode})),observerUnavailable:true});await delay(650);continue;}
   const petStates=pet.live.states,rendered=pet.live.rendered;
   const sample={at:Date.now(),native:native?.value?.map(row=>({cid:row.cid,state:row.state,mode:row.mode})),
    connected:pet.connection?.ok===true,visible:pet.main?.visible===true,animation:pet.action,foregroundCid:pet.live.foregroundCid,
    active:rendered?.active,petStates,processes:pet.live.processes,counters:pet.live.counters,
    painted:rendered?.profile?.frames,callbackCount:rendered?.profile?.callbackMs?.length};
   samples.push(sample);
   const concurrent=sample.connected&&sample.visible&&sample.active===2&&sample.native?.length===2&&sample.native.every(row=>row.state==='working');
   if(concurrent&&!disconnectedAt){disconnectedAt=Date.now();inbox(data,{event:'test-disconnect-bridge'});}
   if(disconnectedAt&&!sample.connected&&!restoredAt)restoredAt=-1;
   if(restoredAt===-1&&concurrent)restoredAt=Date.now();
   const done=sample.connected&&petStates.length===2&&petStates.every(row=>row.state==='done')&&sample.native?.every(row=>row.state==='idle');
   doneSamples=done?doneSamples+1:0;
   if(doneSamples>=3||results.every(row=>row.status==='failed'))break;
   await delay(650);
  }
  const persisted=read(path.join(data,'state.json'));
  // Answers are never saved. The saved card text starts with the reply, which is only the marker.
  const captions=cid=>[persisted?.conversations?.[cid],...persisted?.notices?.filter(n=>n.cid===cid&&n.kind==='done')??[]].map(row=>row?.caption??'');
  const outcomes=runs.map(run=>({cid:run.cid,counts:markerCounts(run),finalMarker:captions(run.cid).some(text=>text.includes(run.end)),
   completed:events.some(e=>e.cid===run.cid&&e.event==='Stop'&&e.fullyIdle===true),toolCompleted:events.some(e=>e.cid===run.cid&&e.tool==='run_command'),
   progress:events.some(e=>e.cid===run.cid&&e.begin),completionNotices:persisted?.notices?.filter(n=>n.cid===run.cid&&n.kind==='done').length??0}));
  const ownDataOnly=Object.keys(persisted?.conversations??{}).length===2&&Object.keys(persisted.conversations).every(cid=>cids.includes(cid));
  const disconnectedWhileNativeWorking=samples.some(row=>row.connected===false&&row.native?.length===2&&row.native.every(x=>x.state==='working'));
  const realOverlap=samples.some(row=>row.connected&&row.visible&&row.active===2&&row.native?.length===2&&row.native.every(x=>x.state==='working'));
  report={at:new Date().toISOString(),scope:'Two new turns in existing synthetic CIDs; isolated real Windows pet. Only its subscription disconnects. Native App and bridge keep running.',
   started,results,events,samples,outcomes,ownDataOnly,realOverlap,disconnectedAt,restoredAt,disconnectedWhileNativeWorking,
   passed:results.every(row=>row.status==='confirmed')&&realOverlap&&disconnectedWhileNativeWorking&&restoredAt>0&&ownDataOnly&&outcomes.every(row=>row.finalMarker&&row.completed&&row.toolCompleted&&row.progress&&row.completionNotices===1&&row.counts.userInputs===1&&row.counts.publicReplies===1&&row.counts.systemMessages===0)};
 }finally{
  if(child.exitCode===null&&child.signalCode===null)inbox(data,{event:'quit'});
  const stop=setTimeout(()=>child.kill(),8000);const exit=await terminal;clearTimeout(stop);
  if(report){
   report.terminal=exit;report.passed&&=exit.code===0;
   const output=path.join(data,'concurrent-activity-report.json');
   fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
   console.log(JSON.stringify({output,passed:report.passed,outcomes:report.outcomes,realOverlap:report.realOverlap,
    disconnectedWhileNativeWorking:report.disconnectedWhileNativeWorking,restoredWhileBothWorking:report.restoredAt>0,terminal:exit}));
   if(!report.passed)process.exitCode=1;
  }
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{session.close();client.close();});

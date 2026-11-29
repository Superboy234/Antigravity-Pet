// Exactly one native question in the existing synthetic outside-project CID.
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
const cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a',guard=path.join(bridge,'native-wait-validation-attempt.json');
const client=new BridgeClient({timeout:20000}),session=new BridgeSession(client);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
function inbox(data,event){
 const dir=path.join(data,'inbox');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,randomUUID()+'.json');
 fs.writeFileSync(file+'.tmp',JSON.stringify(event));fs.renameSync(file+'.tmp',file);
}
async function observePet(data){
 const file=path.join(data,'ui-test-observation.json'),prior=read(file)?.at??0;
 inbox(data,{event:'test-inspect',inspectLive:true});
 const deadline=Date.now()+2800;
 while(Date.now()<deadline){const next=read(file);if(next?.at>prior&&next.live)return next;await delay(65);}
 return null;
}
async function native(){
 const response=await client.request('activity.inspect',{cids:[cid]},undefined,9000).catch(()=>null);
 return response?.value?.find(row=>row.cid===cid&&row.present);
}
function countFinal(marker){
 const file=path.join(os.homedir(),'.gemini','antigravity','brain',cid,'.system_generated','logs','transcript.jsonl');
 const inputs=new Set(),replies=new Set();
 if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','PLANNER_RESPONSE'].includes(row?.type)||typeof row.content!=='string'||!row.content.includes(marker))continue;
  const key=row.step_index??line.length;
  if(row.type==='USER_INPUT')inputs.add(key);else replies.add(key);
 }
 return {userInputs:inputs.size,publicReplies:replies.size};
}
async function main(){
 assert.ok(!fs.existsSync(guard),'This one-shot test was already attempted. Observe its existing state.');
 const exe=process.env.GEMINI_PET_ELECTRON;
 assert.ok(exe&&fs.existsSync(exe),'Existing Electron runtime required.');
 const cap=(await client.request('capabilities')).value;
 assert.equal(cap?.appVersion,'2.29.0');
 assert.equal(cap.capabilities['activity.read']?.code,'explicit-cid-summary-scalars-with-blocked');
 assert.equal(cap.capabilities['chat.send']?.state,'available');
 const metadata=(await client.request('chat.inspect',{cid})).value;
 assert.ok(metadata?.nativeSummaryPresent&&metadata.selectedModelConfigured&&metadata.projectKind==='outside');
 assert.equal((await native())?.state,'idle');
 const data=fs.mkdtempSync(path.join(work,'pet-v3-native-wait-')),state=initial(),floor=Date.now();
 state.settings.systemNotifications=false;state.settings.idleActions=false;state.settings.x=100;state.settings.y=100;
 fs.writeFileSync(path.join(data,'state.json'),JSON.stringify(state));
 const child=spawn(exe,[path.join(root,'dist/main.js'),'--observe-live-activity'],{cwd:root,windowsHide:false,stdio:'ignore',env:{...process.env,
  GEMINI_PET_TEST:'1',GEMINI_PET_TEST_CIDS:cid,GEMINI_PET_TEST_EVENT_FLOOR:String(floor),GEMINI_PET_DATA:data}});
 const terminal=new Promise(resolve=>{child.once('exit',(code,signal)=>resolve({code,signal}));child.once('error',()=>resolve({failedToStart:true}));});
 const id=randomUUID(),question=`PET_QA_CHOICE_${id.slice(0,8)}`,answer=`PET_QA_RESUMED_${id.slice(0,8)}`;
 const events=[],samples=[];let started=Infinity,report;
 session.on('event',event=>{const v=event.value;if(event.kind==='activity'&&v?.cid===cid&&v.at>=started)events.push({at:v.at,event:v.event,source:v.source,fullyIdle:v.fullyIdle,error:v.error,answer:typeof v.public==='string'&&v.public.includes(answer)});});
 session.start();
 try{
  const readyDeadline=Date.now()+15000;
  let ready;
  do{ready=await observePet(data);if(ready?.connection?.ok&&session.connected)break;await delay(250);}while(Date.now()<readyDeadline);
  assert.ok(ready?.connection?.ok&&ready.main?.visible&&!ready.live.foregroundCid,'Pet or foreground scope not ready.');
  assert.equal((await native())?.state,'idle');
  started=Date.now();
  const intent={id,cid,question,answer,started,retry:false};
  fs.writeFileSync(guard,JSON.stringify(intent,null,2),{flag:'wx'});
  const text=`這是桌寵等待狀態的合成測試。請一定使用原生 ask_question 工具顯示一題選擇題，題目文字為「${question}」，兩個選項為「Alpha」和「Beta」。這只是 QA 選項，與安全權限無關。不要只用聊天文字提問，不要使用其他工具或讀寫任何檔案，發出題目後等待原生回覆。收到選項後只回覆「${answer}」。如果沒有可用的提問工具，只回覆 UNAVAILABLE。`;
  const sent=await client.request('chat.send',{cid,text},id,45000).catch(()=>({status:'unknown',code:'request-unconfirmed'}));
  fs.writeFileSync(guard,JSON.stringify({...intent,send:{status:sent.status,code:sent.code}},null,2));
  let firstWait=0,waitingCount=0;
  while(Date.now()-started<(firstWait?215000:85000)&&sent.status!=='failed'){
   const [row,pet]=await Promise.all([native(),observePet(data)]);
   const view=pet?.live.states[0];
   const sample={at:Date.now(),nativeState:row?.state,nativeMode:row?.mode,petState:view?.state,waitingNotices:view?.waitingNotices,doneNotices:view?.notices,
    action:pet?.action,connected:pet?.connection?.ok===true,foreground:pet?.live.foregroundCid===cid};
   samples.push(sample);
   const waiting=sample.nativeState==='waiting'&&sample.nativeMode==='blocked'&&sample.petState==='waiting'&&sample.action==='waiting'&&sample.waitingNotices===1&&sample.doneNotices===0&&!sample.foreground;
   if(waiting){
    waitingCount++;
    if(waitingCount===2){
     firstWait=Date.now();
     const output=path.join(data,'waiting-ready.json');fs.writeFileSync(output,JSON.stringify({cid,question,at:firstWait,pending:true},null,2),{flag:'wx'});
     console.log(JSON.stringify({waitingReady:output,question}));
    }
   }
   if(sample.nativeState==='idle'&&sample.petState==='done'&&countFinal(answer).publicReplies===1)break;
   await delay(650);
  }
  const counts=countFinal(answer),persisted=read(path.join(data,'state.json'));
  const passedWaiting=waitingCount>=2&&sent.status==='confirmed';
  const resumed=passedWaiting&&counts.userInputs===1&&counts.publicReplies===1&&persisted?.conversations?.[cid]?.state==='done';
  const finalView=samples.at(-1);
  report={at:new Date().toISOString(),cid,id,scope:'Synthetic ordinary question in existing test CID. Public counts and waiting bit only.',
   send:{status:sent.status,code:sent.code},samples,events,counts,passedWaiting,resumed,
   foregroundCompletionSuppressed:resumed&&finalView?.foreground===true&&finalView?.doneNotices===0};
 }finally{
  if(child.exitCode===null&&child.signalCode===null)inbox(data,{event:'quit'});
  const stop=setTimeout(()=>child.kill(),8000);const exit=await terminal;clearTimeout(stop);
  if(report){report.terminal=exit;const output=path.join(data,'native-wait-report.json');
   fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
   console.log(JSON.stringify({output,passedWaiting:report.passedWaiting,resumed:report.resumed,foregroundCompletionSuppressed:report.foregroundCompletionSuppressed,terminal:exit}));
   if(!report.passedWaiting||!report.resumed||exit.code!==0)process.exitCode=1;
  }
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{session.close();client.close();});

// Real Electron card and Windows navigation on two known synthetic App chats.
// Hooks here are fixtures. This runner never sends a chat message.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {initial}=require('../dist/core');
const {BridgeClient}=require('../../antigravity-bridge/dist/client');
const {spool}=require('../../antigravity-bridge/dist/events');
const root=path.resolve(__dirname,'..'),work=path.resolve(root,'../../work');
const bridgeRoot=path.resolve(root,'../antigravity-bridge');
const allowed=['dbc92231-28f1-4c7c-b9bb-c854fc788d8a','90e7e9f7-2e37-450c-904b-843c60b21af2'];
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};

async function until(probe,message,timeout=18000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const result=await probe();
  if(result)return result;
  await delay(130);
 }
 throw Error(message);
}
function terminal(child){
 return new Promise(resolve=>{
  child.once('exit',(code,signal)=>resolve({code,signal}));
  child.once('error',()=>resolve({failedToStart:true}));
 });
}
function post(data,value){
 const dir=path.join(data,'inbox');
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,randomUUID()+'.json');
 fs.writeFileSync(file+'.tmp',JSON.stringify(value));
 fs.renameSync(file+'.tmp',file);
}

async function main(){
 const electron=process.env.GEMINI_PET_ELECTRON,python=process.env.AGY_BRIDGE_PYTHON;
 assert.ok(electron&&python&&fs.existsSync(electron)&&fs.existsSync(python),'Existing Electron and Python runtimes required.');
 const base=fs.mkdtempSync(path.join(work,'pet-v3-notice-navigation-'));
 const petData=path.join(base,'pet'),bridgeData=path.join(base,'bridge');
 const scope='notice-nav-'+randomUUID();
 process.env.AGY_BRIDGE_PIPE_SCOPE=scope;
 process.env.AGY_BRIDGE_DATA=bridgeData;
 const client=new BridgeClient({timeout:3000});
 const env={...process.env,AGY_BRIDGE_RPC_URL:'',ANTIGRAVITY_LS_ADDRESS:'',AGY_BRIDGE_VALIDATE:''};
 const bridge=spawn(process.execPath,[path.join(bridgeRoot,'dist/server.js')],{env,windowsHide:true,stdio:'ignore'});
 const bridgeTerminal=terminal(bridge);
 let pet,petTerminal;
 try{
  async function view(){
   const reply=await client.request('events.snapshot',{after:0}).catch(()=>null);
   return reply?.value?.events?.findLast(e=>e.kind==='foreground')?.value;
  }
  const start=await until(async()=>{
   const observation=await view();
   if(observation?.ok&&allowed.includes(observation.cid)&&Date.now()-observation.observedAt<3000)return observation;
  },'native test conversation not currently selected');
  const target=allowed.find(cid=>cid!==start.cid),unrelated=randomUUID();
  const startAt=Date.now();
  const state=initial();
  Object.assign(state.settings,{systemNotifications:false,idleActions:false,x:160,y:100});
  fs.mkdirSync(petData);
  const stateFile=path.join(petData,'state.json');
  fs.writeFileSync(stateFile,JSON.stringify(state));
  pet=spawn(electron,[path.join(root,'dist/main.js'),'--observe-live-activity'],{cwd:root,stdio:'ignore',windowsHide:false,env:{
   ...env,GEMINI_PET_TEST:'1',GEMINI_PET_TEST_CIDS:target+','+unrelated,GEMINI_PET_TEST_EVENT_FLOOR:String(startAt),GEMINI_PET_DATA:petData,
  }});
  petTerminal=terminal(pet);
  await until(()=>read(path.join(petData,'runtime.json'))?.pid,'pet not started');
  const otherId=randomUUID(),targetId=randomUUID();
  const emit=(cid,id,event,extra={})=>spool(bridgeData,{version:1,id,cid,at:Date.now(),source:'hook',event,...extra});
  emit(unrelated,otherId,'Stop',{fullyIdle:true,title:'QA · 保留通知',public:'與導航目標不同的合成通知'});
  emit(target,targetId,'Stop',{fullyIdle:true,title:'QA · 開啟測試對話',public:'合成通知，點擊核對指定的原生對話'});
  await until(()=>read(stateFile)?.notices?.length===2,'two fixture cards not ready');
  console.log(JSON.stringify({ready:true,base,petPid:pet.pid,card:'QA · 開啟測試對話',target}));
  const verified=await until(async()=>{
   const current=await view(),snapshot=read(stateFile);
   if(current?.cid===target&&current.foreground===true&&current.observedAt>=startAt&&
     snapshot?.notices?.length===1&&snapshot.notices[0].id===otherId&&!snapshot.conversations[target]?.unread)return current;
  },'card click did not confirm exact foreground and acknowledge only the target',90000);
  fs.writeFileSync(path.join(base,'notice-navigation-checkpoint.json'),JSON.stringify({
   at:new Date().toISOString(),from:start.cid,target,confirmedForeground:true,
   targetNoticeAcknowledged:true,otherNoticePreserved:true,observedAt:verified.observedAt,messagesSent:0,
  },null,2));
  let inspectAt=0;
  const petView=await until(()=>{
   if(Date.now()-inspectAt>=750){inspectAt=Date.now();post(petData,{event:'test-inspect',inspectLive:true});}
   const sample=read(path.join(petData,'ui-test-observation.json'));
   if(sample?.live?.foregroundCid===target&&sample?.at>=verified.observedAt)return sample;
  },'Pet did not observe the foreground destination');
  emit(target,randomUUID(),'PreInvocation');
  await until(()=>read(stateFile)?.conversations?.[target]?.state==='thinking','new foreground turn not applied');
  const lastDone=randomUUID();
  emit(target,lastDone,'Stop',{fullyIdle:true,public:'前景完成合成事件'});
  const finalState=await until(()=>{
   const sample=read(stateFile);
   if(sample?.seen?.includes(lastDone)&&sample?.conversations[target]?.state==='done')return sample;
  },'foreground completion did not update activity');
  const finalView=await view();
  assert.equal(finalView?.cid,target);
  assert.equal(finalView?.foreground,true);
  assert.deepEqual(finalState.notices.map(n=>n.id),[otherId]);
  post(petData,{event:'quit'});
  const exit=await Promise.race([petTerminal,delay(8000).then(()=>null)]);
  assert.equal(exit?.code,0);
  const result={at:new Date().toISOString(),scope:'Actual Windows Electron card, native App UI and named pipe. Synthetic Hook events. No new chat.',
   from:start.cid,target,confirmedForeground:true,targetNoticeAcknowledged:true,otherNoticePreserved:true,foregroundCompletionUpdated:true,foregroundCompletionSuppressed:true,
   observedPetForegroundAt:petView.at,petTerminal:exit,messagesSent:0};
  fs.writeFileSync(path.join(base,'notice-navigation-report.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify({base,...result}));
 }finally{
  client.close();
  if(pet&&pet.exitCode===null&&pet.signalCode===null){
   post(petData,{event:'quit'});await Promise.race([petTerminal,delay(5000)]);
   if(pet.exitCode===null&&pet.signalCode===null){pet.kill();await petTerminal;}
  }
  if(bridge.exitCode===null&&bridge.signalCode===null){bridge.kill();await bridgeTerminal;}
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

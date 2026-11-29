// Real, isolated bridge process + real Electron pet; synthetic hooks only.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),bridgeRoot=path.resolve(root,'../antigravity-bridge');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
async function until(check,timeout=12000){const end=Date.now()+timeout;while(true){const value=check();if(value)return value;if(Date.now()>end)throw Error('condition-timeout');await delay(40);}}

async function worker(){
 const {BridgeService}=require(path.join(bridgeRoot,'dist/service.js')),{BridgeServer}=require(path.join(bridgeRoot,'dist/server.js')),{bridgeData,pipeAddress}=require(path.join(bridgeRoot,'dist/address.js')),{spool}=require(path.join(bridgeRoot,'dist/events.js'));
 const native=process.env.PET_RECOVERY_NATIVE==='1',summaries=JSON.parse(process.env.PET_RECOVERY_SUMMARIES||'{}'),rpc={configured:native,call:async()=>({projectIds:[]}),...(native?{activitySnapshot:async cids=>require(path.join(bridgeRoot,'dist/activity.js')).publicActivity({updates:summaries},cids)}:{})};
 const data=bridgeData(),token=randomUUID(),service=new BridgeService(data,rpc,undefined,false,async()=>native?require(path.join(bridgeRoot,'dist/version.js')).DESKTOP_229_HASH:undefined),server=new BridgeServer(service,{data,address:pipeAddress(),token});
 fs.mkdirSync(data,{recursive:true});await server.listen();fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));await service.initialize();
 process.on('message',async m=>{if(m.op==='emit')spool(data,m.event);if(m.op==='stop'){await server.close();process.exit(0);}});
 process.send({ready:true,instanceId:service.events.instanceId});
}

async function main(){
 const exe=process.env.GEMINI_PET_ELECTRON;if(!exe||!fs.existsSync(exe))throw Error('GEMINI_PET_ELECTRON required');
 const scratch=path.resolve(root,'../../.work/qa/gemini-desktop-pet'); fs.mkdirSync(scratch,{recursive:true});
 const base=fs.mkdtempSync(path.join(scratch,'recovery-')),petData=path.join(base,'pet'),data=path.join(base,'bridge'),scope='recovery-'+randomUUID();
 const native=process.argv.includes('--native'),env={...process.env,GEMINI_PET_TEST:'1',GEMINI_PET_DATA:petData,AGY_BRIDGE_DATA:data,AGY_BRIDGE_PIPE_SCOPE:scope,PET_RECOVERY_NATIVE:native?'1':'0'};
 const {initial,preferred}=require('../dist/core.js'),state=initial();state.settings.systemNotifications=false;state.settings.idleActions=false;state.settings.x=100;state.settings.y=100;fs.mkdirSync(petData,{recursive:true});fs.writeFileSync(path.join(petData,'state.json'),JSON.stringify(state));
 let workerProcess,pet,petExit,workerExit;const lifecycle=[];
 function terminal(child){return new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));}
 async function startWorker(summaries={}){workerProcess=spawn(process.execPath,[__filename,'--bridge-worker'],{cwd:root,env:{...env,PET_RECOVERY_SUMMARIES:JSON.stringify(summaries)},windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});workerExit=terminal(workerProcess);let ready;workerProcess.on('message',m=>{if(m.ready)ready=m;});await until(()=>ready);return ready;}
 const inbox=event=>{const dir=path.join(petData,'inbox');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,randomUUID()+'.json'),JSON.stringify({event}));};
 const load=()=>read(path.join(petData,'state.json'));
 async function connected(){for(let n=0;n<10;n++){const at=Date.now();inbox('test-inspect');const observation=await until(()=>{const v=read(path.join(petData,'ui-test-observation.json'));return v?.at>=at&&v;});if(observation.connection?.ok)return observation;await delay(500);}throw Error('pet-not-connected');}
 const cids=[randomUUID(),randomUUID(),randomUUID()],t=Date.now();
 const emit=(cid,id,at,event,extra={})=>workerProcess.send({op:'emit',event:{version:1,cid,id,at,event,source:'hook',...extra}});
 try{
  const first=await startWorker();pet=spawn(exe,[path.join(root,'dist/main.js')],{cwd:root,env,windowsHide:false,stdio:['ignore','pipe','pipe']});petExit=terminal(pet);
  await until(()=>read(path.join(petData,'runtime.json'))?.pid);await connected();
  emit(cids[0],'task-a',t,'PreInvocation');await until(()=>load()?.conversations[cids[0]]?.state==='thinking');emit(cids[1],'task-b',t+1,'PreToolUse',{tool:'request_user_input'});emit(cids[2],'task-c',t+2,'Stop',{fullyIdle:false});
  let s=await until(()=>{const v=load();return v&&cids.every((cid,i)=>v.conversations[cid]?.state===['thinking','waiting','working'][i])&&v;});
  const history=cids.map(cid=>s.conversations[cid].history.length),notices=s.notices.length;const initialPrimary=preferred(s)?.cid;lifecycle.push({phase:'initial',states:cids.map(cid=>s.conversations[cid].state),notices,waitingPreempts:initialPrimary===cids[1]});
  inbox('test-disconnect-bridge');await until(()=>{const v=load();return cids.every(cid=>v?.conversations[cid]?.state==='unknown');});
  await connected();s=await until(()=>{const v=load();return v&&cids.every((cid,i)=>v.conversations[cid]?.state===['thinking','waiting','working'][i])&&v;});
  if(s.notices.length!==notices||history.some((n,i)=>s.conversations[cids[i]].history.length!==n))throw Error('duplicate-notification-or-history');
  lifecycle.push({phase:'same-server-reconnect',restored:true,noDuplicateNotices:true,noDuplicateHistory:true,trackedTargetUnchanged:s.trackedCid===cids[0]});
  workerProcess.kill();const crash=await workerExit;await until(()=>{const v=load();return cids.every(cid=>v?.conversations[cid]?.state==='unknown');});
  const next=await startWorker(native?{[cids[0]]:{status:1,notFullyIdle:true,backgroundTaskCount:2},[cids[1]]:{status:1,killed:true},[cids[2]]:{status:1}}:{});await connected();
  if(native){s=await until(()=>{const v=load();return v&&cids.every((cid,i)=>v.conversations[cid]?.state===['working','unknown','idle'][i])&&v;});if(s.notices.length!==notices)throw Error('native-snapshot-created-notice');lifecycle.push({phase:'new-server-native-snapshot',workerTerminal:crash,epochChanged:first.instanceId!==next.instanceId,states:cids.map(cid=>s.conversations[cid].state),noSyntheticCompletion:true,noNewNotice:true});}
  else{s=load();if(cids.some(cid=>s.conversations[cid].state!=='unknown'))throw Error('new-server-inferred-state');lifecycle.push({phase:'new-server-after-crash',workerTerminal:crash,epochChanged:first.instanceId!==next.instanceId,unknownPreserved:true});}
  emit(cids[0],'task-a-done',t+10000,'Stop',{fullyIdle:true});emit(cids[2],'task-c-error',t+10001,'Stop',{error:true});
  s=await until(()=>{const v=load();return v?.conversations[cids[0]]?.state==='done'&&v?.conversations[cids[2]]?.state==='error'&&v;});
  lifecycle.push({phase:'fresh-official-events',states:cids.map(cid=>s.conversations[cid].state),errorPreemptsUnknown:preferred(s)?.cid===cids[2],onlyOneNewCompletion:s.notices.filter(n=>n.id==='task-a-done').length===1});
  inbox('quit');const terminalPet=await Promise.race([petExit,delay(8000).then(()=>{throw Error('pet-exit-timeout');})]);if(terminalPet.code!==0)throw Error('pet-exit-failed');
  workerProcess.send({op:'stop'});const terminalBridge=await workerExit;
  const report={scope:'Real own Electron/bridge processes and named pipe, synthetic hooks only. No real App messages or live activity proof.',at:new Date().toISOString(),lifecycle,petTerminal:terminalPet,bridgeTerminal:terminalBridge,passed:lifecycle.every(p=>!Object.values(p).includes(false))};
  fs.writeFileSync(path.join(base,'recovery-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({base,...report}));if(!report.passed)process.exitCode=1;
 }finally{
  if(pet&&pet.exitCode===null&&pet.signalCode===null){inbox('quit');await Promise.race([petExit,delay(5000)]);if(pet.exitCode===null&&pet.signalCode===null)pet.kill();}
  if(workerProcess&&workerProcess.exitCode===null&&workerProcess.signalCode===null){workerProcess.kill();await workerExit;}
 }
}
if(process.argv.includes('--bridge-worker'))worker().catch(()=>process.exit(2));else main().catch(error=>{console.error(error.message);process.exitCode=1;});

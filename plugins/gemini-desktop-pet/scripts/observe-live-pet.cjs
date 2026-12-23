// Read-only end-to-end observation: existing managed bridge -> real pet.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),work=path.resolve(root,'../../work'),cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a';
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check){const deadline=Date.now()+20000;while(true){const value=check();if(value)return value;if(Date.now()>deadline)throw Error('observation-timeout');await wait(100);}}
async function main(){
 const exe=process.env.GEMINI_PET_ELECTRON;if(!exe||!fs.existsSync(exe))throw Error('GEMINI_PET_ELECTRON required');
 const attempt=read(path.join(work,'bridge-live-data/activity-validation-attempt.json')),activity=read(path.join(work,'bridge-real-activity-observation.json'));if(!attempt||activity?.passed!==true)throw Error('completed-live-test-required');
 const data=fs.mkdtempSync(path.join(work,'pet-v3-real-observer-')),{initial}=require('../dist/core.js'),s=initial();s.settings.systemNotifications=false;s.settings.idleActions=false;s.settings.x=100;s.settings.y=100;
 s.conversations[cid]={cid,state:'unknown',at:0,lifecycleAt:0,source:'restored',title:'背景活動驗證',answer:'',caption:'狀態待確認',draft:'',unread:false,dismissedAt:0,history:[]};s.trackedCid=cid;fs.writeFileSync(path.join(data,'state.json'),JSON.stringify(s));
 const child=spawn(exe,[path.join(root,'dist/main.js')],{cwd:root,windowsHide:false,stdio:'ignore',env:{...process.env,GEMINI_PET_TEST:'1',GEMINI_PET_TEST_CID:cid,GEMINI_PET_DATA:data,AGY_BRIDGE_DATA:path.join(work,'bridge-live-data'),AGY_BRIDGE_PIPE_SCOPE:'gemini-v3-live'}}),terminal=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 function inbox(event){const dir=path.join(data,'inbox');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,randomUUID()+'.json'),JSON.stringify({event}));}
 try{
  // Answers are never saved. The saved card text starts with the reply, which is only the marker.
  const state=await until(()=>{const v=read(path.join(data,'state.json'));return v?.conversations[cid]?.state==='done'&&v.conversations[cid].caption.includes(attempt.end)&&v;});
  const at=Date.now();inbox('test-inspect');const ui=await until(()=>{const v=read(path.join(data,'ui-test-observation.json'));return v?.at>=at&&v;});
  const report={at:new Date().toISOString(),scope:'Real App event buffer through managed bridge and real isolated Electron pet; read-only replay, no new message/navigation',cid,state:state.conversations[cid].state,finalMarkerPresent:true,targetOnly:Object.keys(state.conversations).every(id=>id===cid),completionNotices:state.notices.filter(n=>n.cid===cid&&n.kind==='done').length,bridgeConnected:ui.connection?.ok===true,animationAction:ui.action,mainVisible:ui.main?.visible===true};
  inbox('quit');const timer=setTimeout(()=>child.kill(),8000);report.terminal=await terminal;clearTimeout(timer);report.passed=report.targetOnly&&report.bridgeConnected&&report.animationAction==='done'&&report.completionNotices<=1&&report.terminal.code===0;
  fs.writeFileSync(path.join(data,'live-pet-observation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({data,...report}));if(!report.passed)process.exitCode=1;
 }finally{if(child.exitCode===null&&child.signalCode===null){inbox('quit');const timer=setTimeout(()=>child.kill(),5000);await terminal;clearTimeout(timer);}}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

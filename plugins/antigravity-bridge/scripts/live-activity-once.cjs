// Exactly one harmless follow-up to the already authorized test conversation.
// Durable intent precedes send. Never rerun or automatically resend.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const work=path.resolve(__dirname,'../../../work'),data=path.join(work,'bridge-live-data');process.env.AGY_BRIDGE_DATA=data;process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient,BridgeSession}=require('../dist/client'),{publicAnswer}=require('../dist/events');
const client=new BridgeClient({timeout:15000}),session=new BridgeSession(client),cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a',attemptFile=path.join(data,'activity-validation-attempt.json');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 if(fs.existsSync(attemptFile))throw Error('activity-attempt-already-exists-no-resend');
 const cap=await client.request('capabilities');if(cap.value?.capabilities?.['chat.send']?.state!=='available'||cap.value?.capabilities?.['activity.read']?.state!=='available')throw Error('required-capabilities-unavailable');
 const started=Date.now(),id=randomUUID(),suffix=id.slice(0,8),begin='PETV3_ACTIVITY_BEGIN_'+suffix,end='PETV3_ACTIVITY_END_'+suffix,previous=publicAnswer(cid);
 const events=[],native=[];let stopAt=0,stalePreviousReplySeen=false;
 session.on('event',e=>{const v=e.value;if(e.kind!=='activity'||v?.cid!==cid||v.at<started)return;if(v.public&&previous&&v.public===previous)stalePreviousReplySeen=true;events.push({event:v.event,source:v.source,tool:v.tool,fullyIdle:v.fullyIdle,error:v.error,publicReset:v.publicReset,begin:typeof v.public==='string'&&v.public.includes(begin),end:typeof v.public==='string'&&v.public.includes(end)});if(v.event==='Stop'&&v.fullyIdle===true)stopAt=Date.now();});session.start();
 fs.writeFileSync(attemptFile,JSON.stringify({cid,id,started,begin,end,status:'intent-recorded',warning:'Do not resend; observe existing request only.'},null,2),{flag:'wx'});
 const text='這是一次桌寵背景活動同步驗證。請先公開簡短說明「'+begin+'」，接著僅執行一次 powershell.exe -NoProfile -Command "Start-Sleep -Seconds 15"，不讀寫檔案、不使用網路；完成後只回覆「'+end+'」。沿用目前工具權限；若需要核准，保留核准提示，不要繞過。';
 const sent=await client.request('chat.send',{cid,text},id);fs.writeFileSync(attemptFile,JSON.stringify({cid,id,started,begin,end,status:sent.status,code:sent.code,warning:'Do not resend; observe existing request only.'},null,2));
 if(sent.status==='confirmed')while(Date.now()-started<120000){const snapshot=await client.request('activity.inspect',{cids:[cid]});const v=snapshot.value?.[0];native.push({at:Date.now(),status:snapshot.status,state:v?.state,mode:v?.mode,runStatus:v?.status,present:v?.present});if(stopAt&&Date.now()-stopAt>=10000)break;await delay(1000);}
 const file=path.join(require('node:os').homedir(),'.gemini/antigravity/brain',cid,'.system_generated/logs/transcript.jsonl'),inputs=new Set(),replies=new Set(),systems=new Set();
 if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split('\n'))try{const row=JSON.parse(line);if(typeof row.content!=='string'||!row.content.includes(end))continue;const key=row.step_index??line.length;if(row.type==='USER_INPUT')inputs.add(key);if(row.type==='PLANNER_RESPONSE')replies.add(key);if(row.type==='SYSTEM_MESSAGE')systems.add(key);}catch{}
 const toolCompletionSeen=events.some(x=>x.event==='PostToolUse'),publicProgressDuringWork=events.some((x,i)=>x.event==='PublicProgress'&&events.slice(i+1).some(y=>y.event==='Stop'));
 const report={durationMs:Date.now()-started,toolCompletionSeen,at:new Date().toISOString(),scope:'One real follow-up in existing authorized CID; no new conversation or navigation',cid,id,send:{status:sent.status,code:sent.code},events,native,stalePreviousReplySeen,markerCounts:{userInputs:inputs.size,publicReplies:replies.size,systemMessages:systems.size},fullyIdleStop:!!stopAt,activeSnapshotSeen:native.some(x=>x.state==='working'),publicProgressDuringWork,passed:toolCompletionSeen&&publicProgressDuringWork&&Date.now()-started>=15000&&sent.status==='confirmed'&&!!stopAt&&native.some(x=>x.state==='working')&&!stalePreviousReplySeen&&inputs.size===1&&replies.size===1&&systems.size===0};
 const target=path.join(work,'bridge-real-activity-observation.json');fs.writeFileSync(target,JSON.stringify(report,null,2));console.log(JSON.stringify({file:target,...report}));if(!report.passed)process.exitCode=1;
}
main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{session.close();client.close();});

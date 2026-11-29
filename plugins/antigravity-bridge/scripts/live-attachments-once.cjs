// Run each mode once in the existing test CID. Use only synthetic local files.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const work=path.resolve(__dirname,'../../../work');
const data=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_DATA=data;
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient,BridgeSession}=require('../dist/client');
const cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a';
const mode=process.argv[2];
const client=new BridgeClient({timeout:45000});
const session=new BridgeSession(client);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function observeTranscript(turn,markers){
 const file=path.join(os.homedir(),'.gemini','antigravity','brain',cid,'.system_generated','logs','transcript.jsonl');
 const user=new Set(),planner=new Set(),system=new Set(),verified=new Set();
 if(!fs.existsSync(file))return {userInputs:0,systemMessages:0,publicReplies:0,matchedReplies:0};
 for(const line of fs.readFileSync(file,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','SYSTEM_MESSAGE','PLANNER_RESPONSE'].includes(row?.type))continue;
  if(typeof row?.content!=='string'||!row.content.includes(turn))continue;
  const step=row.step_index??line.length;
  if(row.type==='USER_INPUT')user.add(step);
  if(row.type==='SYSTEM_MESSAGE')system.add(step);
  if(row.type==='PLANNER_RESPONSE'){
   planner.add(step);
   if(markers.every(marker=>row.content.includes(marker)))verified.add(step);
  }
 }
 return {userInputs:user.size,systemMessages:system.size,publicReplies:planner.size,matchedReplies:verified.size};
}

async function run(){
 assert.ok(mode==='file'||mode==='folder','Specify file or folder.');
 const attempt=path.join(data,`attachment-${mode}-validation-attempt.json`);
 assert.ok(!fs.existsSync(attempt),'Attachment already attempted. Observe the existing result.');
 const cap=(await client.request('capabilities')).value;
 assert.equal(cap?.appVersion,'2.29.0');
 assert.equal(cap.capabilities['chat.send']?.state,'available');
 assert.equal(cap.capabilities['activity.read']?.state,'available');
 const chat=(await client.request('chat.inspect',{cid})).value;
 assert.ok(chat?.nativeSummaryPresent&&chat.selectedModelConfigured&&chat.projectKind==='outside'&&chat.workspaceCount===0);
 assert.equal((await client.request('activity.inspect',{cids:[cid]})).value?.[0]?.state,'idle');

 const id=randomUUID(),turn=`PETV3_${mode.toUpperCase()}_${id.slice(0,8)}`;
 const fixture=fs.mkdtempSync(path.join(work,`pet-v3-attachment-${mode}-`));
 const names=mode==='file'?['validation.txt']:['first.txt','second.txt'];
 const markers=names.map(name=>{
  const token=`PET_TEST_${randomUUID().replaceAll('-','')}`;
  fs.writeFileSync(path.join(fixture,name),token+'\n',{flag:'wx'});
  return token;
 });
 const attached=await client.request('context.attach',{kind:mode,path:mode==='file'?path.join(fixture,names[0]):fixture});
 assert.ok(attached.status==='confirmed'&&attached.value?.id,`Attachment unavailable (${attached.code}).`);
 const instruction=mode==='file'
  ?'Read the contents of the attached text media directly. Do not use tools, open local paths, or guess.'
  :'Read only first.txt and second.txt inside the attached folder. You may use the existing permitted read-only file tools only within that folder. Never change files, search elsewhere, or use the network. Keep any native permission prompt pending.';
 const prompt=`${instruction} Reply with ${turn} followed by the exact token${mode==='folder'?'s from first.txt and second.txt, in that order':' from the attachment'}. If unavailable, reply with ${turn} followed by UNAVAILABLE.`;
 const started=Date.now(),events=[];
 let fullyIdle=false;
 session.on('event',event=>{
  const v=event.value;
  if(event.kind!=='activity'||v?.cid!==cid||v.at<started)return;
  events.push({event:v.event,source:v.source,fullyIdle:v.fullyIdle,error:v.error});
  if(v.event==='Stop'&&v.fullyIdle===true)fullyIdle=true;
 });
 session.start();
 const intent={id,cid,mode,turn,started,fixture,status:'intent-recorded',retry:false};
 fs.writeFileSync(attempt,JSON.stringify(intent,null,2),{flag:'wx'});
 const send=await client.request('chat.send',{cid,text:prompt,contextIds:[attached.value.id]},id);
 fs.writeFileSync(attempt,JSON.stringify({...intent,status:send.status,code:send.code},null,2));
 const deadline=started+95000;
 let matches=observeTranscript(turn,markers);
 while(send.status!=='failed'&&!fullyIdle&&Date.now()<deadline){
  await delay(1000);
  matches=observeTranscript(turn,markers);
 }
 // The hook and the append-only public log may become visible separately.
 if(fullyIdle&&!matches.matchedReplies){await delay(2500);matches=observeTranscript(turn,markers);}
 const native=await client.request('activity.inspect',{cids:[cid]}).catch(()=>null);
 const report={at:new Date().toISOString(),id,cid,mode,turn,send:{status:send.status,code:send.code},
  durationMs:Date.now()-started,fixtures:markers.length,fullyIdle,nativeState:native?.value?.[0]?.state,
  matches,events,passed:send.status==='confirmed'&&matches.userInputs===1&&matches.systemMessages===0&&matches.matchedReplies===1};
 const output=path.join(work,`bridge-live-attachment-${mode}.json`);
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
 console.log(JSON.stringify({output,...report}));
 if(!report.passed)process.exitCode=1;
}
run().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>{session.close();client.close();});

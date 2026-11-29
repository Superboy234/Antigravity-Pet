// Reference an earlier synthetic test conversation in the existing validation CID.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const work=path.resolve(__dirname,'../../../work'),data=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_DATA=data;
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');
const client=new BridgeClient({timeout:45000});
const cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a';
const sourceCid='81d3bdd1-e3e2-4439-ad6e-e5b5cf14bd6b';
const expected='PETV3_SIDEBAR_FIRST_MESSAGE_20261107';
const attempt=path.join(data,'conversation-mention-validation-attempt.json');
const checkOnly=process.argv.includes('--check');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function matchingSteps(turn){
 const log=path.join(os.homedir(),'.gemini','antigravity','brain',cid,'.system_generated','logs','transcript.jsonl');
 const inputs=new Set(),replies=new Set(),matches=new Set();
 if(fs.existsSync(log))for(const line of fs.readFileSync(log,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','PLANNER_RESPONSE'].includes(row?.type)||typeof row.content!=='string'||!row.content.includes(turn))continue;
  const step=row.step_index??line.length;
  if(row.type==='USER_INPUT')inputs.add(step);
  else{replies.add(step);if(row.content.includes(expected))matches.add(step);}
 }
 return {inputs:inputs.size,replies:replies.size,matchedReplies:matches.size};
}

async function run(){
 if(!checkOnly)assert.ok(!fs.existsSync(attempt),'Mention test already attempted. Observe its outcome.');
 const caps=(await client.request('capabilities')).value;
 assert.equal(caps?.appVersion,'2.29.0');
 assert.equal(caps.capabilities['chat.send']?.state,'available');
 const selection=await client.request('context.candidates',{kind:'mention',query:`conversation:${expected}`,cid});
 const negative=await client.request('context.candidates',{kind:'mention',query:`conversation:PET_NO_MATCH_${randomUUID()}`,cid});
 const rows=Array.isArray(selection.value)?selection.value:[];
 const candidates=rows.filter(row=>!row.disabled&&!row.category&&row.kind==='mention');
 const noFalseMatch=negative.status==='confirmed'&&Array.isArray(negative.value)&&negative.value.length===0;
 if(checkOnly){console.log(JSON.stringify({status:selection.status,code:selection.code,candidateCount:rows.length,selectable:candidates.length,noFalseMatch}));return;}
 assert.equal(selection.status,'confirmed');
 assert.ok(noFalseMatch,'Native search matched the negative control.');
 assert.equal(candidates.length,1,'Synthetic source could not be identified uniquely.');
 const [target,source]=await Promise.all([client.request('chat.inspect',{cid}),client.request('chat.inspect',{cid:sourceCid})]);
 assert.ok(target.value?.nativeSummaryPresent&&target.value.selectedModelConfigured&&target.value.projectKind==='outside');
 assert.ok(source.value?.nativeSummaryPresent&&source.value.projectKind==='outside'&&source.value.numSteps>=2);
 assert.equal((await client.request('activity.inspect',{cids:[cid]})).value?.[0]?.state,'idle');
 const id=randomUUID(),turn=`PETV3_MENTION_${id.slice(0,8)}`,started=Date.now();
 const intent={id,cid,sourceCid,turn,started,status:'intent-recorded',retry:false};
 fs.writeFileSync(attempt,JSON.stringify(intent,null,2),{flag:'wx'});
 const text=`Read the final public reply of the attached synthetic test conversation. Use only its native reference, with a read-only conversation tool scoped to that reference if needed. Do not inspect unrelated chats or files, change anything, or use the network. Reply with ${turn} followed by the exact test token in that final reply. If the reference is unavailable, reply with ${turn} followed by UNAVAILABLE.`;
 const send=await client.request('chat.send',{cid,text,contextIds:[candidates[0].id]},id);
 fs.writeFileSync(attempt,JSON.stringify({...intent,status:send.status,code:send.code},null,2));
 let counts=matchingSteps(turn),nativeState;
 while(send.status!=='failed'&&Date.now()-started<90000){
  const snapshot=await client.request('activity.inspect',{cids:[cid]});
  nativeState=snapshot.value?.[0]?.state;
  if(counts.replies&&nativeState==='idle')break;
  await delay(1250);
  counts=matchingSteps(turn);
 }
 const report={at:new Date().toISOString(),id,cid,sourceCid,turn,send:{status:send.status,code:send.code},counts,nativeState,
  passed:send.status==='confirmed'&&counts.inputs===1&&counts.replies===1&&counts.matchedReplies===1};
 const output=path.join(work,'bridge-live-conversation-mention.json');
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
 console.log(JSON.stringify({output,...report}));
 if(!report.passed)process.exitCode=1;
}
run().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>client.close());

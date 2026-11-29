// One new conversation in the explicitly selected synthetic local project.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {fileURLToPath}=require('node:url');
const {randomUUID}=require('node:crypto');
const work=path.resolve(__dirname,'../../../work'),data=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_DATA=data;
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');
const client=new BridgeClient({timeout:45000});
const fixtureName='pet-v3-native-project-fixture';
const fixture=path.join(work,fixtureName);
const intentFile=path.join(data,'project-route-validation-attempt.json');
const checkOnly=process.argv.includes('--check');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function waitReady(){
 const deadline=Date.now()+110000;
 while(Date.now()<deadline){
  const ready=await client.request('capabilities').catch(()=>null);
  if(ready?.value?.appVersion==='2.29.0'&&ready.value.capabilities['chat.createOutside']?.state==='available')return;
  await delay(3000);
 }
 throw Error('managed-test-bridge-not-ready');
}

function publicMatches(cid,turn,expected){
 const log=path.join(os.homedir(),'.gemini','antigravity','brain',cid,'.system_generated','logs','transcript.jsonl');
 const inputs=new Set(),replies=new Set();
 if(fs.existsSync(log))for(const line of fs.readFileSync(log,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','PLANNER_RESPONSE'].includes(row?.type)||typeof row.content!=='string'||!row.content.includes(turn))continue;
  const step=row.step_index??line.length;
  if(row.type==='USER_INPUT')inputs.add(step);
  if(row.type==='PLANNER_RESPONSE'&&row.content.includes(expected))replies.add(step);
 }
 return {userInputs:inputs.size,matchedPublicReplies:replies.size};
}

async function run(){
 if(!checkOnly)assert.ok(!fs.existsSync(intentFile),'Project test already attempted. Observe its existing CID.');
 await waitReady();
 const listed=await client.request('projects.list');
 assert.equal(listed.status,'confirmed');
 const projects=listed.value.filter(row=>row.name===fixtureName);
 assert.equal(projects.length,1,'Synthetic project name was not unique.');
 const project=projects[0];
 const isFixture=uri=>{
  try{return path.resolve(fileURLToPath(uri)).toLowerCase()===path.resolve(fixture).toLowerCase();}catch{return false;}
 };
 const expectedWorkspace=project.workspaceUris.length===1&&isFixture(project.workspaceUris[0]);
 const selection=await client.request('projects.apply',{projectId:project.id});
 const selectionMatched=selection.value?.project?.id===project.id&&selection.value.project.workspaceUris.length===1&&isFixture(selection.value.project.workspaceUris[0]);
 const files=await client.request('context.candidates',{kind:'mention',query:'fixture.txt',projectId:project.id});
 const scopedFileFound=Array.isArray(files.value)&&files.value.some(row=>!row.disabled&&row.label==='fixture.txt');
 const preflight={canApply:project.canApply===true,expectedWorkspace,selection:selection.status,selectionCode:selection.code,selectionMatched,scopedFileFound};
 if(checkOnly){console.log(JSON.stringify(preflight));return;}
 assert.ok(preflight.canApply&&expectedWorkspace&&selection.status==='confirmed'&&selectionMatched,'Synthetic local project preflight failed.');
 const marker=fs.readFileSync(path.join(fixture,'fixture.txt'),'utf8').trim();
 assert.match(marker,/^PET_WORKSPACE_[0-9a-f]{32}$/i);
 const id=randomUUID(),turn=`PETV3_PROJECT_${id.slice(0,8)}`,started=Date.now();
 const intent={id,projectId:project.id,turn,started,status:'intent-recorded',retry:false};
 fs.writeFileSync(intentFile,JSON.stringify(intent,null,2),{flag:'wx'});
 const text=`Read only fixture.txt from the current project's working directory, using a read-only file tool if needed. Do not use network, other paths, or write any file. Preserve any native permission prompt. Reply with ${turn} and the exact token in fixture.txt. If unavailable, reply with ${turn} and UNAVAILABLE.`;
 const created=await client.request('chat.create',{projectId:project.id,text},id);
 const cid=created.value?.cid;
 fs.writeFileSync(intentFile,JSON.stringify({...intent,cid,status:created.status,code:created.code},null,2));
 let metadata=null,nativeState,counts={userInputs:0,matchedPublicReplies:0};
 if(/^[0-9a-f-]{36}$/i.test(cid??''))while(Date.now()-started<95000){
  metadata=(await client.request('chat.inspect',{cid})).value??null;
  nativeState=(await client.request('activity.inspect',{cids:[cid]})).value?.[0]?.state;
  counts=publicMatches(cid,turn,marker);
  if(created.status==='failed'||nativeState==='idle'&&counts.matchedPublicReplies)break;
  if(created.status==='unknown'&&metadata?.nativeSummaryPresent===false)break;
  await delay(1500);
 }
 const report={at:new Date().toISOString(),id,cid,projectId:project.id,preflight,create:{status:created.status,code:created.code},metadata,nativeState,counts,
  passed:created.status==='confirmed'&&metadata?.projectKind==='project'&&metadata.workspaceCount===1&&metadata.nativeSummaryPresent===true&&counts.userInputs===1&&counts.matchedPublicReplies===1};
 const output=path.join(work,'bridge-live-project-route.json');
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
 console.log(JSON.stringify({output,...report}));
 if(!report.passed)process.exitCode=1;
}
run().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>client.close());

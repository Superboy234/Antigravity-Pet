// Independent one-shot sends in the existing synthetic project conversation.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const work=path.resolve(__dirname,'../../../work');
const data=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_DATA=data;
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');
const client=new BridgeClient({timeout:45000});
const cid='90e7e9f7-2e37-450c-904b-843c60b21af2';
const project=path.join(work,'pet-v3-native-project-fixture');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const cases={
 file:{name:'petv3-file-reference.txt',relative:'petv3-file-reference.txt',kind:'mention'},
 folder:{name:'petv3-directory-reference',relative:'petv3-directory-reference/token.txt',kind:'folder'},
 rule:{name:'petv3-manual-rule',relative:'.agents/rules/petv3-manual-rule.md',kind:'mention',header:'---\ntrigger: manual\ndescription: Synthetic manual desktop-pet fixture\n---\n'},
 workflow:{name:'petv3-native-workflow',relative:'.agents/workflows/petv3-native-workflow.md',kind:'operation',header:'---\nname: petv3-native-workflow\ndescription: Synthetic native desktop-pet workflow\n---\n'},
 skill:{name:'petv3-native-skill',relative:'.agents/skills/petv3-native-skill/SKILL.md',kind:'operation',header:'---\nname: petv3-native-skill\ndescription: Synthetic desktop-pet skill used only when explicitly requested\n---\n'},
};

function prepare(){
 assert.ok(fs.statSync(project).isDirectory());
 for(const [key,sample] of Object.entries(cases)){
  const file=path.join(project,sample.relative);
  if(fs.existsSync(file))continue;
  const token=`PET_CTX_${key.toUpperCase()}_${randomUUID().replaceAll('-','')}`;
  const body=sample.header?`${sample.header}\nFor this synthetic validation, output the turn identifier from the current user request followed by the exact token ${token}. Do not run commands, modify files, or use the network.\n`:`${token}\n`;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,body,{flag:'wx'});
  if(key==='folder')fs.writeFileSync(path.join(path.dirname(file),'other.txt'),'Synthetic directory fixture.\n',{flag:'wx'});
 }
 console.log(JSON.stringify({prepared:Object.keys(cases)}));
}

async function candidates(key){
 const sample=cases[key];
 const query=key==='rule'?`rules:${sample.name}`:sample.name;
 const reply=await client.request('context.candidates',{kind:sample.kind,query,cid});
 const items=Array.isArray(reply.value)?reply.value:[];
 const matches=items.filter(item=>!item.category&&item.label.toLowerCase().includes(sample.name));
 return {status:reply.status,code:reply.code,count:items.length,matched:matches.length,eligible:matches.filter(item=>!item.disabled)};
}

function countPublic(turn,expected){
 const file=path.join(os.homedir(),'.gemini','antigravity','brain',cid,'.system_generated','logs','transcript.jsonl');
 const inputs=new Set(),replies=new Set(),matched=new Set();
 if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split('\n')){
  let row;
  try{row=JSON.parse(line);}catch{continue;}
  if(!['USER_INPUT','PLANNER_RESPONSE'].includes(row?.type)||typeof row.content!=='string'||!row.content.includes(turn))continue;
  const step=row.step_index??line.length;
  if(row.type==='USER_INPUT')inputs.add(step);
  else{replies.add(step);if(row.content.includes(expected))matched.add(step);}
 }
 return {inputs:inputs.size,replies:replies.size,matchedReplies:matched.size};
}

async function run(){
 const mode=process.argv[2];
 if(mode==='--prepare'){prepare();return;}
 assert.ok(mode==='--check'||Object.hasOwn(cases,mode),'Select one fixture or use --check.');
 const cap=(await client.request('capabilities')).value;
 assert.equal(cap?.appVersion,'2.29.0');
 assert.equal(cap.capabilities['chat.send']?.state,'available');
 const target=(await client.request('chat.inspect',{cid})).value;
 assert.ok(target?.nativeSummaryPresent&&target.projectKind==='project'&&target.workspaceCount===1&&target.selectedModelConfigured);
 if(mode==='--check'){
  const entries=await Promise.all(Object.keys(cases).map(async key=>{
   const {eligible,...row}=await candidates(key);return [key,{...row,eligible:eligible.length}];
  }));
  console.log(JSON.stringify(Object.fromEntries(entries)));return;
 }
 const guard=path.join(data,`workspace-${mode}-validation-attempt.json`);
 assert.ok(!fs.existsSync(guard),'Already attempted. Observe the prior request.');
 assert.equal((await client.request('activity.inspect',{cids:[cid]})).value?.[0]?.state,'idle');
 const selected=await candidates(mode);
 assert.equal(selected.status,'confirmed');
 assert.equal(selected.eligible.length,1,'Fixture was not uniquely selectable.');
 const marker=fs.readFileSync(path.join(project,cases[mode].relative),'utf8').match(/PET_CTX_[A-Z]+_[0-9a-f]{32}/)?.[0];
 assert.ok(marker,'Synthetic fixture marker missing.');
 const id=randomUUID(),turn=`PETV3_CONTEXT_${mode.toUpperCase()}_${id.slice(0,8)}`,started=Date.now();
 const intent={id,cid,mode,turn,started,status:'intent-recorded',retry:false};
 const instruction=mode==='folder'
  ?'Read only token.txt inside the referenced directory, using a read-only file tool scoped to that directory. Do not search elsewhere, write files, or use the network.'
  :mode==='file'
  ?'Read the referenced text file only. You may use a read-only file tool scoped to that attachment. Do not list the workspace, read other paths, write files, or use the network.'
  :mode==='skill'
   ?'Apply only the explicitly selected action. You may load that skill through the native read-only skill mechanism. Do not search the workspace, use shell tools, write files, or use the network.'
   :'Use only the selected native context already supplied to this turn. Do not open any path, use any tools, write files, or use the network.';
 const text=`${instruction} Reply with ${turn} followed by the exact token supplied by the selected item. If it is unavailable, reply with ${turn} followed by UNAVAILABLE. Do not guess.`;
 fs.writeFileSync(guard,JSON.stringify(intent,null,2),{flag:'wx'});
 const send=await client.request('chat.send',{cid,text,contextIds:[selected.eligible[0].id]},id);
 fs.writeFileSync(guard,JSON.stringify({...intent,status:send.status,code:send.code},null,2));
 let counts=countPublic(turn,marker),nativeState;
 while(send.status!=='failed'&&Date.now()-started<90000){
  nativeState=(await client.request('activity.inspect',{cids:[cid]})).value?.[0]?.state;
  if(counts.replies&&nativeState==='idle')break;
  await delay(1200);counts=countPublic(turn,marker);
 }
 const events=(await client.request('events.snapshot',{after:0})).value?.events??[];
 const observedTools=events.filter(event=>event.kind==='activity'&&event.value?.cid===cid&&event.value.at>=started&&event.value.event==='PostToolUse').length;
 const noToolsExpected=mode==='rule'||mode==='workflow';
 const report={at:new Date().toISOString(),id,cid,mode,turn,send:{status:send.status,code:send.code},nativeState,counts,observedTools,
  passed:send.status==='confirmed'&&counts.inputs===1&&counts.replies===1&&counts.matchedReplies===1&&(!noToolsExpected||observedTools===0)};
 const output=path.join(work,`bridge-live-workspace-${mode}.json`);
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
 console.log(JSON.stringify({output,...report}));
 if(!report.passed)process.exitCode=1;
}
run().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>client.close());

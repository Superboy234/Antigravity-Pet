// Only enumerates candidates and structural project metadata through the test bridge.
const fs=require('node:fs');
const path=require('node:path');
const work=path.resolve(__dirname,'../../../work');
process.env.AGY_BRIDGE_DATA=path.join(work,'bridge-live-data');
process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');
const client=new BridgeClient({timeout:15000});
const cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a';

async function inspect(kind,query,existing){
 const reply=await client.request('context.candidates',{kind,query,...(existing?{cid}:{})});
 const rows=Array.isArray(reply.value)?reply.value:[];
 return {status:reply.status,code:reply.code,count:rows.length,
  categories:rows.map(row=>row.category).filter(x=>x==='rules:'||x==='conversation:'),
  disabled:rows.filter(row=>row.disabled).length,
  browserEntry:rows.some(row=>kind==='browser'&&/^browser$/i.test(row.label)&&!row.disabled)};
}

async function run(){
 const cap=(await client.request('capabilities')).value;
 if(cap?.appVersion!=='2.29.0'||cap.capabilities['chat.send']?.state!=='available')throw Error('native-bridge-not-ready');
 const targets=[
  ['mentions','mention','',true],['rules','mention','rules:',true],
  ['recentConversations','mention','conversation:',true],['actionsExisting','operation','',true],
  ['actionsNew','operation','',false],['browserExisting','browser','',true],['browserNew','browser','',false],
 ];
 const [checks,projects]=await Promise.all([
  Promise.all(targets.map(async([key,kind,query,existing])=>[key,await inspect(kind,query,existing)])),
  client.request('projects.list'),
 ]);
 const rows=Array.isArray(projects.value)?projects.value:[];
 const report={at:new Date().toISOString(),appVersion:cap.appVersion,bridgeVersion:cap.bridgeVersion,
  scope:'Read-only. No candidate labels, project names, commands, contents, or IDs are persisted.',
  capabilities:Object.fromEntries(['context.mention','context.operation','context.browser','projects.list','projects.apply','projects.move'].map(name=>[name,cap.capabilities[name]?.state])),
  checks:Object.fromEntries(checks),projects:{status:projects.status,code:projects.code,
   outside:rows.filter(row=>row.kind==='outside').length,named:rows.filter(row=>row.kind==='project').length,
   eligibleLocal:rows.filter(row=>row.canApply===true).length,
   rowsWithWorkspaces:rows.filter(row=>Array.isArray(row.workspaceUris)&&row.workspaceUris.length>0).length}};
 const folder=path.join(work,'bridge-candidate-observations');
 fs.mkdirSync(folder,{recursive:true});
 const output=path.join(folder,report.at.replace(/[:.]/g,'-')+'.json');
 fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});
 console.log(JSON.stringify({output,...report}));
}
run().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>client.close());

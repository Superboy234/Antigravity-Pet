// One no-project creation with explicit native outside project + recency registration.
// This is an independent test case, never a retry of an ambiguous request.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),work=path.resolve(root,'..');process.env.AGY_BRIDGE_DATA=path.join(work,'bridge-live-data');process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';const {BridgeClient}=require('../dist/client');const client=new BridgeClient();
(async()=>{const file=path.join(work,'bridge-native-create-registered.json');if(fs.existsSync(file))throw Error('creation-already-attempted-no-retry');
 const existing=JSON.parse(fs.readFileSync(path.join(work,'bridge-native-followup.json'),'utf8')).cid;const inspect=await client.request('chat.inspect',{cid:existing});if(inspect.status!=='confirmed'||!inspect.value?.selectedModelConfigured)throw Error('selected-model-unavailable');
 const report={at:new Date().toISOString(),requestId:randomUUID(),attempted:true,marker:'PETV3_REGISTERED_FIRST_MESSAGE_20261107'};fs.writeFileSync(file,JSON.stringify(report,null,2),{flag:'wx'});
 const response=await client.request('chat.create',{text:'No-project background first-message validation. Do not use tools or change files. Reply only PETV3_REGISTERED_FIRST_MESSAGE_20261107.'},report.requestId);report.result={status:response.status,code:response.code,cid:response.value?.cid};fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>client.close());

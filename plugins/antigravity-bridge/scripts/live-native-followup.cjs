// Explicit new follow-up in the SAME test CID, not a retry of its first prompt.
// A durable attempt guard prevents this script from sending again.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),work=path.resolve(root,'..');process.env.AGY_BRIDGE_DATA=path.join(work,'bridge-live-data');process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');const client=new BridgeClient();
const reportPath=path.join(work,'bridge-native-followup.json');
(async()=>{
 if(fs.existsSync(reportPath))throw Error('followup-already-attempted-no-retry');
 const cid=JSON.parse(fs.readFileSync(path.join(work,'bridge-live-contract.json'),'utf8')).creation.cid;
 const inspect=await client.request('chat.inspect',{cid});if(inspect.status!=='confirmed'||!inspect.value?.selectedModelConfigured||inspect.value.projectKind!=='outside')throw Error('preflight-not-confirmed');
 const attachment=path.join(work,'bridge-native-attachment.txt');fs.writeFileSync(attachment,'Harmless desktop pet native attachment validation.\n');
 const attached=await client.request('context.attach',{kind:'file',path:attachment});if(attached.status!=='confirmed'||!attached.value?.id)throw Error('attachment-not-confirmed');
 const requestId=randomUUID(),report={at:new Date().toISOString(),cid,requestId,attempted:true,marker:'PETV3_MODEL_NATIVE_FOLLOWUP_20261107'};fs.writeFileSync(reportPath,JSON.stringify(report,null,2),{flag:'wx'});
 const response=await client.request('chat.send',{cid,text:'This is a new native attachment validation follow-up. Do not use tools or change files. Reply with only PETV3_MODEL_NATIVE_FOLLOWUP_20261107.',contextIds:[attached.value.id]},requestId);
 report.result={status:response.status,code:response.code,cid:response.value?.cid};fs.writeFileSync(reportPath,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>client.close());

const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),reportFile=path.resolve(root,'../bridge-live-contract.json');
process.env.AGY_BRIDGE_DATA=path.resolve(root,'../bridge-live-data');process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client');const client=new BridgeClient({timeout:45000});
(async()=>{const report=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile,'utf8')):{version:1,calls:[]};
 const cap=await client.request('capabilities');report.connected=cap.status==='confirmed';report.nativeProjects=cap.value?.capabilities?.['projects.list']?.state;
 const projects=await client.request('projects.list');report.projectQuery={status:projects.status,code:projects.code,count:Array.isArray(projects.value)?projects.value.length:null,outside:Array.isArray(projects.value)&&projects.value.some(p=>p.id==='outside-of-project')};
 for(const kind of ['operation','browser','mention']){const r=await client.request('context.candidates',{kind,query:''});report.calls.push({kind,status:r.status,code:r.code,count:Array.isArray(r.value)?r.value.length:null});}
 if(process.argv.includes('--create-one')&&!report.creation){const requestId=randomUUID();report.creation={requestId,status:'attempted',at:new Date().toISOString()};fs.writeFileSync(reportFile,JSON.stringify(report,null,2));const r=await client.request('chat.create',{text:'Reply exactly PETV3_BRIDGE_NATIVE_20261107. This is a background interface validation. Do not use tools or change files.'},requestId);report.creation={...report.creation,status:r.status,code:r.code,cid:r.value?.cid};}
 fs.writeFileSync(reportFile,JSON.stringify(report,null,2));console.log(JSON.stringify(report));
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>client.close());

// Read-only, explicit test CID. No message, navigation, or mutation request.
const fs=require('node:fs'),path=require('node:path');const work=path.resolve(__dirname,'../../../work');process.env.AGY_BRIDGE_DATA=path.join(work,'bridge-live-data');process.env.AGY_BRIDGE_PIPE_SCOPE='gemini-v3-live';
const {BridgeClient}=require('../dist/client'),client=new BridgeClient({timeout:12000}),cid='dbc92231-28f1-4c7c-b9bb-c854fc788d8a';
(async()=>{
 let capabilities;const waiting=process.argv.includes('--wait-ready'),deadline=Date.now()+120000;
 while(true){try{capabilities=await client.request('capabilities');if(!waiting||capabilities.value?.capabilities?.['activity.read']?.state==='available')break;}catch(error){if(!waiting)throw error;}if(Date.now()>deadline)throw Error('native-activity-not-ready');await new Promise(resolve=>setTimeout(resolve,3000));}
 const metadata=await client.request('chat.inspect',{cid}),events=await client.request('events.snapshot',{after:0});
 const activity=capabilities.value?.capabilities?.['activity.read']?.state==='available'?await client.request('activity.inspect',{cids:[cid]}):null;
 const report={at:new Date().toISOString(),scope:'Read-only known test CID; no new messages or private fields',cid,bridgeVersion:capabilities.value?.bridgeVersion,capabilities:{chat:capabilities.value?.capabilities?.['chat.send'],activity:capabilities.value?.capabilities?.['activity.read']},metadata:metadata.value,currentEpoch:events.value?.instanceId,events:(events.value?.events??[]).filter(e=>e.kind==='activity'&&e.value?.cid===cid).map(e=>({event:e.value.event,fullyIdle:e.value.fullyIdle,error:e.value.error})),nativeSnapshot:activity?{status:activity.status,code:activity.code,value:activity.value}:null};
 const dir=path.join(work,'bridge-public-activity-observations');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,new Date().toISOString().replace(/[:.]/g,'-')+'.json');fs.writeFileSync(file,JSON.stringify(report,null,2));console.log(JSON.stringify({file,...report}));
})().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(()=>client.close());

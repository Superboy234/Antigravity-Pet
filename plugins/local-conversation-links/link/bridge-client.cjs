const {BridgeClient}=require('./bridge-sdk/client');
const {setTimeout:delay}=require('node:timers/promises');
const client=new BridgeClient({timeout:13000});const target=process.argv[2];
// The pipe can bind before its new token becomes visible to the client.
// Re-read access.json only during the pre-dispatch connection window.
const startupErrors=new Set(['bridge-not-running','bridge-unavailable','bridge-connect-timeout','bridge-disconnected','bridge-authentication-failed']);
async function waitForBridge(){
 const deadline=Date.now()+10000;
 while(true){
  try{await client.connect();return;}
  catch(error){
   if(!startupErrors.has(error.message)||Date.now()>=deadline)throw error;
   await delay(250);
  }
 }
}
(async()=>{
 if(target==='--observe'){
  const r=await client.request('events.snapshot',{after:0});
  const event=r.value?.events?.filter(e=>e.kind==='foreground').at(-1);
  console.log(JSON.stringify(event?.value??{ok:false,code:'observation-unavailable'}));return;
 }
 const foreground=target==='--foreground';
 // Waiting is safe only before the request is sent. Never replay a dispatched
 // navigation, even if the bridge disconnects or fails to confirm.
 if(!foreground)await waitForBridge();
 const r=await client.request(foreground?'navigation.foreground':'navigation.open',foreground?undefined:target==='--new'?{}:{cid:target},undefined,foreground?13000:34000);
 console.log(JSON.stringify({ok:r.status==='confirmed',status:r.status,code:r.code}));
 if(r.status!=='confirmed')process.exitCode=1;
})().catch(()=>{console.log(JSON.stringify({ok:false,status:'failed',code:'bridge-unavailable'}));process.exitCode=1;}).finally(()=>client.close());

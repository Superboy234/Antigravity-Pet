const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),net=require('node:net'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const helper=path.resolve(__dirname,'../link/bridge-client.cjs');
async function run(t,{late=0,answer}){
 const data=fs.mkdtempSync(path.join(__dirname,'.test-client-'));t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const scope='links-test-'+randomUUID(),token=randomUUID();
 const env={...process.env,AGY_BRIDGE_DATA:data,AGY_BRIDGE_PIPE_SCOPE:scope};
 process.env.AGY_BRIDGE_PIPE_SCOPE=scope;const address=require('../link/bridge-sdk/address').pipeAddress();delete process.env.AGY_BRIDGE_PIPE_SCOPE;
 const requests=[];let connections=0;
 const server=net.createServer(socket=>{
  connections++;let buffer='';socket.setEncoding('utf8');socket.on('error',()=>{});
  socket.on('data',chunk=>{
   buffer+=chunk;let end;
   while((end=buffer.indexOf('\n'))>=0){
    const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
    if(message.hello){assert.equal(message.token,token);socket.write(JSON.stringify({hello:message.hello,ok:true})+'\n');continue;}
    requests.push(message);
    if(answer)socket.write(JSON.stringify({apiVersion:1,id:message.id,...answer})+'\n');else socket.destroy();
   }
  });
 });
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const target=randomUUID(),child=spawn(process.execPath,[helper,target],{env,windowsHide:true});
 let stdout='';child.stdout.on('data',chunk=>stdout+=chunk);
 const exit=new Promise(resolve=>child.once('close',resolve));
 await delay(late);
 await new Promise(resolve=>server.listen(address,resolve));
 fs.writeFileSync(path.join(data,'access.json'),JSON.stringify({token}));
 const code=await exit;
 return {code,output:JSON.parse(stdout),requests,connections,target};
}
test('waits for a late bridge and sends the navigation once',async t=>{
 const r=await run(t,{late:900,answer:{status:'confirmed',code:'navigation-confirmed'}});
 assert.deepEqual([r.code,r.output],[0,{ok:true,status:'confirmed',code:'navigation-confirmed'}]);
 assert.deepEqual(r.requests.map(x=>[x.op,x.params]),[['navigation.open',{cid:r.target}]]);
});
test('a disconnect after dispatch is unknown and is never sent again',async t=>{
 const r=await run(t,{});
 assert.deepEqual([r.code,r.output],[1,{ok:false,status:'unknown',code:'bridge-disconnected'}]);
 assert.deepEqual([r.requests.length,r.connections],[1,1]);
});

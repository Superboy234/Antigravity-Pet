import {BRIDGE_VERSION} from './version';
import net from 'node:net';import fs from 'node:fs';import path from 'node:path';import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';import {setTimeout as delay} from 'node:timers/promises';import {pipeAddress,bridgeData} from './address';import {atomic,privateDirectory,diagnostic,pruneDiagnostics,pruneTemporary} from './storage';import {BridgeService} from './service';import {WindowsPlatform} from './platform';import {LocalRpc} from './rpc';import {API_VERSION,MAX_FRAME_BYTES,UUID,isRequest,result} from './protocol';
import {isCompanionOperation} from './companion-contract';
import {CompanionRouter,describe,mockFile} from './companion-backend';
import {nativeCompanionForManaged,nativeCompanionForQa} from './companion-native';
import type {RpcClient} from './context';
type CompanionResponse=ReturnType<CompanionRouter['handle']>;
type CompanionHandler={handle(...args:[...Parameters<CompanionRouter['handle']>,signal?:AbortSignal]):CompanionResponse|Promise<CompanionResponse>};

const companionSetupCodes = new Set([
 'companion-isolation-required', 'companion-native-isolation-required', 'companion-native-fingerprint-mismatch',
 'companion-native-scope-invalid', 'companion-native-scope-mismatch', 'companion-native-approval-invalid',
]);

export function openCompanion(data:string,rpc:RpcClient,env=process.env):CompanionHandler {
 try {
  const mock = mockFile(data,env);
  return nativeCompanionForQa(data,rpc,env) ?? nativeCompanionForManaged(data,rpc,env) ?? new CompanionRouter(mock);
 } catch (error) {
  const reason = error instanceof Error ? error.message : '';
  const code = companionSetupCodes.has(reason) ? reason : 'companion-native-setup-unavailable';
  return {handle(id,op){
   if(op==='backend.v1.describe')return result(id,'confirmed','ok',describe(false,code));
   return result(id,'failed','native-companion-unverified');
  }};
 }
}

export class BridgeServer {
 private server?:net.Server;
 private peers=new Set<net.Socket>();
 private unauthenticated=new Set<net.Socket>();
 private active=new Set<Promise<void>>();
 private stopping?:Promise<void>;
 constructor(private service:BridgeService,private options:{address:string;data:string;token:string},
  private companion:CompanionHandler=new CompanionRouter()){}
 async listen(){this.server=net.createServer(socket=>{
  if(this.stopping){socket.destroy();return;}
  if(this.peers.size>=32){
   // Only a peer that proved the token holds its slot. The oldest one that
   // has not makes room, so idle connections cannot keep a client out.
   const [idle]=this.unauthenticated;
   if(!idle){socket.destroy();return;}
   this.unauthenticated.delete(idle);this.peers.delete(idle);idle.destroy();
  }
  this.peers.add(socket);this.unauthenticated.add(socket);socket.setEncoding('utf8');
  const owner=randomUUID(),lifetime=new AbortController(),expected=Buffer.from(this.options.token);
  let buffer='',authenticated=false,subscribed=false,busy=0;
  const send=(value:unknown,id?:string)=>{
   if(socket.destroyed)return;
   let line=JSON.stringify(value)+'\n';
   if(Buffer.byteLength(line)>MAX_FRAME_BYTES){if(!id){socket.destroy();return;}line=JSON.stringify(result(id,'unknown','response-too-large'))+'\n';}
   if(socket.writableLength+Buffer.byteLength(line)>2*MAX_FRAME_BYTES){socket.destroy();return;}
   socket.write(line);
  };
  const deadline=setTimeout(()=>{if(!authenticated)socket.destroy();},3000);
  const event=(e:unknown)=>send({event:e});
  socket.on('data',(chunk:string)=>{
   buffer+=chunk;
   let i:number;
   while(!socket.destroyed&&(i=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
    if(Buffer.byteLength(line)+1>MAX_FRAME_BYTES){socket.destroy();return;}
    let message:any;try{message=JSON.parse(line);}catch{socket.destroy();return;}
    const object=message!==null&&typeof message==='object'&&!Array.isArray(message);
    if(!authenticated){
     const got=Buffer.from(object&&typeof message.token==='string'&&message.token.length<=256?message.token:'');
     if(!object||message.hello!==API_VERSION||got.length!==expected.length||!timingSafeEqual(got,expected)){socket.destroy();return;}
     authenticated=true;this.unauthenticated.delete(socket);clearTimeout(deadline);send({hello:API_VERSION,ok:true});continue;
    }
    if(object&&message.apiVersion===API_VERSION&&typeof message.id==='string'&&UUID.test(message.id)&&isCompanionOperation(message.op)){
     if(this.stopping||busy>=16||this.active.size>=64){send(result(message.id,'failed',this.stopping?'bridge-stopping':'client-busy'));continue;}
     const {id,op,params}=message;
     busy++;
     const task=Promise.resolve().then(()=>this.companion.handle(id,op,params,lifetime.signal)).then(value=>send(value,id))
      .catch(()=>send(result(id,'unknown','request-failed'))).finally(()=>{busy--;this.active.delete(task);});
     this.active.add(task);
     continue;
    }
    if(!object||!isRequest(message)){send(result(object&&typeof message.id==='string'&&message.id.length<=100?message.id:'','failed','invalid-request'));continue;}
    if(this.stopping||busy>=16||this.active.size>=64){send(result(message.id,'failed',this.stopping?'bridge-stopping':'client-busy'));continue;}
    busy++;
    if(message.op==='events.subscribe'&&!subscribed){subscribed=true;this.service.events.on('event',event);}
    const task=this.service.handle(message,owner,lifetime.signal)
     .then(value=>send(value,message.id))
     .catch(()=>send(result(message.id,'unknown','request-failed')))
     .finally(()=>{busy--;this.active.delete(task);});
    this.active.add(task);
   }
   if(Buffer.byteLength(buffer)>=MAX_FRAME_BYTES)socket.destroy();
  });
  socket.on('error',()=>{});
  socket.on('close',()=>{
   clearTimeout(deadline);this.peers.delete(socket);this.unauthenticated.delete(socket);this.service.events.off('event',event);
   lifetime.abort();this.service.contexts.dropOwner(owner);
  });
 });await new Promise<void>((resolve,reject)=>{this.server!.once('error',reject);this.server!.listen(this.options.address,()=>{if(process.platform!=='win32')fs.chmodSync(this.options.address,0o600);resolve();});});}
 close(beforeRelease?:()=>void){
  return this.stopping??=(async()=>{
   if(this.active.size){
    const timeout=new AbortController();
    try{await Promise.race([Promise.allSettled(this.active),delay(2500,undefined,{signal:timeout.signal})]);}
    finally{timeout.abort();}
   }
   this.service.close();
   try{beforeRelease?.();}finally{
    for(const socket of this.peers)socket.destroy();
    if(this.server)await new Promise<void>(resolve=>this.server!.close(()=>resolve()));
   }
  })();
 }
}
const startupCodes=new Set(['startup-acl-tool','startup-pipe-in-use','startup-data-unwritable','startup-initialize-failed']);
// Only fixed codes leave this function: raw messages can contain the data path.
export function startupFailureCode(error:unknown){
 const {message,code,syscall,status}=(error??{}) as {message?:string;code?:string;syscall?:string;status?:unknown};
 if(message&&startupCodes.has(message))return message;
 if(message==='current-user-sid-unavailable'||typeof status==='number'||syscall?.startsWith('spawnSync'))return 'startup-acl-tool';
 if(code==='EADDRINUSE')return 'startup-pipe-in-use';
 if(syscall!=='listen'&&['EACCES','EPERM','ENOSPC','EROFS'].includes(code??''))return 'startup-data-unwritable';
 return 'startup-failed';
}
function parentGone(pid:number){try{process.kill(pid,0);return false;}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}}
async function main(){
 const managed=!!process.env.ANTIGRAVITY_LS_ADDRESS,managerPid=managed&&process.platform==='win32'?process.ppid:undefined;
 const data=bridgeData();privateDirectory(data);const address=pipeAddress(),token=randomBytes(32).toString('hex');const platform=new WindowsPlatform(data);const rpc=new LocalRpc();const service=new BridgeService(data,rpc,platform,process.env.AGY_BRIDGE_VALIDATE==='1');
 let companion:CompanionHandler|undefined;
 const server=new BridgeServer(service,{address,data,token},{handle(id,op,params,signal){
  return companion?.handle(id,op,params,signal)??result(id,'failed','bridge-stopping');
 }});
 // The previous manager's child may still be releasing the named pipe. Only
 // publish a token after binding, and never stop or replace another listener.
 const deadline=Date.now()+6000;
 for(;;){
  if(managerPid&&parentGone(managerPid))return;
  try{await server.listen();break;}catch(error){if(!managerPid||(error as NodeJS.ErrnoException).code!=='EADDRINUSE'||Date.now()>=deadline)throw error;}
  await delay(250);
 }
 const runtimeFile=path.join(data,'runtime.json');
 try{
  companion=openCompanion(data,rpc);
  service.events.start();
  atomic(path.join(data,'access.json'),{apiVersion:API_VERSION,token});
  atomic(runtimeFile,{pid:process.pid,version:BRIDGE_VERSION,started:Date.now(),managed,pipe:address});
 }catch(error){await server.close();throw error;}
 let stopping=false,timer:NodeJS.Timeout|undefined,healthTimer:NodeJS.Timeout|undefined,retentionTimer:NodeJS.Timeout|undefined,parentTimer:NodeJS.Timeout|undefined;
 const recordStop=(code:number)=>atomic(runtimeFile,{pid:null,version:BRIDGE_VERSION,stopped:Date.now(),exitCode:code});
 const stop=async(reason?:string)=>{
  if(stopping)return;stopping=true;
  clearInterval(parentTimer);clearInterval(timer);clearInterval(healthTimer);clearInterval(retentionTimer);platform.dispose();
  try{
   // Commit the old owner's status before releasing the pipe to a new owner.
   await server.close(()=>{recordStop(0);if(reason)diagnostic(data,'bridge',reason);});
   process.exit(0);
  }catch{process.exit(1);}
 };
 process.once('exit',code=>{platform.dispose();if(!stopping)recordStop(code);});
 process.once('uncaughtException',error=>{diagnostic(data,'bridge','uncaught-'+error.name.toLowerCase());process.exit(2);});
 process.once('unhandledRejection',()=>{diagnostic(data,'bridge','unhandled-rejection');process.exit(2);});
 process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
 // RPC can fail transiently. Only a missing launch parent retires this child.
 if(managerPid){parentTimer=setInterval(()=>{if(parentGone(managerPid))void stop('managed-parent-exited');},2000);parentTimer.unref();}
 await service.initialize().catch(()=>{throw Error('startup-initialize-failed');});if(stopping)return;
 let observing=false;
 timer=setInterval(async()=>{
  if(observing||!platform.available())return;
  observing=true;
  try{
   const observedAt=Date.now(),v=await platform.observe();
   if(stopping)return;
   service.events.setHealth('visible-ui',v.ok,v.ok?'read-only-observation':'unavailable');
   service.events.publish('foreground',{...v,observedAt});
   if(!v.ok||!v.cid)return;
   if(v.state)service.events.accept({version:1,id:randomUUID(),cid:v.cid,at:observedAt,event:'VisibleState',source:'visible-ui',public:v.state});
   else service.events.clearVisibleWait(v.cid,observedAt);
  }finally{observing=false;}
 },2500);
 timer.unref();diagnostic(data,'bridge','ready');
 pruneTemporary([data,path.join(data,'inbox')]);pruneDiagnostics(data);retentionTimer=setInterval(()=>pruneDiagnostics(data),3600000);retentionTimer.unref();
 healthTimer=setInterval(()=>void service.refreshNative(),15000);healthTimer.unref();
}
if(require.main===module)main().catch(error=>{
 const code=startupFailureCode(error);
 process.exitCode=1;
 process.stderr.write('Bridge startup failed ('+code+'); existing listener and state preserved.\n');
 try{diagnostic(bridgeData(),'bridge',code);}catch{/* The data directory itself can be the failure. */}
});

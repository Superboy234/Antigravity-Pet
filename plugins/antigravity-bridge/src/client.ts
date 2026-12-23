import net from 'node:net';import fs from 'node:fs';import path from 'node:path';
import {randomUUID} from 'node:crypto';import {EventEmitter} from 'node:events';
import {bridgeData,pipeAddress} from './address';
import {API_VERSION,MAX_FRAME_BYTES,UUID,BridgeRequest,BridgeResult,Operation,BridgeEvent} from './protocol';
export * from './protocol';export {BridgeSession} from './session';
export class BridgeClient extends EventEmitter {
 private socket?:net.Socket;
 private pending=new Map<string,{socket:net.Socket;resolve:(r:BridgeResult<any>)=>void;timer:NodeJS.Timeout}>();
 private connecting?:Promise<void>;private authenticated=false;
 constructor(private options:{data?:string;address?:string;timeout?:number}={}){super();}
 get connected(){return this.authenticated&&!!this.socket&&!this.socket.destroyed;}
 async connect(){
  if(this.connected)return;if(this.connecting)return this.connecting;
  this.connecting=new Promise<void>((resolve,reject)=>{
   let token:string;try{token=JSON.parse(fs.readFileSync(path.join(this.options.data||bridgeData(),'access.json'),'utf8')).token;if(typeof token!=='string'||token.length<16||token.length>256)throw Error();}catch{reject(Error('bridge-not-running'));return;}
   // A destroyed socket that has not reported 'close' yet must not lend its handshake to this one.
   const socket=net.createConnection(this.options.address||pipeAddress());this.socket=socket;this.authenticated=false;
   socket.setEncoding('utf8');let settled=false,authenticated=false,buffer='';
   const fail=(code:string)=>{if(!settled){settled=true;clearTimeout(startup);reject(Error(code));}socket.destroy();};
   const startup=setTimeout(()=>fail('bridge-connect-timeout'),3000);
   socket.on('connect',()=>socket.write(JSON.stringify({hello:API_VERSION,token})+'\n'));
   socket.on('data',(chunk:string)=>{
    if(this.socket!==socket||socket.destroyed)return;
    buffer+=chunk;
    let newline:number;
    while(!socket.destroyed&&(newline=buffer.indexOf('\n'))>=0){
     const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let msg:any;
     if(Buffer.byteLength(line)+1>MAX_FRAME_BYTES){fail('invalid-server-message');return;}
     try{msg=JSON.parse(line);}catch{fail('invalid-server-message');return;}
     if(!msg||typeof msg!=='object'||Array.isArray(msg)){fail('invalid-server-message');return;}
     if(!authenticated){if(msg.hello!==API_VERSION||msg.ok!==true){fail('bridge-authentication-failed');return;}authenticated=true;if(this.socket!==socket||socket.destroyed){fail('bridge-connection-replaced');return;}this.authenticated=true;settled=true;clearTimeout(startup);resolve();continue;}
     if(msg.event){const e=msg.event as BridgeEvent;if(e.apiVersion!==API_VERSION||!Number.isSafeInteger(e.sequence)||e.sequence<1||!['activity','foreground','health'].includes(e.kind)){fail('invalid-server-event');return;}this.emit('event',e);continue;}
     const waiter=this.pending.get(msg.id);
     if(waiter?.socket===socket){if(msg.apiVersion!==API_VERSION||!['confirmed','failed','unknown'].includes(msg.status)||typeof msg.code!=='string'){fail('invalid-server-result');return;}clearTimeout(waiter.timer);this.pending.delete(msg.id);waiter.resolve(msg);}
    }
    if(Buffer.byteLength(buffer)>=MAX_FRAME_BYTES)fail('invalid-server-message');
   });
   socket.on('error',()=>fail('bridge-unavailable'));
   socket.on('close',()=>{
    clearTimeout(startup);const current=this.socket===socket;if(current){this.authenticated=false;this.socket=undefined;}
    for(const [id,p] of this.pending)if(p.socket===socket){clearTimeout(p.timer);this.pending.delete(id);p.resolve({apiVersion:1,id,status:'unknown',code:'bridge-disconnected'});}
    if(!settled){settled=true;reject(Error('bridge-disconnected'));}if(current||authenticated)this.emit('disconnect');
   });
  }).finally(()=>{this.connecting=undefined;});
  return this.connecting;
 }
 async request<T=unknown>(op:Operation|`backend.v1.${string}`,params?:unknown,id:string=randomUUID(),timeoutMs=this.options.timeout??45000):Promise<BridgeResult<T>>{
  if(!UUID.test(id))return {apiVersion:1,id,status:'failed',code:'invalid-request-before-send'};
  try{await this.connect();}
  catch(error){
   if(op!=='backend.v1.turns.submit')throw error;
   return {apiVersion:1,id,status:'failed',code:'bridge-unavailable-before-send'};
  }
  const socket=this.socket;
  if(!socket||socket.destroyed||!this.authenticated)return {apiVersion:1,id,status:'failed',code:'bridge-unavailable-before-send'};
  if(this.pending.has(id))return {apiVersion:1,id,status:'failed',code:'request-already-pending'};
  const request:Omit<BridgeRequest,'op'>&{op:typeof op}={apiVersion:1,id,op,params};let line:string;try{line=JSON.stringify(request)+'\n';if(Buffer.byteLength(line)>MAX_FRAME_BYTES)throw Error();}catch{return {apiVersion:1,id,status:'failed',code:'invalid-request-before-send'};}
  return new Promise(resolve=>{
   const timer=setTimeout(()=>{this.pending.delete(id);resolve({apiVersion:1,id,status:'unknown',code:'request-timeout'});},timeoutMs);
   const waiter={socket,resolve,timer};this.pending.set(id,waiter);
   socket.write(line,error=>{if(!error||this.pending.get(id)!==waiter)return;clearTimeout(timer);this.pending.delete(id);resolve({apiVersion:1,id,status:'unknown',code:'bridge-write-unconfirmed'});});
  });
 }
 close(){this.socket?.destroy();}
}

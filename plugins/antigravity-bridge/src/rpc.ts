import http from 'node:http';import https from 'node:https';
import {activityCids,publicActivity} from './activity';
import {pendingQuestion} from './questions';
import {pendingPermission} from './permissions';
/** Restricted to the local language server supplied to this managed sidecar.
 * Never discovers ports, reads another process environment, or persists auth. */
export class LocalRpc {
 private endpoint?:URL;private csrf?:string;
 constructor(address=process.env.AGY_BRIDGE_RPC_URL||process.env.ANTIGRAVITY_LS_ADDRESS,csrf=process.env.AGY_BRIDGE_CSRF||process.env.ANTIGRAVITY_CSRF_TOKEN||process.env.ANTIGRAVITY_LS_CSRF_TOKEN){
  if(address)try{const url=new URL(address.includes('://')?address:'http://'+address);if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error();this.endpoint=url;this.csrf=csrf;}catch{}
 }
 get configured(){return !!this.endpoint;}
 /** Read one initial native state frame and immediately discard all but model
  * and policy preferences. No state snapshots, secrets or message data escape. */
 async selectedPreferences():Promise<{model?:unknown;policy?:unknown;review?:unknown;useAiCredits?:boolean}>{
  return this.firstStream('JetboxSubscribeToState',raw=>{const app=raw.appState??raw.state?.appState??{},user=(raw.userConfig??raw.state?.userConfig)?.userSettings??{};const scalar=(v:unknown)=>typeof v==='number'||typeof v==='string'&&/^[A-Z][A-Z0-9_]{1,120}$/.test(v)?v:undefined;return {model:scalar(app.lastSelectedAgentModel??user.lastSelectedCascadeModel),policy:scalar(user.autoExecutionPolicy??user.cascadeAutoExecutionPolicy),review:scalar(user.artifactReviewMode),...(typeof user.useAiCredits==='boolean'?{useAiCredits:user.useAiCredits}:{})};});
 }
 async summaryPresent(cid:string):Promise<boolean>{return this.firstStream('JetboxSubscribeToSummaries',raw=>!!raw.updates&&Object.prototype.hasOwnProperty.call(raw.updates,cid));}
 async conversationCloud(cid:string):Promise<boolean|undefined>{
  activityCids([cid]);
  return this.firstStream('JetboxSubscribeToSummaries',raw=>{
   const row=raw.updates&&Object.getOwnPropertyDescriptor(raw.updates,cid)?.value;
   if(!row||typeof row!=='object'||Array.isArray(row))return;
   return row.cloud===undefined||row.cloud===false?false:row.cloud===true?true:undefined;
  });
 }
 async activitySnapshot(cids:string[],includeTitles=false,includeQuestions=false,includePermissions=false){
  const selected=activityCids(cids),observedAt=Date.now();
  return this.firstStream('JetboxSubscribeToSummaries',raw=>publicActivity(raw,selected,observedAt,includeTitles).map(row=>({
   ...row,...(includeQuestions?{pendingQuestion:pendingQuestion(raw,row.cid)}:{}),
   ...(includePermissions?{pendingPermission:pendingPermission(raw,row.cid)}:{}),
  })));
 }
 async questionSnapshot(cid:string){activityCids([cid]);return this.firstStream('JetboxSubscribeToSummaries',raw=>pendingQuestion(raw,cid));}
 async permissionSnapshot(cid:string){activityCids([cid]);return this.firstStream('JetboxSubscribeToSummaries',raw=>pendingPermission(raw,cid));}
 private async firstStream<T>(method:'JetboxSubscribeToState'|'JetboxSubscribeToSummaries',select:(raw:any)=>T):Promise<T>{
  if(!this.endpoint)throw Error('rpc-not-connected');
  const url=new URL('/exa.language_server_pb.LanguageServerService/'+method,this.endpoint);
  const payload=Buffer.from('{}'),frame=Buffer.alloc(5+payload.length);frame.writeUInt32BE(payload.length,1);payload.copy(frame,5);
  return new Promise((resolve,reject)=>{
   let settled=false;const done=(ok:boolean,value?:T)=>{if(settled)return;settled=true;if(ok)resolve(value!);else reject(Error('native-snapshot-unavailable'));req.destroy();};
   const transport=url.protocol==='https:'?https:http;
   const req=transport.request(url,{method:'POST',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/connect+json','Connect-Protocol-Version':'1','Content-Length':frame.length,...(this.csrf?{'X-Codeium-Csrf-Token':this.csrf}:{})},...(url.protocol==='https:'?{rejectUnauthorized:false}:{})},response=>{
    if(response.statusCode!==200){done(false);return;}let chunks:Buffer[]=[],length=0,size=-1;
    response.on('data',chunk=>{if(settled)return;chunks.push(chunk);length+=chunk.length;if(length>8*1024*1024){done(false);return;}
     if(size<0){if(length<5)return;const head=Buffer.concat(chunks,length);chunks=[head];size=head.readUInt32BE(1);if(size>8*1024*1024||head[0]!==0){done(false);return;}}
     if(length<size+5)return;
     try{const raw=JSON.parse(Buffer.concat(chunks,length).subarray(5,5+size).toString('utf8'));done(true,select(raw));}catch{done(false);}finally{chunks=[];}
    });response.on('end',()=>done(false));response.on('aborted',()=>done(false));response.on('error',()=>done(false));
   });req.on('error',()=>done(false));req.end(frame);
  });
 }
 async call<T=any>(method:string,request:unknown,timeout=10000):Promise<T>{
  if(!this.endpoint)throw Error('rpc-not-connected');if(!/^[A-Z][a-zA-Z0-9]{1,80}$/.test(method))throw Error('invalid-rpc-method');
  const url=new URL('/exa.language_server_pb.LanguageServerService/'+method,this.endpoint);const body=Buffer.from(JSON.stringify(request));
  return new Promise((resolve,reject)=>{
   const transport=url.protocol==='https:'?https:http;
   const signal=AbortSignal.timeout(timeout);
   const fail=()=>reject(Error(signal.aborted?'rpc-timeout':'rpc-connection-failed'));
   const req=transport.request(url,{method:'POST',signal,headers:{'Content-Type':'application/json','Connect-Protocol-Version':'1','Content-Length':body.length,...(this.csrf?{'X-Codeium-Csrf-Token':this.csrf}:{})},...(url.protocol==='https:'?{rejectUnauthorized:false}:{})},response=>{
    if(response.statusCode!==200){reject(Error('rpc-http-'+response.statusCode));response.destroy();return;}
    let size=0;const chunks:Buffer[]=[];
    response.on('data',chunk=>{
     size+=chunk.length;
     if(size>8*1024*1024){reject(Error('rpc-response-too-large'));response.destroy();return;}
     chunks.push(chunk);
    });
    response.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks,size).toString('utf8')));}catch{reject(Error('rpc-invalid-response'));}});
    response.on('aborted',fail);response.on('error',fail);
   });
   req.once('error',fail);req.end(body);
  });
 }
}

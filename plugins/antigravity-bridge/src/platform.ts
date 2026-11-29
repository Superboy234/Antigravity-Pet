import fs from 'node:fs';import path from 'node:path';import {execFile} from 'node:child_process';import {read} from './storage';import {Platform} from './service';import {UUID} from './protocol';
import type {ImageBytes} from './context';
import {prepareVideoAttachment,videoTools,type VideoRuntimes} from './video-attachment';
import {BRIDGE_VERSION,desktopScopedProfileForFingerprint} from './version';
const IMAGE_HELPER='image_attachment.py';
export class WindowsPlatform implements Platform {
 private python:string;private root=path.resolve(__dirname,'../platform');
 private desktopProfile:ReturnType<typeof desktopScopedProfileForFingerprint>;
 private navigationInProgress=false;
 private imageInProgress=false;
 constructor(private data:string){this.python=process.env.AGY_BRIDGE_PYTHON||read<any>(path.join(data,'runtime-config.json'),{}).python||'';}
 private runtimeAvailable(script:string){return process.platform==='win32'&&!!this.python&&fs.existsSync(this.python)&&fs.existsSync(path.join(this.root,script));}
 available(){return this.runtimeAvailable('navigate.py');}
 imagesAvailable(){return this.runtimeAvailable(IMAGE_HELPER);}
 setDesktopFingerprint(appHash:string|undefined){this.desktopProfile=desktopScopedProfileForFingerprint(appHash);}
 private pinnedVideos(){
  const profile=this.desktopProfile;
  if(!profile)return;
  const proof=read<{apiVersion?:number;bridgeVersion?:string;appVersion?:string;appHash?:string;videoRuntimes?:VideoRuntimes}>(path.join(this.data,profile.proofFile),{});
  if(proof?.apiVersion===1&&proof.bridgeVersion===BRIDGE_VERSION&&proof.appVersion===profile.appVersion&&proof.appHash===profile.appHash)
   return proof.videoRuntimes;
 }
 videosAvailable(){return process.platform==='win32'&&!!videoTools(this.pinnedVideos());}
 async prepareVideo(bytes:Buffer,extension:string){return prepareVideoAttachment(bytes,extension,this.pinnedVideos());}
 private call(script:'navigate.py'|'foreground.py'|'observe.py'|typeof IMAGE_HELPER,args:string[]=[]):Promise<any>{
  if(!this.runtimeAvailable(script))return Promise.reject(Error('platform-unavailable'));
  const isImage=script===IMAGE_HELPER;
  const timeout=isImage?8000:script==='navigate.py'?(args.includes('--history')?30000:20000):15000;
  return new Promise((resolve,reject)=>execFile(this.python,[path.join(this.root,script),...args],{windowsHide:true,timeout,maxBuffer:isImage?2*1048576:65536,encoding:'utf8'},(error,out)=>{
   let value;
   try{value=JSON.parse(out);}catch{/* A missing receipt cannot confirm navigation. */}
   if(!error&&value?.ok===true){resolve(value);return;}
   if(error?.code==='ENOENT'||error?.code==='EACCES'){reject(Error('platform-unavailable'));return;}
   if(isImage){reject(Error('invalid-image-attachment'));return;}
   if(script==='observe.py'){reject(Error('platform-result-unconfirmed'));return;}
   if(value?.ok===false&&value.code==='navigation-target-unavailable'){
    reject(Error('navigation-target-unavailable'));return;
   }
   reject(Error('navigation-result-unknown'));
  }));
 }
 async prepareImage(file:string,extension:string):Promise<ImageBytes>{
  if(this.imageInProgress)throw Error('image-attachment-busy');
  this.imageInProgress=true;
  try{
   const {inlineData,thumbnail}=await this.call(IMAGE_HELPER,[file,extension]);
   const bounded=(value:unknown,limit:number)=>{
    if(typeof value!=='string'||value.length>4*Math.ceil(limit/3))return false;
    const bytes=Buffer.from(value,'base64');
    return bytes.length>0&&bytes.length<=limit&&bytes.toString('base64')===value;
   };
   if(!bounded(inlineData,1048576)||!bounded(thumbnail,10240))throw Error('invalid-image-attachment');
   return {inlineData,thumbnail};
  }finally{this.imageInProgress=false;}
 }
 async foreground(){await this.call('foreground.py');}
 async open(cid?:string,readProject?:()=>Promise<string|undefined>,allowHistory=false){
  if(cid!==undefined&&!UUID.test(cid))throw Error('invalid-conversation');
  // Two navigation requests must not change and restore the same sidebar filter concurrently.
  if(this.navigationInProgress)throw Error('navigation-in-progress');
  this.navigationInProgress=true;
  try{
   const projectId=cid?await readProject?.():undefined;
   if(projectId!==undefined&&!UUID.test(projectId))throw Error('invalid-project');
   const args=[cid||'--new'];
   if(projectId)args.push(projectId);
   if(cid&&allowHistory)args.push('--history');
   const {observedAt}=await this.call('navigate.py',args);
   if(!Number.isSafeInteger(observedAt)||observedAt<=0||observedAt>Date.now())throw Error('navigation-result-unknown');
   return {observedAt};
  }finally{this.navigationInProgress=false;}
 }
 async observe():Promise<any>{try{const r=await this.call('observe.py');return {ok:true,...(typeof r.foreground==='boolean'?{foreground:r.foreground}:{}),...(UUID.test(r.cid??'')?{cid:r.cid}:{}),...(['waiting','error'].includes(r.state)?{state:r.state}:{}),source:'visible-ui'};}catch{return {ok:false,code:'visible-ui-unavailable'};}}
}

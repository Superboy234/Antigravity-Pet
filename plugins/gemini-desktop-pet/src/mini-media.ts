// Attachments of the quick chat. The bridge holds each file until the window it was added in lets go of it.
import type {BrowserWindow} from 'electron';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {capabilities,request,type FileTransferSource} from './bridge';

export interface MiniMediaHost {
 /** Whether this window is still the open quick chat. */
 current(owner:BrowserWindow):boolean;
 /** Counts reconnects. Everything attached before one is gone. */
 generation():number;
 connected():boolean;
}
export class MiniMedia {
 private readonly media=new WeakMap<BrowserWindow,Set<string>>();
 constructor(private readonly host:MiniMediaHost){}
 open(owner:BrowserWindow){this.media.set(owner,new Set());}
 /** The connection that held them is gone, so there is nothing left to release. */
 forget(owner:BrowserWindow){this.media.get(owner)?.clear();}
 release(owner:BrowserWindow,ids?:unknown){
  const owned=this.media.get(owner);
  if(!owned)return;
  const released=ids===undefined?[...owned]:Array.isArray(ids)?ids.filter(id=>owned.has(id)):[];
  for(const id of released)owned.delete(id);
  if(released.length&&this.host.connected())void request('context.release',{ids:released});
 }
 async attach(owner:BrowserWindow,kind:'file'|'folder',file:string,source?:FileTransferSource){
  const generation=this.host.generation();
  const reply=await request('context.attach',{kind,path:file,source});
  if(generation!==this.host.generation())return {code:'attachment-reconnect'};
  if(reply.status!=='confirmed')return {code:reply.code};
  if(kind==='file'&&typeof reply.value?.id==='string'){
   if(!this.host.current(owner)){
    void request('context.release',{ids:[reply.value.id]});
    return {code:'attachment-unavailable'};
   }
   this.media.get(owner)?.add(reply.value.id);
  }
  return {item:reply.value};
 }
 async transfer(owner:BrowserWindow,value:{source?:FileTransferSource;path?:unknown;name?:unknown;mimeType?:unknown;bytes?:unknown}){
  const {fileExtensions,fileTransfers}=capabilities();
  const source=value?.source;
  if(!source||!fileTransfers.includes(source))return {code:'file-transfer-unverified'};
  if(!fileExtensions.length)return {code:'media-type-unverified'};
  const attach=(file:string)=>{
   if(!this.host.current(owner))return {code:'attachment-unavailable'};
   return this.attach(owner,'file',file,source);
  };
  if(typeof value.path==='string')return attach(value.path);
  if(!(value.bytes instanceof Uint8Array)||!value.bytes.length||value.bytes.length>20*1024*1024)
   return {code:'file-too-large'};
  const name=typeof value.name==='string'?path.basename(value.name):'';
  const imageExtension=value.mimeType==='image/png'?'png':value.mimeType==='image/jpeg'?'jpeg':value.mimeType==='image/webp'?'webp':'';
  const extension=path.extname(name).slice(1).toLowerCase()||imageExtension;
  if(!fileExtensions.includes(extension))return {code:'media-type-unverified'};
  const stem=path.basename(name,path.extname(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100);
  const scratch=await fs.promises.mkdtemp(path.join(os.tmpdir(),'agy-paste-'));
  const file=path.join(scratch,'clipboard'+(stem?'-'+stem:'')+'.'+extension);
  try{
   await fs.promises.writeFile(file,value.bytes,{flag:'wx',mode:0o600});
   return await attach(file);
  }finally{
   await fs.promises.unlink(file).catch(()=>{});
   await fs.promises.rmdir(scratch).catch(()=>{});
  }
 }
}

// Windows toasts for new notices, held back while the user may already be looking at the conversation.
import {Notification} from 'electron';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {noticeDestination,noticeTitle,toastExpired,type Notice,type PetState} from './core';
import type {ForegroundTracker} from './foreground';
import {read} from './io';
import {windowsNoticeXml} from './navigation';

export interface SystemNoticeHost {
 state():PetState;
 foreground:ForegroundTracker;
 open(notice:Notice):Promise<void>;
 setHealth(source:string,ok:boolean,code:string):void;
}
export class SystemNotices {
 private readonly pending=new Map<string,NodeJS.Timeout>();
 private closed=false;
 constructor(private readonly host:SystemNoticeHost){}
 queue(notice:Notice){
  const state=this.host.state();
  if(!state.settings.systemNotifications||!Notification.isSupported()||toastExpired(state,notice))return;
  if((this.host.foreground.confirmedAt()??0)>=notice.at){this.show(notice.id);return;}
  // Give the next foreground sample time to acknowledge a card before showing a toast.
  this.pending.set(notice.id,setTimeout(()=>this.show(notice.id),4500).unref());
 }
 /** A foreground sample arrived: whatever it covers needs no further wait. */
 foregroundSampled(){
  const confirmedAt=this.host.foreground.confirmedAt();
  if(confirmedAt===undefined)return;
  for(const notice of this.host.state().notices)if(notice.at<=confirmedAt&&this.pending.has(notice.id))this.show(notice.id);
 }
 close(){
  this.closed=true;
  for(const timer of this.pending.values())clearTimeout(timer);
  this.pending.clear();
 }
 private show(id:string){
  clearTimeout(this.pending.get(id));this.pending.delete(id);
  const {foreground,setHealth}=this.host,state=this.host.state();
  const notice=state.notices.find(n=>n.id===id);
  if(this.closed||!notice||!state.settings.notifications||!state.settings.systemNotifications||!state.settings.notificationTypes.includes(notice.kind))return;
  if(notice.kind==='waiting'&&toastExpired(state,notice))return;
  const target=noticeDestination(notice);
  if((foreground.confirmedAt()??0)>=notice.at&&foreground.current()===target)return;
  const body=notice.kind==='waiting'?'有工作需要你處理':notice.kind==='error'?'有工作發生錯誤':'有工作已完成';
  const title=(target!==notice.cid?noticeTitle(state,notice):undefined)??'Gemini 工作通知';
  let toastXml:string|undefined;
  if(process.platform==='win32'&&!process.env.GEMINI_PET_TEST){
   const configRoot=path.join(os.homedir(),'.gemini','config'),links='local-conversation-links';
   const settings=read<any>(path.join(configRoot,'config.json'),{});
   if(settings?.plugins?.[links]?.enabled!==false&&settings?.sidecars?.[links+'/broker']?.enabled!==false&&
     fs.existsSync(path.join(configRoot,'plugins',links,'plugin.json')))toastXml=windowsNoticeXml(target,title,body);
  }
  const toast=new Notification({title,body,silent:true,...(toastXml?{toastXml}:{})});
  toast.on('failed',()=>setHealth('notifications',false,'windows-notification-unavailable'));
  if(!toastXml)toast.on('click',()=>{if(!this.closed)void this.host.open(notice).catch(()=>setHealth('navigation',false,'open-failed'));});
  toast.show();
 }
}

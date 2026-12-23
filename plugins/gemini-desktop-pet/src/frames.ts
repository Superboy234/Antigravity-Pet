import {noticeDestination,type PetState} from './core';

export interface FrameScope<R> {
 activity:boolean;mini:boolean;badgeOnly:boolean;
 miniTarget?:string;miniDraft?:string;bubble?:string;companion?:R;
}
/** Notices, conversation titles, receipts, companion history and pending questions
 * remain scoped to their own window. Only common presentation data is shared. */
export function windowFrame<C extends object,A,L,T,R>(state:PetState,
 frame:{common:C;activity:A;activities:L[];activityIndex:number;actionRequest?:string;receipt:T},scope:FrameScope<R>){
 const {activity,mini,badgeOnly,miniTarget:cid}=scope;
 const notices=activity&&!badgeOnly?state.notices:[];
 const relevant=activity?new Set(notices.flatMap(n=>[n.cid,noticeDestination(n)])):new Set(mini&&cid?[cid]:[]);
 const conversations=Object.fromEntries([...relevant].flatMap(id=>{const c=state.conversations[id];return c?[[id,{title:c.title,state:c.state}]]:[];}));
 const settings={...state.settings,compactBar:state.settings.mini};
 return {...frame.common,
  companion:scope.companion,companionBubble:activity?scope.bubble:undefined,
  ...(badgeOnly?{noticeCount:state.notices.length}:{}),
  state:{settings,conversations,notices},
  activity:activity?frame.activity:undefined,
  activities:activity?frame.activities:[],
  activityIndex:activity?frame.activityIndex:0,
  actionRequest:activity?frame.actionRequest:undefined,
  receipt:mini?frame.receipt:undefined,
  ...(mini&&scope.miniDraft!==undefined?{miniDraft:scope.miniDraft}:{}),
 };
}

export type FrameRole='overlay'|'card'|'settings'|'companion'|'mini';
/** Values that stay the same between broadcasts. Each window gets only the large ones its view reads. */
export function windowConstants<C,L,B extends object>(role:FrameRole,{character,characters,avatarDataUri,...build}:{character:C;characters:L[];avatarDataUri:string}&B){
 return {...build,
  ...(role==='overlay'||role==='settings'?{character}:{}),
  ...(role==='settings'?{characters}:{}),
  ...(role==='settings'||role==='companion'?{avatarDataUri}:{}),
 };
}
type Health=Record<string,{ok:boolean;at:number;code:string}>;
interface Sent {constants:Record<string,unknown>;revision:number;key?:string;}
function sameConstants(a:Record<string,unknown>,b:Record<string,unknown>){
 const keys=Object.keys(b);
 return keys.length===Object.keys(a).length&&keys.every(k=>a[k]===b[k]||Array.isArray(a[k])&&JSON.stringify(a[k])===JSON.stringify(b[k]));
}
/** Sends constants once per document and skips a frame equal to the last one. The preload merges the two and
 * ignores a frame whose constants it never received, so callers must forget() a target when its document has loaded. */
export class FrameSender<T extends object>{
 private sent=new WeakMap<T,Sent>();private revision=0;
 constructor(private send:(target:T,channel:string,...args:unknown[])=>void){}
 deliver(target:T,constants:Record<string,unknown>,frame:{health:Health;[key:string]:unknown},healthTimes=false){
  let last=this.sent.get(target);
  if(!last||!sameConstants(last.constants,constants)){
   last={constants,revision:++this.revision};
   this.send(target,'pet:constants',last);
   this.sent.set(target,last);
  }
  const {health,...rest}=frame;
  const key=JSON.stringify([rest,healthTimes?health:Object.entries(health).map(([source,{ok,code}])=>[source,ok,code])]);
  if(key===last.key)return false;
  this.send(target,'pet:state',frame,last.revision);
  last.key=key;
  return true;
 }
 /** The renderer now holds something other than the last frame, such as a newer layout or a snapshot reply. */
 invalidate(target:T){const last=this.sent.get(target);if(last)last.key=undefined;}
 forget(target:T){this.sent.delete(target);}
}

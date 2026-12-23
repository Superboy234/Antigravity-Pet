import {request} from './bridge';
import {UUID} from './core';
export async function foreground(){const r=await request('navigation.foreground');if(r.status!=='confirmed')throw Error('尚未確認 Antigravity 已到前景（'+r.code+'）');}

// One 2.5 s sampling period plus delivery. Longer would hide notices after the user has already switched away.
const observationLifetimeMs=3500;
export class ForegroundTracker {
 private at=0;
 private cid?:string;
 private confirmed=false;
 accept(value:unknown,now=Date.now()){
  const observation=value as {observedAt?:number;ok?:boolean;foreground?:boolean;cid?:string}|null;
  const at=observation?.observedAt;
  if(typeof at!=='number'||!Number.isSafeInteger(at)||at<=this.at||at>now||now-at>=observationLifetimeMs)return;
  this.at=at;
  const cid=observation?.cid;
  this.cid=observation?.ok===true&&observation.foreground===true&&typeof cid==='string'&&UUID.test(cid)?cid:undefined;
  this.confirmed=observation?.ok===true&&(observation.foreground===false||this.cid!==undefined);
  if(this.cid)return {cid:this.cid,at};
 }
 current(now=Date.now()){return now>=this.at&&now-this.at<observationLifetimeMs?this.cid:undefined;}
 confirmedAt(now=Date.now()){return this.confirmed&&now>=this.at&&now-this.at<observationLifetimeMs?this.at:undefined;}
 reset(){this.at=0;this.cid=undefined;this.confirmed=false;}
}

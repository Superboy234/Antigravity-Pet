import type {NativeActivityObservation,PetState} from './core';
const BATCH=32,LIVE_SLOTS=24,STALE_SLOTS=4,STALE_MS=60000,STALE_AGE_MS=86400000;
export interface ObservedIds {live:string[];rest:string[];stale:string[];}
/** Live rows are read every round. Unknown rows older than a day are mostly gone from the App, so they only get a slow lane. */
export function observedIds(s:PetState,questions:ReadonlyMap<string,unknown>,unresolved:string[],now=Date.now()):ObservedIds{
 const ids:ObservedIds={live:[],rest:[],stale:[]};
 for(const c of Object.values(s.conversations).filter(c=>!s.settings.excluded.includes(c.cid)).sort((a,b)=>b.at-a.at)){
  if(['thinking','working','waiting'].includes(c.state)||c.source==='native-summary'&&now-c.at<30000||c.state==='unknown'&&questions.has(c.cid))ids.live.push(c.cid);
  else if(c.state==='unknown')(now-c.at<STALE_AGE_MS?ids.rest:ids.stale).push(c.cid);
 }
 ids.rest.push(...unresolved);
 return ids;
}
/** A bounded read-only observer; each reconnect invalidates outstanding reads. */
export class NativeObserver {
 private timer?:NodeJS.Timeout;private busy=false;private stopped=false;private revision=0;
 private next={live:0,rest:0};private refreshOnRelease=false;
 // Stale ids already read since the last reset, least recent first.
 private checked=new Set<string>();private staleAt=0;
 constructor(private options:{enabled:()=>boolean;known:()=>string[]|ObservedIds;read:(cids:string[])=>Promise<{status:string;value?:NativeActivityObservation[]}>;accept:(items:NativeActivityObservation[],requested:string[])=>void;health:(ok:boolean)=>void;intervalMs?:number;now?:()=>number}){}
 private now(){return (this.options.now??(()=>performance.now()))();}
 start(){if(this.timer||this.stopped)return;this.timer=setInterval(()=>void this.refresh(),this.options.intervalMs??5000);this.timer.unref();}
 reset(){this.revision++;this.checked.clear();if(!this.options.enabled()){this.options.health(false);return;}if(this.busy)this.refreshOnRelease=true;else void this.refresh();}
 private take(group:'live'|'rest',ids:string[],limit:number){
  const start=ids.length?this.next[group]%ids.length:0;
  this.next[group]=ids.length<=limit?0:(start+limit)%ids.length;
  return [...ids.slice(start),...ids.slice(0,start)].slice(0,limit);
 }
 /** Ids not read since the last reset are due at once, the others one batch a minute. */
 private dueStale(ids:string[]){
  const present=new Set(ids);
  for(const cid of this.checked)if(!present.has(cid))this.checked.delete(cid);
  const unread=ids.filter(cid=>!this.checked.has(cid));
  return unread.length?unread:this.now()>=this.staleAt?[...this.checked]:[];
 }
 private select(){
  const known=this.options.known(),groups=Array.isArray(known)?{live:[],rest:known,stale:[]}:known;
  const live=[...new Set(groups.live)],rest=[...new Set(groups.rest)].filter(cid=>!live.includes(cid));
  const taken=new Set([...live,...rest]),due=this.dueStale([...new Set(groups.stale)].filter(cid=>!taken.has(cid)));
  const cids=this.take('live',live,Math.max(LIVE_SLOTS,BATCH-rest.length-due.length));
  cids.push(...this.take('rest',rest,BATCH-cids.length-Math.min(STALE_SLOTS,due.length)));
  const stale=due.slice(0,BATCH-cids.length);
  return {cids:[...cids,...stale],stale};
 }
 async refresh(){
  if(this.stopped||this.busy||!this.options.enabled())return;
  const {cids,stale}=this.select();if(!cids.length)return;
  const revision=this.revision;this.busy=true;
  try{
   const response=await this.options.read(cids);if(this.stopped||revision!==this.revision)return;if(response.status!=='confirmed'||!Array.isArray(response.value))throw Error('unavailable');
   if(stale.length){for(const cid of stale){this.checked.delete(cid);this.checked.add(cid);}this.staleAt=this.now()+STALE_MS;}
   const requested=new Set(cids);this.options.accept(response.value.filter(e=>e&&requested.has(e.cid)),cids);this.options.health(true);
  }
  catch{if(!this.stopped&&revision===this.revision)this.options.health(false);}
  finally{this.busy=false;if(this.refreshOnRelease){this.refreshOnRelease=false;void this.refresh();}}
 }
 close(){this.stopped=true;this.revision++;clearInterval(this.timer);}
}

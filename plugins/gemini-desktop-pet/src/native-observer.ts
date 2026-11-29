import type {NativeActivityObservation} from './core';
/** A bounded read-only observer; each reconnect invalidates outstanding reads. */
export class NativeObserver {
 private timer?:NodeJS.Timeout;private busy=false;private stopped=false;private revision=0;
 private next=0;private refreshOnRelease=false;
 constructor(private options:{enabled:()=>boolean;known:()=>string[];read:(cids:string[])=>Promise<{status:string;value?:NativeActivityObservation[]}>;accept:(items:NativeActivityObservation[],requested:string[])=>void;health:(ok:boolean)=>void;intervalMs?:number}){}
 start(){if(this.timer||this.stopped)return;this.timer=setInterval(()=>void this.refresh(),this.options.intervalMs??5000);this.timer.unref();}
 reset(){this.revision++;if(!this.options.enabled()){this.options.health(false);return;}if(this.busy)this.refreshOnRelease=true;else void this.refresh();}
 async refresh(){
  if(this.stopped||this.busy||!this.options.enabled())return;
  const known=[...new Set(this.options.known())];if(!known.length)return;
  const start=this.next%known.length;
  const cids=[...known.slice(start),...known.slice(0,start)].slice(0,32);
  this.next=known.length<=32?0:(start+32)%known.length;
  const revision=this.revision;this.busy=true;
  try{const response=await this.options.read(cids);if(this.stopped||revision!==this.revision)return;if(response.status!=='confirmed'||!Array.isArray(response.value))throw Error('unavailable');const requested=new Set(cids);this.options.accept(response.value.filter(e=>e&&requested.has(e.cid)),cids);this.options.health(true);}
  catch{if(!this.stopped&&revision===this.revision)this.options.health(false);}
  finally{this.busy=false;if(this.refreshOnRelease){this.refreshOnRelease=false;void this.refresh();}}
 }
 close(){this.stopped=true;this.revision++;clearInterval(this.timer);}
}

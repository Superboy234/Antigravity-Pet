import {EventEmitter} from 'node:events';
import type {BridgeClient} from './client';
import type {ActivityEvent,BridgeEvent,Capabilities,EventSnapshot} from './protocol';

/** Shared read-only subscription/recovery. Never replays a mutation request. */
export class BridgeSession extends EventEmitter {
 capabilities?:Capabilities;
 private started=false;private stopped=false;private syncing=false;private refreshing=false;
 private ready=false;private revision=0;private cursor=0;private instanceId?:string;
 private buffered:BridgeEvent[]=[];private retry?:NodeJS.Timeout;private refresh?:NodeJS.Timeout;private healthDirty=false;
 constructor(private client:BridgeClient,private options:{retryMs?:number;refreshMs?:number;readTimeoutMs?:number}={}){super();}
 get connected(){return this.ready&&this.client.connected;}
 private event=(e:BridgeEvent)=>{if(this.stopped)return;if(this.syncing){if(this.buffered.length>=1000){this.lose();return;}this.buffered.push(e);return;}if(!this.ready)return;this.deliver(e);};
 private disconnected=()=>{if(!this.stopped)this.lose(false);};
 start(){if(this.started||this.stopped)return;this.started=true;this.client.on('event',this.event);this.client.on('disconnect',this.disconnected);this.refresh=setInterval(()=>void this.refreshCapabilities(),this.options.refreshMs??15000);this.refresh.unref();void this.connect();}
 private status(value:boolean){this.ready=value;this.emit('status',value);}
 private schedule(){if(this.stopped||this.retry)return;this.retry=setTimeout(()=>{this.retry=undefined;void this.connect();},this.options.retryMs??3000);this.retry.unref();}
 private lose(close=true){this.revision++;this.capabilities=undefined;this.status(false);if(close)this.client.close();this.schedule();}
 private async read<T>(op:'capabilities'|'events.subscribe',params?:unknown){const r=await this.client.request<T>(op,params,undefined,this.options.readTimeoutMs??5000);if(r.status!=='confirmed'||!r.value)throw Error('subscription-unavailable');return r.value;}
 private async connect(){
  if(this.stopped||this.ready)return;if(this.syncing){this.schedule();return;}
  this.syncing=true;this.buffered=[];this.healthDirty=false;const revision=this.revision;
  try{
   const cap=await this.read<Capabilities>('capabilities');
   if(this.stopped||revision!==this.revision)return;
   const snapshot=await this.read<EventSnapshot>('events.subscribe',{after:this.cursor,...(this.instanceId?{instanceId:this.instanceId}:{})});
   if(this.stopped||revision!==this.revision)return;
   if(!Number.isSafeInteger(snapshot.sequence)||snapshot.sequence<0||!Array.isArray(snapshot.events)||
    snapshot.instanceId!==undefined&&(typeof snapshot.instanceId!=='string'||!snapshot.instanceId))throw Error('invalid-event-snapshot');
   const restarted=!!this.instanceId&&snapshot.instanceId!==this.instanceId||snapshot.sequence<this.cursor;
   const lost=snapshot.gap||restarted;
   const valid=(e:BridgeEvent)=>e?.apiVersion===1&&Number.isSafeInteger(e.sequence)&&e.sequence>0&&
    ['activity','foreground','health'].includes(e.kind)&&(!e.instanceId||!snapshot.instanceId||e.instanceId===snapshot.instanceId);
   if(snapshot.events.some(e=>!valid(e)||e.sequence>snapshot.sequence))throw Error('invalid-event-snapshot');
   const historical=[...snapshot.events].sort((a,b)=>a.sequence-b.sequence);
   if(historical.some((e,i)=>i>0&&e.sequence!==historical[i-1].sequence+1))throw Error('invalid-event-snapshot');
   const before=lost?(historical[0]?.sequence??snapshot.sequence+1)-1:this.cursor;
   if((historical[0]?.sequence??snapshot.sequence+1)>before+1||
    (historical.at(-1)?.sequence??before)!==snapshot.sequence)throw Error('incomplete-event-snapshot');
   if(lost||snapshot.currentTruncated){this.emit('gap');this.status(false);}
   if(this.stopped||revision!==this.revision)return;
   this.cursor=before;
   this.instanceId=snapshot.instanceId;
   for(const event of historical){this.deliver(event);if(this.stopped||revision!==this.revision)return;}
   // Snapshot state belongs to its sequence. Reconcile it before applying
   // newer buffered updates so it cannot resurrect stale state.
   if(Array.isArray(snapshot.current))this.emit('reconcile',snapshot.current as ActivityEvent[]);
   this.emit('health',snapshot.health);
   const pending=this.buffered.sort((a,b)=>a.sequence-b.sequence);this.buffered=[];
   for(const event of pending){if(!valid(event))throw Error('invalid-buffered-event');this.deliver(event);if(this.stopped||revision!==this.revision)return;}
   if(this.stopped||revision!==this.revision)return;
   this.capabilities=cap;this.status(true);
  }catch{if(!this.stopped&&revision===this.revision)this.lose();}
  finally{
   this.syncing=false;this.buffered=[];
   if(!this.stopped&&!this.ready)this.schedule();
   else if(this.healthDirty)void this.refreshCapabilities();
  }
 }
 private deliver(e:BridgeEvent){
  if(this.instanceId&&e.instanceId&&e.instanceId!==this.instanceId){this.lose();return;}
  if(e.sequence<=this.cursor)return;
  if(e.sequence>this.cursor+1){this.emit('gap');this.lose();return;}
  this.cursor=e.sequence;this.emit('event',e);
  if(e.kind==='health'){this.healthDirty=true;void this.refreshCapabilities();}
 }
 private async refreshCapabilities(){
  if(this.stopped||!this.ready||this.refreshing||this.syncing)return;
  this.refreshing=true;this.healthDirty=false;const revision=this.revision;
  try{const cap=await this.read<Capabilities>('capabilities');if(this.stopped||revision!==this.revision)return;const changed=JSON.stringify(cap)!==JSON.stringify(this.capabilities);this.capabilities=cap;if(changed)this.status(true);}
  catch{if(!this.stopped&&revision===this.revision)this.lose();}
  finally{this.refreshing=false;if(this.healthDirty)void this.refreshCapabilities();}
 }
 close(){if(this.stopped)return;this.stopped=true;clearTimeout(this.retry);clearInterval(this.refresh);this.client.off('event',this.event);this.client.off('disconnect',this.disconnected);this.client.close();this.capabilities=undefined;this.ready=false;}
}

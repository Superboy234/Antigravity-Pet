import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {EventEmitter} from 'node:events';import {randomUUID} from 'node:crypto';import {ActivityEvent,BridgeEvent,UUID,Health} from './protocol';import {atomicText,diagnostic} from './storage';
import {safeEvent} from './hook-event';export {safeEvent,hookEvent,spool} from './hook-event';
type Boundary={step?:number;at?:number};
type PublicTurn={answer?:string;terminalErrorAt?:number;boundary?:Boundary};
export function publicTurnFromLog(text:string):PublicTurn{
 let inputStep=-1,inputPosition=-1,position=0,incompleteTail=false;const answers:Array<{step?:number;position:number;content:string}>=[];
 let userBoundary=false,ordered=true,lastStep=-1,terminalErrorAt:number|undefined,boundary:Boundary|undefined;
 for(const line of text.split('\n')){position++;if(!line.trim())continue;try{const x=JSON.parse(line),step=Number.isSafeInteger(x.step_index)&&x.step_index>=0?x.step_index:undefined;incompleteTail=false;
  // Only the input boundary metadata is used. Input content is never selected.
  if(['USER_INPUT','USER_MESSAGE','SYSTEM_MESSAGE'].includes(x.type)){
   if(step===undefined||step>=inputStep){
    inputPosition=position;if(step!==undefined)inputStep=step;
    const at=typeof x.created_at==='string'?Date.parse(x.created_at):NaN;
    boundary={step,at:Number.isFinite(at)?at:undefined};
   }
  }
  else if(x.type==='PLANNER_RESPONSE'&&typeof x.content==='string'&&x.content.trim())answers.push({step,position,content:x.content.slice(0,32000)});
  terminalErrorAt=undefined;
  const forward=step!==undefined&&step>lastStep;
  if(x.type==='USER_INPUT'||x.type==='USER_MESSAGE'){
   userBoundary=true;ordered=forward;
  }else{
   ordered=ordered&&forward;
   if(userBoundary&&ordered&&x.type==='ERROR_MESSAGE'&&x.status==='DONE'&&x.source==='SYSTEM_SDK'&&typeof x.created_at==='string'){
    const at=Date.parse(x.created_at);
    if(Number.isFinite(at))terminalErrorAt=at;
   }
  }
  if(step!==undefined)lastStep=Math.max(lastStep,step);
 }catch{incompleteTail=true;ordered=false;}}
 if(incompleteTail||!boundary)return {};
 let answer:string|undefined,answerStep=inputStep;
 for(const candidate of answers){
  if(candidate.position<=inputPosition)continue;
  if(candidate.step===undefined){if(answerStep>=0)continue;}
  else if(candidate.step<=inputStep||candidate.step<answerStep)continue;
  answer=candidate.content;
  if(candidate.step!==undefined)answerStep=candidate.step;
 }
 return {answer,terminalErrorAt,boundary};
}
export function publicAnswerFromLog(text:string):string|undefined{return publicTurnFromLog(text).answer;}
const TURN_TAIL_BYTES=256*1024;
const MAX_TURN_BYTES=4*1024*1024;
const INPUT_MARKERS=['"USER_INPUT"','"USER_MESSAGE"','"SYSTEM_MESSAGE"'];
export function createTurnReader(root?:string){
 // Keyed by the stat taken before the read, so a concurrent append only causes one more read.
 const cache=new Map<string,{size:number;mtimeMs:number;deep:boolean;turn:PublicTurn}>();
 return (cid:string,fresh=false,deep=false):PublicTurn=>{
  if(!UUID.test(cid))return {};
  const file=path.join(root??path.join(os.homedir(),'.gemini/antigravity/brain'),cid,'.system_generated/logs/transcript.jsonl');
  const cached=cache.get(file);cache.delete(file);
  let fd:number|undefined;
  try{
   const {size,mtimeMs}=fs.statSync(file);
   if(!fresh&&cached?.size===size&&cached.mtimeMs===mtimeMs&&(!deep||cached.deep||cached.turn.boundary)){cache.set(file,cached);return cached.turn;}
   fd=fs.openSync(file,'r');
   const end=fs.fstatSync(fd).size;let turn:PublicTurn={};
   for(let span=TURN_TAIL_BYTES;;span*=2){
    const start=Math.max(0,end-span),buf=Buffer.alloc(end-start);fs.readSync(fd,buf,0,buf.length,start);
    if(INPUT_MARKERS.some(marker=>buf.includes(marker))){
     let text=buf.toString('utf8');if(start)text=text.slice(text.indexOf('\n')+1);
     turn=publicTurnFromLog(text);
    }
    if(turn.boundary||!deep||!start||span>=MAX_TURN_BYTES)break;
   }
   cache.set(file,{size,mtimeMs,deep,turn});
   if(cache.size>MAX_CURRENT_CIDS)cache.delete(cache.keys().next().value!);
   return turn;
  }catch{return {};}finally{if(fd!==undefined)fs.closeSync(fd);}
 };
}
const publicTurn=createTurnReader();
export function publicAnswer(cid:string):string|undefined{return publicTurn(cid).answer;}
function hookState(e:ActivityEvent){
 if(e.error)return 'error';
 if(e.event==='Stop')return e.fullyIdle?'done':'working';
 if(e.event==='PreToolUse')return /ask_question|ask_user|request_user/i.test(e.tool??'')?'waiting':'working';
 return 'thinking';
}
const MAX_CURRENT_CIDS=256;
const MAX_RECOVERY_EVENTS=2048;
const MAX_CHECKPOINT_BYTES=4*1024*1024;
const MAX_RING_EVENTS=1000;
const MAX_RING_HEARTBEATS=1000;
const MAX_RING_BYTES=1024*1024;
const SNAPSHOT_EVENT_BYTES=384*1024;
const SNAPSHOT_CURRENT_BYTES=512*1024;
const MAX_INBOX_BYTES=64*1024;
const INBOX_BATCH=200;
const STALE_HOOK_MS=600000;
const HOOK_ORDER=['SessionStart','PreInvocation','PreToolUse','PostToolUse','PostInvocation','Stop'];
type Active={at:number;state:string;answer?:string;hook?:ActivityEvent;visible?:ActivityEvent;boundary?:Boundary;blockedBoundary?:Boundary;turnStartedAt?:number};
type RingEntry={event:BridgeEvent;bytes:number};
const terminal=(e:ActivityEvent)=>e.event==='Stop'&&(e.fullyIdle===true||e.error===true);
function sameBoundary(a:Boundary|undefined,b:Boundary|undefined){
 return !!a&&!!b&&a.step===b.step&&a.at===b.at;
}
function currentTurn(c:Active,turn:PublicTurn){
 return !turn.boundary||!sameBoundary(turn.boundary,c.blockedBoundary)&&
  (turn.boundary.at===undefined||c.turnStartedAt===undefined||turn.boundary.at+999>=c.turnStartedAt);
}
function recoveredHook(raw:unknown):ActivityEvent|undefined{
 const e=safeEvent(raw);
 if(e?.source!=='hook')return;
 const {public:_,title:__,...metadata}=e;
 const lateTerminal=terminal(metadata)&&(raw as ActivityEvent).lateTerminal===true;
 return {...metadata,...(e.turnStarted&&!e.publicReset?{publicReset:true}:{}),...(lateTerminal?{lateTerminal:true}:{})};
}
function parseCheckpoint(text:string):{pruned:boolean;events:unknown[];current:unknown[]}|undefined{
 let checkpoint:any;try{checkpoint=JSON.parse(text);}catch{return;}
 if(checkpoint?.version!==1||typeof checkpoint.pruned!=='boolean'||!Array.isArray(checkpoint.events)||checkpoint.events.length>MAX_RECOVERY_EVENTS)return;
 const current=Array.isArray(checkpoint.current)?checkpoint.current:[];
 return current.length>MAX_CURRENT_CIDS?undefined:{pruned:checkpoint.pruned,events:checkpoint.events,current};
}
function compareHooks(a:ActivityEvent,b:ActivityEvent){
 return a.at-b.at||HOOK_ORDER.indexOf(a.event)-HOOK_ORDER.indexOf(b.event)||Number(terminal(a))-Number(terminal(b));
}
export class EventHub extends EventEmitter {
 readonly instanceId=randomUUID();
 private sequence=0;
 private ring:RingEntry[]=[];
 private ringBytes=0;
 private heartbeats=0;
 private seen=new Set<string>();
 private active=new Map<string,Active>();
 // Conversations whose on-screen error label was already reported.
 private errorLabels=new Set<string>();
 private recoveredEvents:ActivityEvent[]=[];
 private backlog:Array<{file:string;stat:fs.Stats}>=[];
 private historyPruned=false;
 private loaded=false;
 private draining=false;
 private stopped=false;
 private watcher?:fs.FSWatcher;
 private poll?:NodeJS.Timeout;
 private queued?:NodeJS.Timeout;
 health:Health={sources:{}};
 constructor(private data:string,private readTurn=publicTurn){super();}

 setHealth(source:string,ok:boolean,code:string){
  const old=this.health.sources[source];
  this.health={sources:{...this.health.sources,[source]:{ok,at:Date.now(),code}}};
  if(old?.ok!==ok||old?.code!==code){
   try{diagnostic(this.data,source,code);}catch{/* Logging cannot interrupt source recovery. */}
   this.publish('health',this.health);
  }
 }
 private record(kind:BridgeEvent['kind'],value:unknown,at=Date.now()){
  const event:BridgeEvent={apiVersion:1,instanceId:this.instanceId,sequence:++this.sequence,kind,at,value};
  const bytes=Buffer.byteLength(JSON.stringify(event));
  this.ring.push({event,bytes});
  // Heartbeats have their own limit so they cannot evict activity.
  if(kind==='foreground'){
   if(++this.heartbeats>MAX_RING_HEARTBEATS){this.evict(true);this.heartbeats--;}
   return event;
  }
  this.ringBytes+=bytes;
  while(this.ring.length-this.heartbeats>MAX_RING_EVENTS||this.ringBytes>MAX_RING_BYTES)this.ringBytes-=this.evict(false).bytes;
  return event;
 }
 private evict(heartbeat:boolean){
  return this.ring.splice(this.ring.findIndex(r=>(r.event.kind==='foreground')===heartbeat),1)[0];
 }
 publish(kind:BridgeEvent['kind'],value:unknown){this.emit('event',this.record(kind,value));}

 private remember(e:ActivityEvent){
  this.seen.add(e.id);
  if(this.seen.size>MAX_RECOVERY_EVENTS*2)this.seen.delete(this.seen.values().next().value!);
 }
 private update(cid:string,c:Active){
  this.active.delete(cid);this.active.set(cid,c);
  if(this.active.size>MAX_CURRENT_CIDS)this.active.delete(this.active.keys().next().value!);
 }
 private get checkpoint(){return path.join(this.data,'activity-checkpoint.json');}
 private restore(){
  if(this.loaded)return;
  let text:string|undefined;
  try{if(fs.statSync(this.checkpoint).size<=MAX_CHECKPOINT_BYTES)text=fs.readFileSync(this.checkpoint,'utf8');}
  catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   this.loaded=true;return;
  }
  const checkpoint=text===undefined?undefined:parseCheckpoint(text);
  if(!checkpoint){
   // Only unusable content is set aside. A failed read or rename throws and is retried.
   fs.renameSync(this.checkpoint,this.checkpoint+'.bad');
   this.historyPruned=true;this.loaded=true;
   this.setHealth('inbox',false,'checkpoint-reset');
   return;
  }
  // Never mark a recovered, nonterminal Hook as current native activity.
  for(const raw of checkpoint.current){
   const e=recoveredHook(raw);
   if(!e||e.lateTerminal){this.historyPruned=true;continue;}
   this.update(e.cid,{at:e.at,state:'unknown',hook:{...e,recovered:true}});
  }
  for(const raw of checkpoint.events){
   const metadata=recoveredHook(raw);
   if(!metadata||this.seen.has(metadata.id)){this.historyPruned=true;continue;}
   const e={...metadata,recovered:true};
   this.recoveredEvents.push(metadata);this.remember(e);
   const prev=this.active.get(e.cid);
   if(!e.lateTerminal&&(!prev||e.at>=prev.at))this.update(e.cid,{at:e.at,state:'unknown',hook:e});
   this.record('activity',e,e.at);
  }
  this.historyPruned||=checkpoint.pruned;
  this.loaded=true;
 }
 private persist(hooks:ActivityEvent[],updated:Map<string,Active>){
  if(!hooks.length)return;
  const combined=[...this.recoveredEvents,...hooks.map(e=>recoveredHook(e)!)];
  const events=combined.slice(-MAX_RECOVERY_EVENTS);
  const current=new Map(this.active);
  for(const [cid,c] of updated){current.delete(cid);current.set(cid,c);}
  const retained=[...current.values()].slice(-MAX_CURRENT_CIDS).flatMap(c=>{
   const hook=recoveredHook(c.hook);return hook?[hook]:[];
  });
  let pruned=this.historyPruned||combined.length>events.length||current.size>MAX_CURRENT_CIDS;
  // Replace one bounded checkpoint atomically before publishing the events
  // or removing their inbox files. Public answer text stays in memory.
  const serialize=()=>JSON.stringify({version:1,pruned,events,current:retained});
  let text=serialize();
  while(Buffer.byteLength(text)>MAX_CHECKPOINT_BYTES){
   pruned=true;
   const older=events.length-hooks.length;
   // Never drop an event in this inbox batch before acknowledging its file.
   if(older<=0)throw Error('checkpoint-too-large');
   events.splice(0,Math.min(older,Math.max(1,Math.floor(events.length/8))));
   text=serialize();
  }
  atomicText(this.checkpoint,text);
  this.recoveredEvents=events;this.historyPruned=pruned;
 }
 private prepareHook(e:ActivityEvent,previous:Active|undefined,read:Set<string>):Active|undefined{
  if(previous&&(e.at<previous.at||e.at===previous.at&&previous.hook&&compareHooks(e,previous.hook)<0)){
   // Retain a delayed authoritative terminal event for history and notices.
   // It cannot roll a newer invocation back to done/error.
   if(terminal(e)){e.lateTerminal=true;return previous;}
   return;
  }
  const c={...(previous??{at:0,state:'unknown'})};
  if(e.event==='PreInvocation'||e.event==='Stop'){
   // One batch reads each transcript afresh once. A stale hook gains nothing from the deep lookup.
   const turn=this.readTurn(e.cid,!read.has(e.cid),!e.recovered);read.add(e.cid);
   if(e.turnStarted){
    c.turnStartedAt=e.at;
    c.blockedBoundary=turn.boundary&&
     (sameBoundary(turn.boundary,c.boundary)||turn.boundary.at===undefined&&!!turn.answer||
      turn.boundary.at!==undefined&&turn.boundary.at+999<e.at)?turn.boundary:undefined;
   }
   const matches=currentTurn(c,turn);
   const answer=e.public??(matches?turn.answer:undefined);
   if(matches&&turn.boundary)c.boundary=turn.boundary;
   const errorAt=matches?turn.terminalErrorAt:undefined;
   if(e.event==='Stop'&&e.fullyIdle&&errorAt!==undefined&&errorAt<=e.at&&errorAt>=Math.max(c.at-999,e.at-10000))e.error=true;
   if(answer===undefined){c.answer=undefined;e.publicReset=true;}
   else if(e.event==='Stop')e.public=answer;
  }
  const {public:_,...hook}=e;
  c.at=e.at;c.state=e.recovered?'unknown':hookState(e);c.hook=hook;c.visible=undefined;
  if(e.public)c.answer=e.public;
  return c;
 }
 private acceptHooks(events:ActivityEvent[]){
  const updated=new Map<string,Active>(),accepted:ActivityEvent[]=[],batchIds=new Set<string>(),read=new Set<string>();
  for(const e of events){
   if(this.seen.has(e.id)||batchIds.has(e.id))continue;
   const previous=updated.get(e.cid)??this.active.get(e.cid);
   if(previous?.hook?.id===e.id)continue;
   const c=this.prepareHook(e,previous,read);
   if(!c)continue;
   if(!e.lateTerminal){updated.delete(e.cid);updated.set(e.cid,c);}
   batchIds.add(e.id);accepted.push(e);
  }
  if(this.loaded)this.persist(accepted,updated);
  for(const [cid,c] of updated)this.update(cid,c);
  if(accepted.length)this.setHealth('hooks',true,'received');
  for(const e of accepted){this.remember(e);this.publish('activity',e);}
  return accepted.length;
 }
 accept(raw:unknown){
  const e=safeEvent(raw);
  if(!e||this.stopped||this.seen.has(e.id))return false;
  if(e.source==='hook')return this.acceptHooks([e])>0;
  const c=this.active.get(e.cid)??{at:0,state:'unknown'};
  if(e.source==='visible-ui'){
   if(e.public!=='error')this.errorLabels.delete(e.cid);
   // A hook that arrived during the observation does not mark its error label as reported.
   if(e.at<=c.at||e.at<=(c.visible?.at??0))return false;
   const reported=e.public==='error'&&this.errorLabels.has(e.cid);
   if(e.public==='error')this.rememberErrorLabel(e.cid);
   if(reported||!['working','thinking','waiting','unknown','error'].includes(c.state))return false;
   if(e.public==='wait-cleared'){
    if(c.visible?.public!=='waiting')return false;
    c.state='unknown';
   }else{
    if(!['waiting','error'].includes(e.public??'')||e.public===c.visible?.public)return false;
    c.state=e.public!;
   }
   c.visible=e;
  }else{
   if(e.at<c.at||!e.public)return false;
   c.answer=e.public;
  }
  this.update(e.cid,c);this.remember(e);this.publish('activity',e);
  return true;
 }
 private rememberErrorLabel(cid:string){
  this.errorLabels.delete(cid);this.errorLabels.add(cid);
  if(this.errorLabels.size>MAX_CURRENT_CIDS)this.errorLabels.delete(this.errorLabels.values().next().value!);
 }
 clearVisibleWait(cid:string,at:number){
  this.accept({version:1,id:randomUUID(),cid,at,event:'VisibleState',source:'visible-ui',public:'wait-cleared'});
 }
 snapshot(after=0,instanceId?:string){
  const reset=!!instanceId&&instanceId!==this.instanceId||after>this.sequence;
  const cursor=reset?0:Math.max(0,Math.floor(after)||0);
  let events:BridgeEvent[]=[];
  let bytes=0;
  for(let i=this.ring.length-1;i>=0;i--){
   const {event,bytes:size}=this.ring[i];
   if(event.sequence<=cursor||event.sequence!==this.sequence-events.length||bytes+size>SNAPSHOT_EVENT_BYTES)break;
   events.push(event);bytes+=size;
  }
  events.reverse();
  const incomplete=events.length<this.sequence-cursor;
  if(incomplete)events=this.condensed(cursor);
  const current:ActivityEvent[]=[];
  let currentBytes=0,currentTruncated=false;
  for(const c of [...this.active.values()].reverse()){
   const values=[c.hook,c.visible].filter((e):e is ActivityEvent=>e!==undefined);
   const size=Buffer.byteLength(JSON.stringify(values));
   if(currentBytes+size>SNAPSHOT_CURRENT_BYTES){currentTruncated=true;break;}
   current.push(...values);currentBytes+=size;
  }
  return {instanceId:this.instanceId,sequence:this.sequence,
   gap:reset||cursor===0&&this.historyPruned||incomplete,
   events,current,currentTruncated,health:this.health};
 }
 // Replay after a gap: every retained activity that fits, but only the latest heartbeat.
 // Clients accept only consecutive numbers ending at the snapshot sequence, so number these again.
 private condensed(cursor:number){
  const events:BridgeEvent[]=[];
  let bytes=0,heartbeat=false;
  for(let i=this.ring.length-1;i>=0;i--){
   const {event,bytes:size}=this.ring[i];
   if(event.sequence<=cursor)break;
   if(event.kind==='foreground'){if(heartbeat)continue;heartbeat=true;}
   if(bytes+size>SNAPSHOT_EVENT_BYTES)break;
   events.push({...event,sequence:this.sequence-events.length});bytes+=size;
  }
  return events.reverse();
 }
 private scheduleDrain(ms:number){
  if(this.stopped||this.queued)return;
  this.queued=setTimeout(()=>{this.queued=undefined;this.drain();},ms);
 }
 start(){
  if(this.poll)return;
  this.stopped=false;
  try{this.restore();}catch{this.setHealth('inbox',false,'checkpoint-unavailable');}
  const dir=path.join(this.data,'inbox');
  try{
   fs.mkdirSync(dir,{recursive:true});
   const watcher=fs.watch(dir,()=>this.scheduleDrain(25));this.watcher=watcher;
   watcher.on('error',()=>{
    if(this.watcher!==watcher)return;
    this.watcher=undefined;watcher.close();this.setHealth('inbox-watch',false,'polling-fallback');
   });
  }catch{this.setHealth('inbox-watch',false,'polling-fallback');}
  this.drain();this.poll=setInterval(()=>{this.drain();this.pollPublic();},1500);this.poll.unref();
 }
 pollPublic(now=Date.now()){
  for(const [cid,c] of this.active){
   if(c.hook?.recovered||!['working','thinking','waiting'].includes(c.state)&&now-c.at>10000)continue;
   const turn=this.readTurn(cid,false,c.hook?.event==='Stop'&&now-c.at<=10000);
   if(!currentTurn(c,turn))continue;
   if(turn.boundary)c.boundary=turn.boundary;
   if(turn.answer&&turn.answer!==c.answer)this.accept({version:1,id:randomUUID(),cid,at:now,event:'PublicProgress',source:'public-transcript',public:turn.answer});
  }
 }
 private drain(){
  if(this.stopped||this.draining)return;
  this.draining=true;
  const dir=path.join(this.data,'inbox'),valid=(n:string)=>/^[a-zA-Z0-9-]+\.json$/.test(n);
  let removed=0;
  try{
   this.restore();
   // Hook filenames are hashes. Use arrival order across batches and the
   // recorded lifecycle timestamp within each batch.
   // One listing serves the whole backlog; later arrivals join the next one.
   if(!this.backlog.length)this.backlog=fs.readdirSync(dir).filter(valid).flatMap(name=>{
    const file=path.join(dir,name);
    try{return [{file,stat:fs.statSync(file)}];}catch{return [];}
   }).sort((a,b)=>a.stat.mtimeMs-b.stat.mtimeMs||a.file.localeCompare(b.file));
   const batch:ActivityEvent[]=[];
   const consumed:string[]=[];
   for(const {file,stat} of this.backlog.slice(0,INBOX_BATCH)){
    let e:ActivityEvent|undefined;
    if(stat.size<=MAX_INBOX_BYTES){
     let text:string;
     try{text=fs.readFileSync(file,'utf8');}catch{continue;}
     try{e=safeEvent(JSON.parse(text.replace(/^\uFEFF/,'')));}catch{/* Discard malformed input. */}
    }
    if(e?.source==='hook'&&e.at<=Date.now()+5000){
     // A hook left over from an outage cannot confirm that the work still runs.
     if(!terminal(e)&&Date.now()-e.at>STALE_HOOK_MS)e.recovered=true;
     batch.push(e);
    }
    consumed.push(file);
   }
   batch.sort(compareHooks);
   this.acceptHooks(batch);
   this.backlog.splice(0,INBOX_BATCH);
   for(const file of consumed)try{fs.unlinkSync(file);removed++;}catch{/* Retry on the next pass. */}
   this.setHealth('inbox',true,'ready');
  }catch{this.backlog=[];this.setHealth('inbox',false,'unavailable');}
  finally{
   this.draining=false;
   if(this.backlog.length)this.scheduleDrain(0);
   else try{if(fs.readdirSync(dir).some(valid))this.scheduleDrain(removed?0:1000);}catch{}
  }
 }
 close(){
  this.stopped=true;this.watcher?.close();this.watcher=undefined;
  clearInterval(this.poll);this.poll=undefined;clearTimeout(this.queued);this.queued=undefined;
 }
}

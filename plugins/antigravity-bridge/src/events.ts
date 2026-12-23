import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {EventEmitter} from 'node:events';import {randomUUID,createHash} from 'node:crypto';import {ActivityEvent,BridgeEvent,UUID,Health} from './protocol';import {atomic,diagnostic} from './storage';
const EVENTS=new Set(['SessionStart','PreInvocation','PostInvocation','PreToolUse','PostToolUse','Stop','VisibleState','PublicProgress']);
export function safeEvent(raw:any):ActivityEvent|undefined{if(!raw||raw.version!==1||typeof raw.id!=='string'||!raw.id.length||raw.id.length>100||typeof raw.cid!=='string'||!UUID.test(raw.cid)||!Number.isSafeInteger(raw.at)||raw.at<0||!EVENTS.has(raw.event)||!['hook','public-transcript','visible-ui'].includes(raw.source)||raw.source==='public-transcript'&&raw.event!=='PublicProgress'||raw.source==='visible-ui'&&raw.event!=='VisibleState'||raw.source==='hook'&&['VisibleState','PublicProgress'].includes(raw.event))return;const e:ActivityEvent={version:1,id:raw.id,cid:raw.cid,at:raw.at,event:raw.event,source:raw.source};for(const k of ['public','tool','title'] as const)if(typeof raw[k]==='string')e[k]=raw[k].slice(0,k==='public'?32000:k==='title'?100:160);for(const k of ['fullyIdle','error','publicReset','turnStarted'] as const)if(typeof raw[k]==='boolean')e[k]=raw[k];return e;}
export function hookEvent(raw:any,event:string):ActivityEvent|undefined{if(!UUID.test(raw?.conversationId??'')||!EVENTS.has(event)||raw.modelName&&!/gemini|argon|flash|pro/i.test(raw.modelName))return;let tool=raw.toolCall?.name;if(tool==='call_mcp_tool'){const args=raw.toolCall?.args;tool=args?.ToolName??args?.tool_name??args?.toolName??tool;}
 const error=event==='Stop'&&(raw.terminationReason==='error'||raw.error===true||typeof raw.error==='string'&&raw.error.trim().length>0);
 const invocation=typeof raw.invocationId==='string'&&raw.invocationId||undefined;
 const toolId=typeof raw.toolCall?.id==='string'&&raw.toolCall.id||undefined;
 const step=Number.isSafeInteger(raw.stepIdx)?raw.stepIdx:undefined;
 const identity=event==='PostToolUse'||event==='PreToolUse'?toolId??(step===undefined?randomUUID():[invocation,step]):invocation??randomUUID();
 const id=createHash('sha256').update(JSON.stringify([raw.conversationId,event,identity,event==='Stop'?[raw.fullyIdle===true,error]:raw.invocationNum])).digest('hex');
 return safeEvent({version:1,id,cid:raw.conversationId,at:Date.now(),event,source:'hook',tool:typeof tool==='string'?tool:undefined,error,fullyIdle:raw.fullyIdle,turnStarted:event==='PreInvocation'&&raw.invocationNum===0});}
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
function publicTurn(cid:string):PublicTurn{if(!UUID.test(cid))return {};const file=path.join(os.homedir(),'.gemini/antigravity/brain',cid,'.system_generated/logs/transcript.jsonl');let fd:number|undefined;try{fd=fs.openSync(file,'r');const size=fs.fstatSync(fd).size,start=Math.max(0,size-262144),buf=Buffer.alloc(size-start);fs.readSync(fd,buf,0,buf.length,start);let text=buf.toString('utf8');if(start)text=text.slice(text.indexOf('\n')+1);return publicTurnFromLog(text);}catch{return {};}finally{if(fd!==undefined)fs.closeSync(fd);}}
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
const MAX_RING_BYTES=1024*1024;
const SNAPSHOT_EVENT_BYTES=384*1024;
const SNAPSHOT_CURRENT_BYTES=128*1024;
const MAX_INBOX_BYTES=64*1024;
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
function compareHooks(a:ActivityEvent,b:ActivityEvent){
 return a.at-b.at||HOOK_ORDER.indexOf(a.event)-HOOK_ORDER.indexOf(b.event)||Number(terminal(a))-Number(terminal(b));
}
export class EventHub extends EventEmitter {
 readonly instanceId=randomUUID();
 private sequence=0;
 private ring:RingEntry[]=[];
 private ringBytes=0;
 private seen=new Set<string>();
 private active=new Map<string,Active>();
 private recoveredEvents:ActivityEvent[]=[];
 private historyPruned=false;
 private loaded=false;
 private draining=false;
 private stopped=false;
 private watcher?:fs.FSWatcher;
 private poll?:NodeJS.Timeout;
 private queued?:NodeJS.Timeout;
 private waiting=new Map<string,fs.Stats>();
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
  this.ring.push({event,bytes});this.ringBytes+=bytes;
  while(this.ring.length>MAX_RING_EVENTS||this.ringBytes>MAX_RING_BYTES){
   const oldest=this.ring.shift()!;
   this.ringBytes-=oldest.bytes;
  }
  return event;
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
  try{
   const size=fs.statSync(this.checkpoint).size;
   if(size>MAX_CHECKPOINT_BYTES)throw Error('oversized-checkpoint');
   const checkpoint=JSON.parse(fs.readFileSync(this.checkpoint,'utf8'));
   if(checkpoint?.version!==1||typeof checkpoint.pruned!=='boolean'||!Array.isArray(checkpoint.events)||checkpoint.events.length>MAX_RECOVERY_EVENTS)
    throw Error('invalid-checkpoint');
   // Never mark a recovered, nonterminal Hook as current native activity.
   const current=Array.isArray(checkpoint.current)?checkpoint.current:[];
   if(current.length>MAX_CURRENT_CIDS)throw Error('invalid-checkpoint');
   for(const raw of current){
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
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT'){
    // Content that can never load is set aside and reported as lost history,
    // so the inbox keeps draining. An I/O failure is retried on the next pass.
    if(!(error instanceof SyntaxError)&&!['oversized-checkpoint','invalid-checkpoint'].includes((error as Error).message))throw error;
    fs.renameSync(this.checkpoint,this.checkpoint+'.corrupt');
    this.historyPruned=true;
    try{diagnostic(this.data,'inbox','checkpoint-reset');}catch{/* Logging cannot interrupt source recovery. */}
   }
  }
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
  const bytes=()=>Buffer.byteLength(JSON.stringify({version:1,pruned,events,current:retained},null,2));
  while(bytes()>MAX_CHECKPOINT_BYTES){
   pruned=true;
   const older=events.length-hooks.length;
   // Never drop an event in this inbox batch before acknowledging its file.
   if(older<=0)throw Error('checkpoint-too-large');
   events.splice(0,Math.min(older,Math.max(1,Math.floor(events.length/8))));
  }
  atomic(this.checkpoint,{version:1,pruned,events,current:retained});
  this.recoveredEvents=events;this.historyPruned=pruned;
 }
 private prepareHook(e:ActivityEvent,previous?:Active):Active|undefined{
  if(previous&&(e.at<previous.at||e.at===previous.at&&previous.hook&&compareHooks(e,previous.hook)<0)){
   // Retain a delayed authoritative terminal event for history and notices.
   // It cannot roll a newer invocation back to done/error.
   if(terminal(e)){e.lateTerminal=true;return previous;}
   return;
  }
  const c={...(previous??{at:0,state:'unknown'})};
  if(e.event==='PreInvocation'||e.event==='Stop'){
   const turn=this.readTurn(e.cid);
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
  c.at=e.at;c.state=hookState(e);c.hook=hook;c.visible=undefined;
  if(e.public)c.answer=e.public;
  return c;
 }
 private acceptHooks(events:ActivityEvent[]){
  const updated=new Map<string,Active>(),accepted:ActivityEvent[]=[],batchIds=new Set<string>();
  for(const e of events){
   if(this.seen.has(e.id)||batchIds.has(e.id))continue;
   const previous=updated.get(e.cid)??this.active.get(e.cid);
   if(previous?.hook?.id===e.id)continue;
   const c=this.prepareHook(e,previous);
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
   if(e.at<=c.at||e.at<=(c.visible?.at??0)||!['working','thinking','waiting','unknown','error'].includes(c.state))return false;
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
 clearVisibleWait(cid:string,at:number){
  this.accept({version:1,id:randomUUID(),cid,at,event:'VisibleState',source:'visible-ui',public:'wait-cleared'});
 }
 snapshot(after=0,instanceId?:string){
  const reset=!!instanceId&&instanceId!==this.instanceId||after>this.sequence;
  const cursor=reset?0:Math.max(0,Math.floor(after)||0);
  const events:BridgeEvent[]=[];
  let bytes=0;
  for(let i=this.ring.length-1;i>=0;i--){
   const {event,bytes:size}=this.ring[i];
   if(event.sequence<=cursor||bytes+size>SNAPSHOT_EVENT_BYTES)break;
   events.push(event);bytes+=size;
  }
  events.reverse();
  const current:ActivityEvent[]=[];
  let currentBytes=0,currentTruncated=false;
  for(const c of [...this.active.values()].reverse()){
   const values=[c.hook,c.visible].filter((e):e is ActivityEvent=>e!==undefined);
   const size=Buffer.byteLength(JSON.stringify(values));
   if(currentBytes+size>SNAPSHOT_CURRENT_BYTES){currentTruncated=true;break;}
   current.push(...values);currentBytes+=size;
  }
  return {instanceId:this.instanceId,sequence:this.sequence,
   gap:reset||cursor===0&&this.historyPruned||this.sequence>cursor&&(!events.length||events[0].sequence>cursor+1),
   events,current,currentTruncated,health:this.health};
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
  this.removeAbandoned(dir);
  this.drain();this.poll=setInterval(()=>{this.drain();this.pollPublic();},1500);this.poll.unref();
 }
 // A hook killed between writing and renaming its event leaves the temporary
 // file behind. Hooks live for seconds, so an hour-old one has no writer.
 private removeAbandoned(dir:string){
  try{
   for(const name of fs.readdirSync(dir)){
    if(!/^[a-zA-Z0-9-]+\.json\.[0-9a-f-]{36}\.tmp$/.test(name))continue;
    const file=path.join(dir,name);
    try{if(Date.now()-fs.statSync(file).mtimeMs>3600000)fs.unlinkSync(file);}catch{/* Retry on the next start. */}
   }
  }catch{/* An unreadable inbox is reported by drain(). */}
 }
 pollPublic(now=Date.now()){
  for(const [cid,c] of this.active){
   if(c.hook?.recovered||!['working','thinking','waiting'].includes(c.state)&&now-c.at>10000)continue;
   const turn=this.readTurn(cid);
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
   // A backlog takes many passes; only files new since the last one need a stat.
   const waiting=new Map<string,fs.Stats>();
   const names=fs.readdirSync(dir).filter(valid).flatMap(name=>{
    const file=path.join(dir,name);
    try{const stat=this.waiting.get(file)??fs.statSync(file);waiting.set(file,stat);return [{file,stat}];}catch{return [];}
   }).sort((a,b)=>a.stat.mtimeMs-b.stat.mtimeMs||a.file.localeCompare(b.file));
   this.waiting=waiting;
   const batch:ActivityEvent[]=[];
   const consumed:string[]=[];
   for(const {file,stat} of names.slice(0,200)){
    let e:ActivityEvent|undefined;
    if(stat.size<=MAX_INBOX_BYTES){
     let text:string;
     try{text=fs.readFileSync(file,'utf8');}catch{continue;}
     try{e=safeEvent(JSON.parse(text.replace(/^\uFEFF/,'')));}catch{/* Discard malformed input. */}
    }
    if(e?.source==='hook'&&e.at<=Date.now()+5000)batch.push(e);
    consumed.push(file);
   }
   batch.sort(compareHooks);
   this.acceptHooks(batch);
   for(const file of consumed)try{fs.unlinkSync(file);waiting.delete(file);removed++;}catch{/* Retry on the next pass. */}
   this.setHealth('inbox',true,'ready');
  }catch{this.setHealth('inbox',false,'unavailable');}
  finally{
   this.draining=false;
   try{if(fs.readdirSync(dir).some(valid))this.scheduleDrain(removed?0:1000);}catch{}
  }
 }
 close(){
  this.stopped=true;this.watcher?.close();this.watcher=undefined;
  clearInterval(this.poll);this.poll=undefined;clearTimeout(this.queued);this.queued=undefined;
 }
}
export function spool(data:string,event:ActivityEvent){atomic(path.join(data,'inbox',event.id+'.json'),event);}

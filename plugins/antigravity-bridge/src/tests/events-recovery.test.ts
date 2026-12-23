import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {EventHub,spool} from '../events';
import type {ActivityEvent,EventSnapshot} from '../protocol';
const uuid=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const cid=uuid(3);
const hook=(id:string,at:number,more:Partial<ActivityEvent>={}):ActivityEvent=>({version:1,id,cid,at,event:'PreInvocation',source:'hook',...more});
const ids=(snapshot:EventSnapshot)=>snapshot.events.filter(e=>e.kind==='activity').map(e=>(e.value as ActivityEvent).id);
const inboxFiles=(data:string)=>fs.readdirSync(path.join(data,'inbox'));
async function drained(data:string){const end=Date.now()+20000;while(inboxFiles(data).length){if(Date.now()>end)throw Error('inbox-not-drained');await new Promise(r=>setTimeout(r,5));}}
// The rule every shipped BridgeSession applies before it accepts a snapshot.
function consecutive(s:EventSnapshot,cursor:number){
 const first=s.events[0]?.sequence??s.sequence+1;
 assert.ok(first>=1&&(s.gap||first===cursor+1));
 s.events.forEach((e,i)=>assert.equal(e.sequence,first+i));
 assert.equal(s.events.at(-1)?.sequence??(s.gap?first-1:cursor),s.sequence);
}

for(const [name,text] of [['empty',''],['truncated','{"version":1,"pru'],['other version',JSON.stringify({version:2,pruned:false,events:[],current:[]})],['oversized',' '.repeat(4*1024*1024+1)]] as const)
test('an unusable checkpoint is set aside and no longer blocks hooks: '+name,()=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json');
 fs.writeFileSync(checkpoint,text);fs.writeFileSync(checkpoint+'.bad','older');spool(data,hook('stop',1000,{event:'Stop',fullyIdle:true}));
 const hub=new EventHub(data,()=>({})),codes:string[]=[];
 hub.on('event',e=>{if(e.kind==='health')codes.push(e.value.sources.inbox?.code);});
 try{
  hub.start();
  assert.deepEqual(inboxFiles(data),[]);assert.deepEqual(ids(hub.snapshot()),['stop']);
  assert.equal(hub.snapshot().gap,true);assert.equal(hub.health.sources.inbox.code,'ready');assert.ok(codes.includes('checkpoint-reset'));
  assert.equal(fs.readFileSync(checkpoint+'.bad','utf8'),text);
  const saved=JSON.parse(fs.readFileSync(checkpoint,'utf8'));assert.equal(saved.version,1);assert.equal(saved.pruned,true);
 }finally{hub.close();}
});

test('a locked checkpoint or a failed quarantine keeps the checkpoint and the inbox for a retry',t=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json'),hub=new EventHub(data,()=>({}));
 fs.writeFileSync(checkpoint,JSON.stringify({version:1,pruned:false,events:[hook('old',1000)],current:[]}));spool(data,hook('new',2000));
 const real=fs.readFileSync as any;
 const locked=t.mock.method(fs,'readFileSync',((file:any,...rest:any[])=>{if(file===checkpoint)throw Object.assign(Error(),{code:'EBUSY'});return real(file,...rest);}) as any);
 try{
  hub.start();assert.equal(hub.health.sources.inbox.ok,false);assert.deepEqual(inboxFiles(data),['new.json']);assert.equal(fs.existsSync(checkpoint+'.bad'),false);
  locked.mock.restore();(hub as any).drain();
  assert.deepEqual(ids(hub.snapshot()),['old','new']);assert.equal(hub.snapshot().gap,false);
 }finally{hub.close();}
 const other=createTestDirectory(),bad=path.join(other,'activity-checkpoint.json'),blocked=new EventHub(other,()=>({}));
 fs.writeFileSync(bad,'');fs.mkdirSync(bad+'.bad');spool(other,hook('new',2000));
 try{
  blocked.start();assert.equal(blocked.health.sources.inbox.ok,false);assert.ok(fs.existsSync(bad));assert.deepEqual(inboxFiles(other),['new.json']);
  fs.rmdirSync(bad+'.bad');(blocked as any).drain();assert.deepEqual(ids(blocked.snapshot()),['new']);
 }finally{blocked.close();}
});

test('foreground heartbeats never evict activity, and every replay stays consecutive',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));
 const beat=(n:number)=>hub.publish('foreground',{ok:true,observedAt:n});
 hub.accept(hook('run',1000));const early=hub.snapshot();consecutive(early,0);assert.equal(early.gap,false);
 for(let n=0;n<5000;n++){beat(n);if(n===2500)hub.accept(hook('stop',2000,{event:'Stop',fullyIdle:true}));}
 for(const cursor of [0,early.sequence]){
  const late=hub.snapshot(cursor,hub.instanceId);consecutive(late,cursor);assert.equal(late.gap,true);
  assert.deepEqual(ids(late),cursor?['stop']:['run','stop']);
  assert.deepEqual(late.events.filter(e=>e.kind==='foreground').map(e=>(e.value as any).observedAt),[4999]);
 }
 // A short disconnect still replays exactly what was missed, without a gap.
 const cursor=hub.snapshot().sequence;for(let n=5000;n<5900;n++)beat(n);hub.accept(hook('next',3000));
 const missed=hub.snapshot(cursor,hub.instanceId);consecutive(missed,cursor);assert.equal(missed.gap,false);assert.equal(missed.events.length,901);assert.deepEqual(ids(missed),['next']);
 const idle=hub.snapshot(hub.snapshot().sequence);assert.equal(idle.gap,false);assert.deepEqual(idle.events,[]);
 assert.equal((hub as any).ring.filter((r:any)=>r.event.kind==='foreground').length,1000);hub.close();
});

test('activity keeps its own count and byte limits beside the heartbeats',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({})),state=hub as any;
 const others=()=>state.ring.filter((r:any)=>r.event.kind!=='foreground');
 for(let n=0;n<1100;n++){hub.publish('activity',{id:'a'+n});if(n%2)hub.publish('foreground',{n});}
 assert.equal(others().length,1000);assert.equal(others()[0].event.value.id,'a100');
 for(let n=0;n<40;n++)hub.publish('activity',{id:'b'+n,text:'x'.repeat(32000)});
 assert.ok(state.ringBytes<=1048576);assert.equal(state.ringBytes,others().reduce((n:number,r:any)=>n+r.bytes,0));assert.equal(others().at(-1).event.value.id,'b39');
 consecutive(hub.snapshot(),0);hub.close();
});

test('a lasting error label is reported once and arms again only after it disappears',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));let at=1000,n=0;
 const act=(more:Partial<ActivityEvent>={})=>hub.accept(hook('h'+n++,at+=10,{event:'PostToolUse',...more}));
 const label=(when=at+=10,who=cid,value='error')=>hub.accept({version:1,id:'v'+n++,cid:who,at:when,event:'VisibleState',source:'visible-ui',public:value});
 act();assert.equal(label(),true);
 for(let i=0;i<10;i++){act();assert.equal(label(),false);}
 assert.equal(hub.snapshot().current.at(-1)!.source,'hook');
 hub.clearVisibleWait(uuid(4),at+=10);assert.equal(label(),false); // another conversation
 hub.clearVisibleWait(cid,at+=10);assert.equal(label(),true);
 act();assert.equal(label(undefined,cid,'waiting'),true);act();assert.equal(label(),true);
 // A label first seen after the turn ended belongs to that turn.
 hub.clearVisibleWait(cid,at+=10);act({event:'Stop',fullyIdle:true});assert.equal(label(),false);act();assert.equal(label(),false);
 // A hook newer than the observation rejects it without losing the error.
 hub.clearVisibleWait(cid,at+=10);act();assert.equal(label(at-5),false);assert.equal(label(),true);
 for(let i=0;i<300;i++)label(undefined,uuid(1000+i));
 assert.equal((hub as any).errorLabels.size,256);hub.close();
});

test('old nonterminal inbox hooks are unconfirmed, while old completions and recent hooks stay as they are',()=>{
 const data=createTestDirectory(),polled:string[]=[],now=Date.now(),old=now-3*86400000;
 spool(data,hook('abandoned',old));spool(data,hook('finished',old,{cid:uuid(4),event:'Stop',fullyIdle:true}));
 spool(data,hook('background',old,{cid:uuid(5),event:'Stop',fullyIdle:false}));spool(data,hook('recent',now-60000,{cid:uuid(6)}));
 const hub=new EventHub(data,id=>{polled.push(id);return {};});
 try{
  hub.start();const recovered=Object.fromEntries(hub.snapshot().current.map(e=>[e.id,e.recovered]));
  assert.deepEqual(recovered,{abandoned:true,finished:undefined,background:true,recent:undefined});
  assert.equal(ids(hub.snapshot()).length,4);
  polled.length=0;hub.pollPublic(now);assert.deepEqual(polled,[uuid(6)]);
  hub.accept(hook('resumed',now));polled.length=0;hub.pollPublic(now);assert.ok(polled.includes(cid));
 }finally{hub.close();}
});

test('a backlog is listed once per cycle, and files that arrive meanwhile follow it',async t=>{
 const data=createTestDirectory(),inbox=path.join(data,'inbox'),hub=new EventHub(data,()=>({})),seen:string[]=[];
 for(let i=0;i<450;i++)spool(data,hook('event-'+String(i).padStart(4,'0'),1000+i));
 const stat=t.mock.method(fs,'statSync').mock;let late=false;
 hub.on('event',e=>{if(e.kind!=='activity')return;seen.push(e.value.id);if(!late){late=true;spool(data,hook('late',5000));}});
 try{hub.start();await drained(data);}finally{hub.close();}
 assert.equal(new Set(seen).size,451);assert.equal(seen.at(-1),'late');
 const inboxStats=stat.calls.filter(c=>String(c.arguments[0]).startsWith(inbox)).length;
 assert.ok(inboxStats<=451,String(inboxStats));
});

test('a failed commit in the middle of a backlog retries the same files',async()=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json'),hub=new EventHub(data,()=>({}));
 for(let i=0;i<450;i++)spool(data,hook('event-'+i,1000+i));
 try{
  hub.start();assert.equal(inboxFiles(data).length,250);
  fs.rmSync(checkpoint);fs.mkdirSync(checkpoint);(hub as any).drain();
  assert.equal(hub.health.sources.inbox.ok,false);assert.equal(inboxFiles(data).length,250);
  fs.rmdirSync(checkpoint);(hub as any).drain();await drained(data);
  assert.equal(new Set(ids(hub.snapshot())).size,450);
 }finally{hub.close();}
});

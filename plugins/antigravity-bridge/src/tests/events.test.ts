import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';
import {EventHub,hookEvent,spool,publicAnswerFromLog,publicTurnFromLog} from '../events';
import fs from 'node:fs';import path from 'node:path';
const cid='00000000-0000-4000-8000-000000000003';
test('Stop includes available public answer, and late public flush does not create another completion',()=>{
 let answer:string|undefined='first';const hub=new EventHub(createTestDirectory(),()=>({answer}));
 hub.accept({version:1,id:'stop',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true});
 let activity=hub.snapshot().events.filter(e=>e.kind==='activity');assert.equal((activity[0].value as any).public,'first');
 answer='final';hub.pollPublic(2500);activity=hub.snapshot().events.filter(e=>e.kind==='activity');
 assert.equal(activity.length,2);assert.equal((activity[1].value as any).event,'PublicProgress');assert.equal((activity[1].value as any).public,'final');
 hub.pollPublic(3000);assert.equal(hub.snapshot().events.filter(e=>e.kind==='activity').length,2);
 answer='too late';hub.pollPublic(12000);assert.equal(hub.snapshot().events.filter(e=>e.kind==='activity').length,2);hub.close();
});

test('public progress excludes the previous turn, delayed old records and private content',()=>{
 const log=(rows:any[])=>rows.map(row=>JSON.stringify(row)).join('\n');
 const before=[{type:'USER_INPUT',step_index:0,content:'PRIVATE-PROMPT'},{type:'PLANNER_RESPONSE',step_index:1,content:'old answer'},{type:'USER_INPUT',step_index:2,content:'PRIVATE-NEXT'}];
 assert.equal(publicAnswerFromLog(log(before)),undefined);
 assert.equal(publicAnswerFromLog(log(before.slice(0,2))+'\n{"type":"USER_INPUT"'),undefined);
 assert.equal(publicAnswerFromLog(log([...before,{type:'PLANNER_RESPONSE',step_index:1,content:'late old version'}])),undefined);
 assert.equal(publicAnswerFromLog(log([...before,{type:'THINKING',step_index:3,content:'PRIVATE-REASONING'},{type:'PLANNER_RESPONSE',step_index:4,content:'current public'}])),'current public');
 assert.equal(publicAnswerFromLog(log([...before,{type:'PLANNER_RESPONSE',step_index:4,content:'current public'},{type:'PLANNER_RESPONSE',step_index:3,content:'late earlier step'}])),'current public');
 assert.equal(publicAnswerFromLog(log([{type:'PLANNER_RESPONSE',step_index:8,content:'clipped turn'}])),undefined);
 assert.equal(publicAnswerFromLog(log([{type:'PLANNER_RESPONSE',content:'old'},{type:'USER_INPUT',content:'PRIVATE'}])),undefined);
});

test('only an idle Stop can use a recent native terminal error from the latest user turn',()=>{
 const errorAt=18000;
 const input={type:'USER_INPUT',step_index:20};
 const error={type:'ERROR_MESSAGE',step_index:21,status:'DONE',source:'SYSTEM_SDK',created_at:new Date(errorAt).toISOString(),error:'PRIVATE-ERROR'};
 const log=(...rows:object[])=>rows.map(row=>JSON.stringify(row)).join('\n');
 const terminal=log(input,error);
 assert.deepEqual(publicTurnFromLog(terminal),{answer:undefined,terminalErrorAt:errorAt,boundary:{step:20,at:undefined}});
 for(const other of [log(error),log(input,error,{...input,step_index:22}),log(input,error,{type:'PLANNER_RESPONSE',step_index:22,content:'recovered'}),log(input,{...error,step_index:19}),terminal+'\n{']){
  assert.equal(publicTurnFromLog(other).terminalErrorAt,undefined);
 }
 const hub=new EventHub(createTestDirectory(),()=>publicTurnFromLog(terminal));
 const hook={version:1,cid,source:'hook'};
 hub.accept({...hook,id:'running',at:errorAt+200,event:'Stop',fullyIdle:false});
 assert.equal(hub.snapshot().current[0].error,undefined);
 hub.accept({...hook,id:'idle',at:errorAt+900,event:'Stop',fullyIdle:true});
 assert.equal(hub.snapshot().current[0].error,true);
 assert.ok(!JSON.stringify(hub.snapshot()).includes('PRIVATE-ERROR'));
 hub.accept({...hook,id:'new-run',at:errorAt+1100,event:'PreInvocation'});
 hub.accept({...hook,id:'new-idle',at:errorAt+1400,event:'Stop',fullyIdle:true});
 assert.equal(hub.snapshot().current[0].error,undefined);
 hub.close();
});

test('a new invocation without a current answer resets old public text and a late answer still follows Stop',()=>{
 let answer:string|undefined='old';const hub=new EventHub(createTestDirectory(),()=>({answer}));
 hub.accept({version:1,id:'previous-stop',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true});answer=undefined;
 hub.accept({version:1,id:'new-invocation',cid,at:2000,event:'PreInvocation',source:'hook'});hub.pollPublic(2100);
 const invocation=hub.snapshot().events.find(e=>e.kind==='activity'&&(e.value as any).id==='new-invocation')!.value as any;assert.equal(invocation.publicReset,true);assert.equal(invocation.public,undefined);
 hub.accept({version:1,id:'new-stop',cid,at:3000,event:'Stop',source:'hook',fullyIdle:true});answer='current';hub.pollPublic(3500);const progress=hub.snapshot().events.filter(e=>e.kind==='activity'&&(e.value as any).event==='PublicProgress');assert.equal(progress.length,1);assert.equal((progress[0].value as any).public,'current');hub.close();
});

test('visible confirmation can be reconciled without inventing an official lifecycle',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));
 assert.equal(hub.accept({version:1,id:'confirmed-ui',cid,at:1200,event:'VisibleState',source:'visible-ui',public:'waiting'}),true);
 const current=hub.snapshot().current;assert.equal(current.length,1);assert.equal(current[0].source,'visible-ui');assert.equal(current[0].public,'waiting');hub.close();
});

test('large hook backlogs drain without a filesystem watcher or retrying invalid filenames',async t=>{
 const data=createTestDirectory(),hub=new EventHub(data,()=>({})),dir=path.join(data,'inbox');fs.mkdirSync(dir);
 for(let i=0;i<450;i++)spool(data,{version:1,id:'event-'+String(i).padStart(4,'0'),cid,at:1000+i,event:'PreInvocation',source:'hook'});
 fs.writeFileSync(path.join(dir,'ignore_me.json'),'not an event');fs.writeFileSync(path.join(dir,'malformed.json'),'{partial');
 const accepted=new Set<string>();hub.on('event',e=>{if(e.kind==='activity')accepted.add(e.value.id);});
 const watch=t.mock.method(fs,'watch',()=>{throw Error('fixture-watcher-unavailable');});
 try{hub.start();watch.mock.restore();const deadline=Date.now()+3000;while(fs.readdirSync(dir).some(n=>/^event-/.test(n))){if(Date.now()>deadline)throw Error('backlog-not-drained');await new Promise(r=>setTimeout(r,10));}assert.equal(accepted.size,450);assert.equal(fs.existsSync(path.join(dir,'ignore_me.json')),true);assert.equal(fs.existsSync(path.join(dir,'malformed.json')),false);assert.equal(hub.health.sources.inbox.ok,true);assert.equal(hub.health.sources['inbox-watch'].code,'polling-fallback');}finally{hub.close();}
});

test('a hook backlog is examined once per file, not once per file and round, and keeps its arrival order',t=>{
 const data=createTestDirectory(),dir=path.join(data,'inbox'),hub=new EventHub(data,()=>({})),count=1000;fs.mkdirSync(dir);
 // File names sort in the opposite order of arrival.
 const spoolAt=(n:number)=>{
  const file=path.join(dir,'event-'+String(9999-n)+'.json');
  fs.writeFileSync(file,JSON.stringify({version:1,id:'event-'+n,cid,at:1000+n,event:'PostToolUse',source:'hook'}));
  fs.utimesSync(file,1000+n,1000+n);
 };
 for(let n=0;n<count;n++)spoolAt(n);
 const accepted:string[]=[];hub.on('event',e=>{if(e.kind==='activity')accepted.push(e.value.id);});
 const stat=fs.statSync as (...args:any[])=>any;let examined=0;
 t.mock.method(fs,'statSync',(file:fs.PathLike,...rest:any[])=>{if(path.dirname(String(file))===dir)examined++;return stat(file,...rest);});
 try{
  (hub as any).drain();assert.equal(accepted.length,200);
  spoolAt(count);
  for(let round=0;round<10&&fs.readdirSync(dir).length;round++)(hub as any).drain();
  assert.deepEqual(accepted,Array.from({length:count+1},(_,n)=>'event-'+n));
  assert.equal(examined,count+1);
 }finally{hub.close();}
});

test('starting removes temporary files that killed hooks left in the inbox, but not one being written',()=>{
 const data=createTestDirectory(),dir=path.join(data,'inbox'),hub=new EventHub(data,()=>({}));fs.mkdirSync(dir);
 const abandoned='event-1.json.00000000-0000-4000-8000-000000000001.tmp',writing='event-2.json.00000000-0000-4000-8000-000000000002.tmp',foreign='notes.tmp';
 for(const name of [abandoned,writing,foreign])fs.writeFileSync(path.join(dir,name),'{');
 const old=Date.now()/1000-2*3600;for(const name of [abandoned,foreign])fs.utimesSync(path.join(dir,name),old,old);
 try{hub.start();assert.deepEqual(fs.readdirSync(dir).sort(),[writing,foreign]);}finally{hub.close();}
});

test('bounded snapshots report an initial gap and include latest lifecycle without public content',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));
 hub.accept({version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'});
 for(let n=0;n<30;n++)hub.accept({version:1,id:'progress-'+n,cid,at:1100+n,event:'PublicProgress',source:'public-transcript',public:'PUBLIC-ANSWER-'.repeat(2400)});
 const snap=hub.snapshot();assert.equal(snap.gap,true);assert.ok(Buffer.byteLength(JSON.stringify(snap))<1048576);assert.equal(snap.current[0].id,'start');assert.ok(!JSON.stringify(snap.current).includes('PUBLIC-ANSWER'));
 assert.equal(hub.snapshot(snap.sequence,snap.instanceId).gap,false);assert.equal(hub.snapshot(snap.sequence,'previous-instance').gap,true);hub.close();
});

test('current snapshot state is clipped to its byte budget, newest conversation first, and says so',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({})),tool='\u0001'.repeat(160);
 const accept=(n:number)=>hub.accept({version:1,id:'tool-'+n,cid:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),at:1000+n,event:'PostToolUse',source:'hook',tool});
 accept(0);assert.equal(hub.snapshot().currentTruncated,false);
 for(let n=1;n<256;n++)accept(n);
 const snap=hub.snapshot(),kept=snap.current.length;
 assert.deepEqual({truncated:snap.currentTruncated,withinBudget:Buffer.byteLength(JSON.stringify(snap.current))<=128*1024},{truncated:true,withinBudget:true});
 assert.ok(kept>0&&kept<256);
 assert.deepEqual(snap.current.map(e=>e.id),Array.from({length:kept},(_,i)=>'tool-'+(255-i)));hub.close();
});

test('current snapshots preserve confirmed waiting but never resurrect it after a terminal hook',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));
 hub.accept({version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'});
 assert.equal(hub.accept({version:1,id:'visible',cid,at:1200,event:'VisibleState',source:'visible-ui',public:'waiting'}),true);assert.deepEqual(hub.snapshot().current.map(e=>e.id),['run','visible']);
 assert.equal(hub.accept({version:1,id:'same-visible',cid,at:1300,event:'VisibleState',source:'visible-ui',public:'waiting'}),false);
 hub.accept({version:1,id:'done',cid,at:1500,event:'Stop',source:'hook',fullyIdle:true});
 assert.equal(hub.accept({version:1,id:'stale-ui',cid,at:1600,event:'VisibleState',source:'visible-ui',public:'waiting'}),false);assert.deepEqual(hub.snapshot().current.map(e=>e.id),['done']);
 assert.equal(hub.accept({version:1,id:'spoof',cid,at:1700,event:'Stop',source:'public-transcript',fullyIdle:true}),false);hub.close();
});

test('checkpoint survives a new Bridge epoch, deduplicates leftover inbox files, and excludes answer content',()=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json'),inbox=path.join(data,'inbox');
 const start={version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'} as const;
 const stop={...start,id:'stop',at:2000,event:'Stop',fullyIdle:true,public:'PRIVATE-FIXTURE-ANSWER'};
 // Hash-based file names can sort in the opposite order of the Hook sequence.
 spool(data,stop);spool(data,start);
 const original=new EventHub(data,()=>({}));original.start();original.close();
 assert.deepEqual(fs.readdirSync(inbox),[]);
 assert.ok(!fs.readFileSync(checkpoint,'utf8').includes(stop.public));
 spool(data,stop); // crash after committing but before removing the inbox file
 const restarted=new EventHub(data,()=>({}));
 try{
  restarted.start();
  const snapshot=restarted.snapshot(original.snapshot().sequence,original.instanceId);
  assert.equal(snapshot.gap,true);assert.notEqual(snapshot.instanceId,original.instanceId);
  assert.deepEqual(snapshot.events.filter(e=>e.kind==='activity').map(e=>(e.value as any).id),['start','stop']);
  assert.equal(snapshot.current[0].id,'stop');assert.equal(snapshot.current[0].recovered,true);
  assert.deepEqual(fs.readdirSync(inbox),[]);
 }finally{restarted.close();}
});

test('failed checkpoint write leaves the inbox and current state intact',()=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json');
 const hub=new EventHub(data,()=>({}));hub.start();
 try{
  fs.mkdirSync(checkpoint); // block replacing the checkpoint after it was opened
  spool(data,{version:1,id:'stop',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true});
  (hub as any).drain();
  assert.equal(hub.health.sources.inbox.ok,false);
  assert.ok(fs.existsSync(path.join(data,'inbox','stop.json')));
  assert.equal(hub.snapshot().current.length,0);
  fs.rmdirSync(checkpoint);(hub as any).drain();
  assert.equal(hub.health.sources.inbox.ok,true);assert.equal(hub.snapshot().current[0].id,'stop');
 }finally{hub.close();}
});

test('a checkpoint with unusable content is set aside so the hook inbox keeps draining',()=>{
 const stop={version:1,id:'stop',cid,at:1000,event:'Stop',source:'hook',fullyIdle:true} as const;
 const unusable=['{broken',JSON.stringify({version:2,pruned:false,events:[]}),
  JSON.stringify({version:1,pruned:false,events:[],current:Array(257).fill(null)}),' '.repeat(4*1024*1024+1)];
 for(const content of unusable){
  const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json'),inbox=path.join(data,'inbox');
  fs.writeFileSync(checkpoint,content);spool(data,stop);
  const hub=new EventHub(data,()=>({}));
  try{
   hub.start();
   const {ok,code}=hub.health.sources.inbox;
   assert.deepEqual({ok,code,pending:fs.readdirSync(inbox)},{ok:true,code:'ready',pending:[]});
   const snapshot=hub.snapshot();
   assert.equal(snapshot.current[0].id,'stop');assert.equal(snapshot.gap,true);
   assert.ok(fs.readFileSync(checkpoint+'.corrupt','utf8')===content);
   const saved=JSON.parse(fs.readFileSync(checkpoint,'utf8'));
   assert.equal(saved.pruned,true);assert.deepEqual(saved.events.map((e:any)=>e.id),['stop']);
   const log=path.join(data,'diagnostics');
   assert.ok(fs.readdirSync(log).some(name=>fs.readFileSync(path.join(log,name),'utf8').includes('"code":"checkpoint-reset"')));
  }finally{hub.close();}
 }
});

test('a checkpoint that cannot be read yet keeps the inbox pending and is not set aside',t=>{
 const data=createTestDirectory(),checkpoint=path.join(data,'activity-checkpoint.json');
 const start={version:1,id:'start',cid,at:1000,event:'PreInvocation',source:'hook'} as const;
 spool(data,start);const original=new EventHub(data,()=>({}));original.start();original.close();
 const saved=fs.readFileSync(checkpoint,'utf8'),read=fs.readFileSync as (...args:any[])=>any;
 spool(data,{...start,id:'stop',at:2000,event:'Stop',fullyIdle:true});
 const locked=t.mock.method(fs,'readFileSync',(file:fs.PathOrFileDescriptor,...rest:any[])=>{
  if(file===checkpoint)throw Object.assign(Error('fixture-checkpoint-locked'),{code:'EBUSY'});
  return read(file,...rest);
 });
 const hub=new EventHub(data,()=>({}));
 try{
  hub.start();
  assert.equal(hub.health.sources.inbox.ok,false);
  assert.ok(fs.existsSync(path.join(data,'inbox','stop.json')));
  locked.mock.restore();
  assert.equal(fs.existsSync(checkpoint+'.corrupt'),false);assert.equal(fs.readFileSync(checkpoint,'utf8'),saved);
  (hub as any).drain();
  assert.equal(hub.health.sources.inbox.ok,true);
  assert.deepEqual(hub.snapshot().events.filter(e=>e.kind==='activity').map(e=>(e.value as any).id),['start','stop']);
 }finally{locked.mock.restore();hub.close();}
});

test('late terminal Hook stays in history without replacing the current invocation',()=>{
 const data=createTestDirectory(),hub=new EventHub(data,()=>({}));hub.start();
 const start={version:1,id:'run',cid,at:2000,event:'PreInvocation',source:'hook'} as const;
 try{
  hub.accept(start);
  assert.equal(hub.accept({...start,id:'old-stop',at:1900,event:'Stop',fullyIdle:true}),true);
  assert.equal((hub.snapshot().events.filter(e=>e.kind==='activity').at(-1)?.value as any).lateTerminal,true);
  assert.equal(hub.snapshot().current[0].id,'run');
  assert.equal(hub.accept({...start,id:'old-post',at:1800,event:'PostInvocation'}),false);
 }finally{hub.close();}
 const next=new EventHub(data,()=>({}));next.start();
 try{assert.equal(next.snapshot().current[0].id,'run');assert.equal((next.snapshot().events.filter(e=>e.kind==='activity').at(-1)?.value as any).lateTerminal,true);}finally{next.close();}
});

test('wait-cleared is part of the current snapshot and blocks an older UI observation',()=>{
 const hub=new EventHub(createTestDirectory(),()=>({}));
 const waiting={version:1,id:'wait',cid,at:2000,event:'VisibleState',source:'visible-ui',public:'waiting'};
 hub.accept({version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'});
 hub.accept(waiting);hub.clearVisibleWait(cid,3000);
 assert.equal(hub.accept({...waiting,id:'late-wait',at:2500}),false);
 assert.deepEqual(hub.snapshot().current.map(e=>e.public),[undefined,'wait-cleared']);hub.close();
});

test('distinct tool completions and final stop cannot collide under the same invocation',()=>{
 const fixture={conversationId:cid,invocationId:'same',invocationNum:0};
 const first=hookEvent({...fixture,stepIdx:1},'PostToolUse');
 const second=hookEvent({...fixture,stepIdx:2},'PostToolUse');
 assert.notEqual(first?.id,second?.id);
 assert.equal(first?.id,hookEvent({...fixture,stepIdx:1},'PostToolUse')?.id);
 assert.notEqual(hookEvent({...fixture,fullyIdle:false},'Stop')?.id,hookEvent({...fixture,fullyIdle:true},'Stop')?.id);
});

test('a new turn cannot show a previous transcript answer before its input boundary arrives',()=>{
 let log=[{type:'USER_INPUT',step_index:0,created_at:new Date(1000).toISOString()},
  {type:'PLANNER_RESPONSE',step_index:1,content:'old'}];
 const hub=new EventHub(createTestDirectory(),()=>publicTurnFromLog(log.map(row=>JSON.stringify(row)).join('\n')));
 const hook={version:1,id:'old',cid,at:1500,event:'Stop',source:'hook',fullyIdle:true};
 hub.accept(hook);
 hub.accept({...hook,id:'new',at:4000,event:'PreInvocation',fullyIdle:false,turnStarted:true});
 hub.pollPublic(4100);
 assert.equal((hub.snapshot().events.at(-1)?.value as any).publicReset,true);
 log=[...log,{type:'USER_INPUT',step_index:2,created_at:new Date(4000).toISOString()},{type:'PLANNER_RESPONSE',step_index:3,content:'new'}];
 hub.pollPublic(4200);assert.equal((hub.snapshot().events.at(-1)?.value as any).public,'new');hub.close();
});

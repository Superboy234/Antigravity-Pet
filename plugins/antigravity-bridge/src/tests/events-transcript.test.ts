import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {EventHub,createTurnReader} from '../events';
const uuid=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const cid=uuid(3),input={type:'USER_INPUT',step_index:0};
const line=(row:object)=>JSON.stringify(row)+'\n';
const answer=(step_index:number,content:string)=>line({type:'PLANNER_RESPONSE',step_index,content});
function transcript(root:string,id:string,text:string){
 const file=path.join(root,id,'.system_generated/logs/transcript.jsonl');
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return file;
}

test('an unchanged transcript is read once, and append, truncation or a same-size rewrite refreshes it',t=>{
 const root=createTestDirectory(),read=createTurnReader(root);
 assert.deepEqual(read(cid),{});
 const file=transcript(root,cid,line(input)+answer(1,'one')),reads=t.mock.method(fs,'readSync').mock;
 for(let i=0;i<10;i++)assert.equal(read(cid).answer,'one');
 assert.equal(reads.callCount(),1);
 // The native writer keeps its handle open while it appends.
 const fd=fs.openSync(file,'a');
 try{fs.writeSync(fd,answer(2,'two'));assert.equal(read(cid).answer,'two');fs.writeSync(fd,answer(3,'three'));assert.equal(read(cid).answer,'three');}finally{fs.closeSync(fd);}
 read(cid);
 fs.writeFileSync(file,line(input)+answer(1,'one'));fs.utimesSync(file,1000,1000);assert.equal(read(cid).answer,'one');
 fs.writeFileSync(file,line(input)+answer(1,'new'));fs.utimesSync(file,2000,2000);assert.equal(read(cid).answer,'new');
 const before=reads.callCount();read(cid);assert.equal(reads.callCount(),before);
 assert.equal(read(cid,true).answer,'new');assert.equal(reads.callCount(),before+1);
 fs.unlinkSync(file);assert.deepEqual(read(cid),{});
});

test('a transcript tail that starts inside a line and a character still parses',()=>{
 const root=createTestDirectory(),tail=line(input)+answer(1,'最新');
 for(let pad=0;pad<3;pad++){
  transcript(root,cid,line({type:'TOOL_CALL',content:'字'.repeat(100000)+'x'.repeat(pad)})+tail);
  assert.equal(createTurnReader(root)(cid).answer,'最新');
 }
});

test('the transcript cache keeps at most 256 conversations',t=>{
 const root=createTestDirectory(),read=createTurnReader(root);
 for(let i=0;i<=256;i++)transcript(root,uuid(i),line(input)+answer(1,'a'+i));
 const reads=t.mock.method(fs,'readSync').mock;
 for(let i=0;i<=256;i++)assert.equal(read(uuid(i)).answer,'a'+i);
 assert.equal(reads.callCount(),257);
 read(uuid(256));assert.equal(reads.callCount(),257);
 read(uuid(0));assert.equal(reads.callCount(),258);
});

test('polling publishes appended progress once, and hook boundaries always bypass the cache',t=>{
 const root=createTestDirectory(),reader=createTurnReader(root),fresh:boolean[]=[];
 const file=transcript(root,cid,line(input)+answer(1,'one')),reads=t.mock.method(fs,'readSync').mock;
 const hub=new EventHub(createTestDirectory(),(id,now=false)=>{fresh.push(now);return reader(id,now);});
 const progress=()=>hub.snapshot().events.filter(e=>(e.value as any).event==='PublicProgress').map(e=>(e.value as any).public);
 const hook={version:1,id:'run',cid,at:1000,event:'PreInvocation',source:'hook'};
 hub.accept(hook);for(let i=0;i<5;i++)hub.pollPublic(1100+i);
 assert.equal(reads.callCount(),1);assert.deepEqual(progress(),['one']);
 fs.appendFileSync(file,answer(2,'two'));hub.pollPublic(1200);hub.pollPublic(1300);
 assert.equal(reads.callCount(),2);assert.deepEqual(progress(),['one','two']);
 hub.accept({...hook,id:'stop',at:1400,event:'Stop',fullyIdle:true});
 assert.equal(reads.callCount(),3);assert.equal(fresh.shift(),true);assert.equal(fresh.pop(),true);assert.ok(fresh.length>=7&&!fresh.includes(true));hub.close();
});

test('a turn longer than the tail keeps its answer for hooks and the polls after Stop, but not for every poll',t=>{
 const root=createTestDirectory(),reader=createTurnReader(root),filler=(n:number)=>Array.from({length:n},(_,i)=>line({type:'TOOL_CALL',step_index:i+1,content:'x'.repeat(1000)})).join('');
 const file=transcript(root,cid,line({type:'USER_INPUT',step_index:0,content:'PRIVATE'})+filler(600)+answer(700,'final'));
 const reads=t.mock.method(fs,'readSync').mock;
 assert.deepEqual(reader(cid),{});assert.equal(reads.callCount(),1);
 assert.equal(reader(cid,false,true).answer,'final');assert.equal(reads.callCount(),4);
 reader(cid);reader(cid,false,true);assert.equal(reads.callCount(),4);
 const calls:boolean[]=[],hub=new EventHub(createTestDirectory(),(id,fresh,deep=false)=>{calls.push(deep);return reader(id,fresh,deep);});
 const hook={version:1,id:'run',cid,at:1000,event:'PostToolUse',source:'hook'};
 hub.accept(hook);hub.pollPublic(1100);assert.ok(calls.length&&!calls.includes(true));calls.length=0;hub.accept({...hook,id:'stop',at:2000,event:'Stop',fullyIdle:true});
 assert.equal((hub.snapshot().events.at(-1)!.value as any).public,'final');
 fs.appendFileSync(file,answer(701,'later'));hub.pollPublic(3000);
 assert.equal((hub.snapshot().events.at(-1)!.value as any).public,'later');assert.ok(!calls.includes(false));hub.close();
 // A shorter replacement must not reuse the longer turn.
 transcript(root,cid,answer(900,'other'));assert.deepEqual(reader(cid,true,true),{});
});

test('a turn boundary beyond 4 MB, or an unfinished last line, still yields no answer',t=>{
 const root=createTestDirectory(),reader=createTurnReader(root),filler=line({type:'TOOL_CALL',step_index:1,content:'x'.repeat(1024*1024)});
 transcript(root,cid,line(input)+filler.repeat(4)+answer(9,'too far'));
 const reads=t.mock.method(fs,'readSync').mock;
 assert.deepEqual(reader(cid,true,true),{});assert.equal(reads.callCount(),5);
 transcript(root,cid,line(input)+filler+answer(9,'partial')+'{"type":"USER_IN');assert.deepEqual(reader(cid,true,true),{});
 transcript(root,cid,line(input)+filler+answer(9,'near'));assert.equal(reader(cid,true,true).answer,'near');
});

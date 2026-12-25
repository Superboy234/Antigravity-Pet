import assert from 'node:assert/strict';
import test from 'node:test';
import {listActivities,type ActivityInputs} from '../activity-list';
import {ERROR_TTL,initial,type Activity,type Conversation} from '../core';

const cid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const now=1_000_000_000_000,hour=3600000;
const question=(n:number,permissionTarget?:string)=>({cid:cid(n),id:'q'+n,question:'?',permissionTarget,options:[]});
const inputs=(extra:Partial<ActivityInputs>={}):ActivityInputs=>({cap:{questionAnswer:true,permissionAnswer:true},
 questions:new Map(),attempted:new Map(),answering:new Set(),dismissed:new Map(),completedTools:new Map(),...extra});
function world(...rows:Array<[number,Activity,number,Partial<Conversation>?]>){
 const s=initial();
 for(const [n,state,age,extra] of rows)s.conversations[cid(n)]={cid:cid(n),state,at:now-age,source:'hook',title:'t'+n,answer:'',caption:'c'+n,draft:'',unread:false,dismissedAt:0,history:[],...extra};
 return s;
}
const numbers=(list:Array<{cid:string}>)=>list.map(item=>Number(item.cid.slice(-3)));

test('permissions come first, then questions and waits, errors, running work and unread results',()=>{
 const s=world([1,'done',10,{unread:true}],[2,'working',10],[3,'error',10],[4,'waiting',20],[5,'waiting',30],[6,'waiting',40],[7,'idle',1],[8,'unknown',1]);
 const list=listActivities(s,inputs({questions:new Map([[cid(5),question(5)],[cid(6),question(6,'C:\\x')]])}),now);
 assert.deepEqual(numbers(list),[6,4,5,3,2,1]);
 assert.deepEqual([...new Set(list.map(item=>item.count))],[6]);
 assert.equal(list[0].question?.id,'q6');assert.equal(list[1].question,undefined);
});

test('within one priority the primary conversation leads, then the newest',()=>{
 const s=world([1,'working',30],[2,'thinking',20],[3,'working',10]);
 assert.deepEqual(numbers(listActivities(s,inputs(),now)),[3,2,1]);
 assert.deepEqual(numbers(listActivities(s,inputs({primary:cid(1)}),now)),[1,3,2]);
 // It never overtakes something more urgent.
 s.conversations[cid(3)].state='waiting';
 assert.deepEqual(numbers(listActivities(s,inputs({primary:cid(1)}),now)),[3,1,2]);
});

test('waits last a day, errors an hour and unread results a week',()=>{
 const cases:Array<[Activity,number]>=[['waiting',24*hour],['error',ERROR_TTL],['done',7*24*hour]];
 for(const [state,ttl] of cases){
  assert.equal(listActivities(world([1,state,ttl,{unread:true}]),inputs(),now).length,1,state);
  assert.equal(listActivities(world([1,state,ttl+1,{unread:true}]),inputs(),now).length,0,state);
 }
 // A wait counts from when it last asked for attention.
 assert.equal(listActivities(world([1,'waiting',48*hour,{attentionAt:now-hour}]),inputs(),now).length,1);
 // Running work has no age limit here.
 assert.equal(listActivities(world([1,'working',48*hour]),inputs(),now).length,1);
});

test('read results and handled errors stay away unless a notice is still open',()=>{
 const s=world([1,'done',10],[2,'error',10,{handledAt:now}]);
 assert.deepEqual(listActivities(s,inputs(),now),[]);
 s.notices=[1,2].map(n=>({id:'n'+n,cid:cid(n),at:now,kind:'done',title:'',caption:''}));
 assert.deepEqual(numbers(listActivities(s,inputs(),now)),[2,1]);
});

test('a dismissed conversation returns only with a question that can be answered here',()=>{
 const s=world([1,'waiting',10],[2,'working',10]),dismissed=new Map([[cid(1),{}],[cid(2),{}]]);
 assert.deepEqual(listActivities(s,inputs({dismissed}),now),[]);
 const questions=new Map([[cid(1),question(1)]]);
 assert.deepEqual(numbers(listActivities(s,inputs({dismissed,questions}),now)),[1]);
 assert.deepEqual(listActivities(s,inputs({dismissed,questions,cap:{questionAnswer:false,permissionAnswer:true}}),now),[]);
 assert.deepEqual(listActivities(s,inputs({dismissed,questions,attempted:new Map([[cid(1),'q1']])}),now),[]);
 assert.deepEqual(numbers(listActivities(s,inputs({dismissed,questions,attempted:new Map([[cid(1),'older']])}),now)),[1]);
});

test('an unanswerable or already answered question leaves the plain wait',()=>{
 const s=world([1,'waiting',10]),questions=new Map([[cid(1),question(1,'C:\\x')]]);
 const shown=(extra:Partial<ActivityInputs>)=>listActivities(s,inputs({questions,...extra}),now)[0];
 assert.equal(shown({}).question?.id,'q1');
 assert.equal(shown({cap:{questionAnswer:true,permissionAnswer:false}}).question,undefined);
 assert.equal(shown({attempted:new Map([[cid(1),'q1']])}).question,undefined);
});

test('each row carries its own progress, and excluded conversations are left out',()=>{
 const s=world([1,'working',10],[2,'waiting',10,{title:''}],[3,'working',10]);
 s.settings.excluded=[cid(3)];
 const tools=new Map([[cid(1),'tool'],[cid(2),'tool']]);
 const [wait,work]=listActivities(s,inputs({completedTools:tools,answering:new Set([cid(2)]),opening:cid(1)}),now);
 assert.deepEqual([wait.cid,wait.title,wait.tool,wait.answering,wait.opening],[cid(2),'未命名對話',undefined,true,false]);
 assert.deepEqual([work.cid,work.title,work.caption,work.tool,work.answering,work.opening],[cid(1),'t1','c1','tool',false,true]);
});

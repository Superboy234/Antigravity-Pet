import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {ContextStore} from '../context';import {BridgeService} from '../service';

const cid='00000000-0000-4000-8000-000000000003',workspace='file:///C:/fixture';
const size=(store:ContextStore)=>((store as any).entries as Map<string,unknown>).size;
function searchable(rows:()=>any[]){
 return new ContextStore({configured:true,async call(method:string){
  if(method==='GetConversationMetadata')return {metadata:{workspaceUris:[workspace]}} as any;
  return (method==='SearchFiles'?{results:rows()}:{}) as any;
 }});
}

test('search candidates make room by age and never displace attachments, folders or configured prompts',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const folder=createTestDirectory(),file=path.join(folder,'fixture.txt');fs.writeFileSync(file,'fixture');
 let next=0,fixed:any[]|undefined;
 const store=searchable(()=>fixed??Array.from({length:30},()=>({absoluteUri:`${workspace}/f${next++}.ts`})));
 const attached=await store.attach('a','file',file),picked=await store.attach('a','folder',folder);
 const search=()=>{t.mock.timers.tick(1000);return store.candidates('a',{kind:'file',query:'f',cid});};
 const first=await search(),second=await search();
 for(let i=0;i<20;i++)await search();
 // Seeing the first page again makes it newer than the second one.
 fixed=Array.from({length:30},(_,i)=>({absoluteUri:`${workspace}/f${i}.ts`}));
 assert.deepEqual((await search()).map(item=>item.id),first.map(item=>item.id));
 fixed=undefined;
 for(let i=0;i<13;i++)await search();
 assert.equal(size(store),1000);
 assert.throws(()=>store.resolve('a',[second[0].id]),/context-expired/);
 assert.equal(store.resolve('a',[first[0].id]).items.length,1);
 for(let i=0;i<40;i++)assert.equal((await search()).length,30);
 assert.equal(size(store),1000);
 assert.equal(store.resolve('a',[attached.id]).media.length,1);assert.equal(store.resolve('a',[picked.id]).items.length,1);
 assert.equal(store.resolve('b',[(await store.attach('b','folder',folder)).id]).items.length,1);
});

test('eviction prefers the requesting owner and the store still refuses when nothing is replaceable',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const folder=createTestDirectory();
 let next=0;const store=searchable(()=>[{absoluteUri:`${workspace}/f${next++}.ts`}]);
 const find=async(owner:string)=>{t.mock.timers.tick(1);return (await store.candidates(owner,{kind:'file',query:'f',cid}))[0];};
 const other=await find('b'),own=await find('a');
 for(let i=0;i<998;i++)await store.attach('a','folder',folder);
 assert.equal(size(store),1000);await find('a');
 assert.equal(store.resolve('b',[other.id]).items.length,1);assert.throws(()=>store.resolve('a',[own.id]),/context-expired/);
 await store.attach('a','folder',folder);await store.attach('a','folder',folder);
 await assert.rejects(store.attach('a','folder',folder),/context-limit/);
});

test('a file found again with query-dependent fields keeps one entry and its newest native row',async()=>{
 let score=0;const uri=`${workspace}/same.ts`,store=searchable(()=>[{absoluteUri:uri,score:++score}]);
 const ids=new Set<string>();
 for(let i=0;i<5;i++)ids.add((await store.candidates('a',{kind:'file',query:'s'.repeat(i+1),cid}))[0].id);
 assert.equal(ids.size,1);assert.equal(size(store),1);
 assert.deepEqual(store.resolve('a',[...ids]).items,[{item:{file:{absoluteUri:uri,score:5}}}]);
});

test('expired attachment bytes are released by the health tick or the next lookup',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const file=path.join(createTestDirectory(),'fixture.txt');fs.writeFileSync(file,'fixture');
 const service=new BridgeService(createTestDirectory(),{configured:false,call:async()=>({}) as any});t.after(()=>service.close());
 const store=service.contexts,old=await store.attach('a','file',file);
 t.mock.timers.tick(3_600_000);await service.refreshNative();assert.equal(size(store),1);
 t.mock.timers.tick(1);await service.refreshNative();assert.equal(size(store),0);
 assert.throws(()=>store.resolve('a',[old.id]),/context-expired/);
 const next=await store.attach('a','file',file);
 assert.throws(()=>store.resolve('b',[next.id]),/context-expired/);assert.equal(size(store),1);
 t.mock.timers.tick(3_600_001);assert.throws(()=>store.resolve('a',[next.id]),/context-expired/);assert.equal(size(store),0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ContextStore,type RpcClient} from '../context';
import {OUTSIDE_PROJECT} from '../projects';
import type {ContextItem} from '../protocol';
import {createTestDirectory} from './scratch';

const local={projectId:OUTSIDE_PROJECT,workspaceUris:[],cascadeConfig:{}};

test('a short clip padded to WebM is attached as WebM or rejected before it can be queued',async()=>{
 const data=createTestDirectory(),file=path.join(data,'short clip.MP4');
 fs.writeFileSync(file,'isolated');
 // Stands in for prepareVideoAttachment, whose sub-second branch returns WebM. No media tool runs.
 let padded=true;
 const store=new ContextStore({configured:false,call:async()=>({}) as any},undefined,async(_bytes,extension)=>({
  mimeType:padded?'video/webm':'video/'+extension,durationSeconds:1,inlineData:'eA==',thumbnail:'eA==',
 }));
 const send=(id:string,extensions:string[])=>store.prepare('peer',[id],extensions,new Set(['context.file']),local,false,true);
 const outcome=await store.attach('peer','file',file,['mp4']).then(
  item=>send(item.id,['mp4']).then(()=>'sendable',error=>'send:'+error.message),error=>'attach:'+error.message);
 assert.equal(outcome,'attach:media-type-unverified');

 const clip=await store.attach('peer','file',file,['mp4','webm']);
 assert.equal(clip.label,'short clip.MP4');
 const [{mediaId,...media}]=(await send(clip.id,['webm'])).media;
 assert.ok(mediaId);
 assert.deepEqual(media,{mimeType:'video/webm',durationSeconds:1,inlineData:'eA==',thumbnail:'eA==',
  displayName:'short_clip.webm',description:'short clip.MP4'});

 padded=false;
 const whole=await store.attach('peer','file',file,['mp4']);
 assert.equal((await send(whole.id,['mp4'])).media[0].displayName,'short_clip.MP4');
});

// Every conversation search returns 30 results that no earlier search returned.
const searchRpc=():RpcClient=>({configured:true,async call(method:string){
 if(method==='SearchConversations')return {results:Array.from({length:30},()=>({cascadeId:randomUUID(),title:'t'}))} as any;
 if(method==='ListMcpPrompts')return {prompts:[{serverName:'notes',name:'fixture',arguments:[{name:'subject',required:true}]}]} as any;
 return {} as any;
}});
const search=(store:ContextStore,owner:string,index:number)=>store.candidates(owner,{kind:'mention',query:'conversation:'+index});
const code=(work:Promise<unknown>)=>work.then(()=>'ok',error=>(error as Error).message);
const ids=(items:ContextItem[])=>items.map(item=>item.id);

test('search results past the entry cap replace the oldest ones instead of blocking every connection',async()=>{
 const store=new ContextStore(searchRpc());
 const oldest=await search(store,'pet',0);
 for(let i=1;i<33;i++)await search(store,'pet',i);
 let newest:ContextItem[]=[];
 assert.deepEqual([
  await code(search(store,'pet',33).then(items=>{newest=items;})),
  await code(store.attach('other','folder',createTestDirectory())),
 ],['ok','ok']);
 assert.equal(store.resolve('pet',ids(newest)).items.length,30);
 assert.throws(()=>store.resolve('pet',[oldest[0].id]),/context-expired/);
 assert.equal(store.resolve('pet',[oldest[29].id]).items.length,1);
});

test('attachments and configured prompts are never dropped to make room',async()=>{
 const data=createTestDirectory(),file=path.join(data,'note.txt');
 fs.writeFileSync(file,'fixture');
 const store=new ContextStore(searchRpc());
 const folder=await store.attach('pet','folder',data),note=await store.attach('pet','file',file,['txt']);
 const [draft]=await store.candidates('pet',{kind:'operation',query:''});
 const prompt=store.configurePrompt('pet',draft.id,{subject:'fixture'});
 const kept=()=>store.resolve('pet',[folder.id,note.id,prompt.id]);
 for(let i=0;i<40;i++)await search(store,'pet',i);
 assert.equal(kept().items.length,2);
 assert.equal(kept().media.length,1);
 assert.throws(()=>store.resolve('pet',[draft.id]),/context-expired/);
 // With nothing but attachments left, the cap is reported as before.
 for(let i=0;i<997;i++)await store.attach('other','folder',data);
 assert.deepEqual([await code(store.attach('other','folder',data)),await code(search(store,'pet',40))],
  ['context-limit','context-limit']);
 assert.equal(kept().items.length,2);
});

test('a connection recycles its own search results first and never the ones it is returning',async()=>{
 const store=new ContextStore(searchRpc());
 const quiet=await search(store,'quiet',0),busy=await search(store,'busy',0);
 for(let i=1;i<33;i++)await search(store,'busy',i);
 assert.equal(store.resolve('quiet',ids(quiet)).items.length,30);
 assert.throws(()=>store.resolve('busy',[busy[0].id]),/context-expired/);
 // A connection with nothing of its own takes the oldest results of the others.
 const arrived=await search(store,'new',0);
 assert.equal(store.resolve('new',ids(arrived)).items.length,30);
 assert.throws(()=>store.resolve('quiet',[quiet[0].id]),/context-expired/);
});

test('a conversation found again by another search is checked with that search when it is sent',async()=>{
 const cascadeId=randomUUID();
 let recent=true;
 const store=new ContextStore({configured:true,async call(method:string,body:any){
  if(method!=='SearchConversations')return {} as any;
  return {results:body.query==='foo'||recent?[{cascadeId,title:'foo'}]:[]} as any;
 }});
 const verified=new Set(['context.mention.conversation']),options={desktop231:true,verifiedOperations:verified};
 const find=(query:string)=>store.candidates('pet',{kind:'mention',query},options);
 const send=(id:string)=>code(store.prepare('pet',[id],['txt'],verified,local,false,true));
 const [listed]=await find('conversation:');
 assert.equal(await send(listed.id),'ok');
 // Newer conversations push it out of the unfiltered list.
 recent=false;
 assert.equal(await send(listed.id),'native-context-changed');
 const [found]=await find('conversation:foo');
 assert.equal(await send(found.id),'ok');
});

test('file search offers every project folder and only counts rows that can be offered',async()=>{
 const a='file:///C:/fixture-a',b='file:///C:/fixture-b',cid=randomUUID();
 let inB:any[]=[{absoluteUri:b+'/target.txt',numFiles:1}];
 const store=new ContextStore({configured:true,async call(method:string,body:any){
  if(method==='GetConversationMetadata')return {metadata:{projectId:randomUUID(),workspaceUris:[a,b]}} as any;
  if(method!=='SearchFiles')return {} as any;
  return {results:body.workspaceUri===b?inB:Array.from({length:30},(_,i)=>({absoluteUri:`${a}/target-${i}.txt`,numFiles:1}))} as any;
 }});
 const labels=async(options={})=>(await store.candidates('pet',{kind:'mention',query:'target',cid},options)).map(item=>item.label);
 const files=await labels();
 assert.equal(files.length,30);
 assert.ok(files.includes('target.txt'),'the second folder is missing');
 assert.deepEqual(files.filter(label=>label!=='target.txt'),Array.from({length:29},(_,i)=>`target-${i}.txt`));

 inB=[{absoluteUri:b+'/target',numFiles:2}];
 assert.deepEqual(await labels({desktop231:true,verifiedOperations:new Set(['context.mention.folder'])}),['target']);
});

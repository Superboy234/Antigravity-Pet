import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {BridgeService} from '../service';
import {registerConversation} from '../conversation-create';
import {DESKTOP_229_HASH} from '../version';
import {createTestDirectory} from './scratch';

const cid='00000000-0000-4000-8000-000000000003';
const loneSurrogate=/\p{Surrogate}/u;
// The 120th UTF-16 code unit is the first half of the emoji.
const text='a'.repeat(119)+'😀 and the rest';

test('the native summary is shortened between characters, never inside one',async()=>{
 const summaries:string[]=[];
 const rpc={configured:true,async call(method:string,body:any){
  if(method==='JetboxWriteSummary')summaries.push(body.summary.summary);
  return {} as any;
 }};
 for(const value of [text,'字'.repeat(200),'short  \n text',''])await registerConversation(rpc,cid,value,[]);
 assert.deepEqual(summaries.map(summary=>loneSurrogate.test(summary)),[false,false,false,false]);
 assert.deepEqual(summaries,['a'.repeat(119)+'😀','字'.repeat(120),'short text','New conversation']);
});

test('a first message with an emoji at the summary limit is still sent',async()=>{
 const sent:string[]=[];
 const rpc={configured:true,async call(method:string,body:any){
  // Protobuf JSON does not accept a lone surrogate.
  if(/\\ud[89a-f]/.test(JSON.stringify(body)))throw Error('rpc-http-400');
  if(method==='ListProjects')return {projectIds:[]};
  if(method==='GetUserSettings')return {userSettings:{lastSelectedCascadeModel:246}};
  if(method==='StartCascade')return {cascadeId:cid};
  if(method==='GetConversationMetadata')return {metadata:{projectId:'outside-of-project'}};
  if(method==='SendUserCascadeMessage')sent.push(body.items.at(-1).text);
  return {};
 }};
 const service=new BridgeService(createTestDirectory(),rpc as any,undefined,true,async()=>DESKTOP_229_HASH);
 await service.initialize();
 try{
  const receipt=await service.handle({apiVersion:1,id:randomUUID(),op:'chat.create',params:{text}},'owner');
  assert.deepEqual([receipt.status,receipt.code],['confirmed','accepted-by-antigravity']);
  assert.deepEqual(sent,[text]);
 }finally{service.close();}
});

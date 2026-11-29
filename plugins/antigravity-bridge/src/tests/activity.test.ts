import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {activityCids,publicActivity} from '../activity';import {BridgeService} from '../service';import {DESKTOP_229_HASH} from '../version';import {randomUUID} from 'node:crypto';
const cid='00000000-0000-4000-8000-000000000003',other='00000000-0000-4000-8000-000000000004';

test('native activity reads only explicit CID scalar fields, never adjacent private getters',()=>{
 const row:any={status:'CASCADE_RUN_STATUS_RUNNING',notFullyIdle:true,backgroundTaskCount:3,lastModifiedTime:'2026-11-07T00:00:00.125Z'};
 for(const key of ['summary','title','waitingSteps','errorDetails','trajectoryMetadata','annotations','activeHook'])Object.defineProperty(row,key,{get(){throw Error('private-field-touched');}});
 const updates:any={[cid]:row};Object.defineProperty(updates,other,{get(){throw Error('other-conversation-touched');}});
 const values=publicActivity({updates},[cid],1000);assert.equal(values[0].state,'working');assert.equal(values[0].backgroundTaskCount,3);assert.equal(values[0].modifiedAt,Date.parse(row.lastModifiedTime));assert.equal(JSON.stringify(values).includes('private'),false);
});

test('notification targets follow verified parents without exporting their activity or using fork ancestry',()=>{
 const root='00000000-0000-4000-8000-000000000005';
 const updates={
  [cid]:{status:1,trajectoryMetadata:{nestingDepth:2,parentConversationId:other}},
  [other]:{status:2,trajectoryMetadata:{nestingDepth:1,parentConversationId:root}},
  [root]:{status:2,annotations:{title:' Parent conversation '},waitingSteps:[{private:'SECRET'}]},
 };
 const inspect=(rows:object)=>publicActivity({updates:rows},[cid],1000,true);
 assert.deepEqual(inspect(updates),[{cid,source:'native-summary',observedAt:1000,present:true,state:'idle',mode:'inactive',status:1,noticeTarget:{cid:root,title:'Parent conversation'}}]);
 assert.equal(publicActivity({updates},[cid],1000)[0].noticeTarget,undefined);
 assert.equal(inspect({...updates,[root]:undefined})[0].noticeTarget,undefined);
 assert.equal(inspect({...updates,[root]:{trajectoryMetadata:{parentConversationId:cid}}})[0].noticeTarget,undefined);
 assert.equal(inspect({...updates,[cid]:{forkParentConversationId:root}})[0].noticeTarget?.cid,cid);
});

test('native active flags outrank old error; idle, missing and interruption never become a new done event',()=>{
 const inspect=(row:any)=>publicActivity({updates:{[cid]:row}},[cid],1000)[0];
 assert.equal(inspect({status:2,latestExecutorTerminationReason:1}).state,'working');
 assert.equal(inspect({status:1,latestExecutorTerminationReason:'EXECUTOR_TERMINATION_REASON_ERROR'}).state,'error');
 assert.equal(inspect({status:1,notFullyIdle:true,backgroundTaskCount:2}).mode,'background');
 assert.equal(inspect({status:1,hasRunningSubagents:true}).mode,'subagents');
 assert.equal(inspect({status:3}).mode,'canceling');assert.equal(inspect({status:2,killed:true}).state,'unknown');assert.equal(inspect({status:2,interrupted:true}).state,'working');
 assert.equal(inspect({status:1,hasActiveChildren:true,backgroundTaskCount:5}).state,'idle');assert.equal(inspect({}).state,'unknown');assert.equal(publicActivity({updates:{}},[cid])[0].state,'unknown');
 assert.equal(inspect({status:1,lastModifiedTime:{seconds:'1000',nanos:123000000}}).modifiedAt,1000123);assert.equal(inspect({status:1,lastModifiedTime:'SECRET'}).modifiedAt,undefined);
});

test('native waiting exports only a blocked state and never reads any waiting step',()=>{
 const waiting:any[]=[];
 Object.defineProperty(waiting,0,{get(){throw Error('waiting-element-read');}});
 const inspect=(state:any)=>publicActivity({updates:{[cid]:{status:1,waitingSteps:waiting,...state}}},[cid],1000)[0];
 assert.deepEqual(inspect({}),{cid,source:'native-summary',observedAt:1000,present:true,state:'waiting',mode:'blocked',status:1});
 assert.equal(inspect({status:3}).mode,'canceling');
 assert.equal(inspect({killed:true}).mode,'interrupted');
 assert.equal(inspect({waitingSteps:[]}).state,'idle');
});

test('activity inspection validates bounded CIDs and pins native readonly capability to the shipped version',async()=>{
 for(const cids of [[],[other,'bad'],Array(33).fill(cid),null])assert.throws(()=>activityCids(cids));assert.deepEqual(activityCids([cid,cid]),[cid]);
 let reads=0;const rpc={configured:true,call:async()=>({projectIds:[]}) as any,activitySnapshot:async(cids:string[])=>{reads++;return publicActivity({updates:{[cid]:{status:2}}},cids);}};
 const service=new BridgeService(createTestDirectory(),rpc,undefined,false,async()=>DESKTOP_229_HASH);await service.initialize();
 try{const r=await service.handle({apiVersion:1,id:randomUUID(),op:'activity.inspect',params:{cids:[cid]}},'a');assert.equal(r.status,'confirmed');assert.equal(reads,1);assert.equal((r.value as any)[0].state,'working');const bad=await service.handle({apiVersion:1,id:randomUUID(),op:'activity.inspect',params:{cids:['bad']}},'a');assert.equal(bad.status,'failed');assert.equal(reads,1);}finally{service.close();}
 const unknown=new BridgeService(createTestDirectory(),rpc,undefined,false,async()=>undefined);await unknown.initialize();try{assert.equal(unknown.capabilities().capabilities['activity.read'].state,'unavailable');}finally{unknown.close();}
});

import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {RpcClient} from '../context';
import {pendingQuestion} from '../questions';
import {BridgeService} from '../service';
import {DESKTOP_229_HASH} from '../version';

const cid='00000000-0000-4000-8000-000000000003';
const trajectoryId='00000000-0000-4000-8000-000000000004';
const sourceTrajectoryStepInfo={cascadeId:cid,trajectoryId,stepIndex:11};
const question={question:'Pick one',options:[{id:'1',text:'Alpha'},{id:'2',text:'Beta'}]};
const step={status:9,metadata:{sourceTrajectoryStepInfo},requestedInteraction:{askQuestion:{questions:[question]}}};
const summary=(stepValue:unknown)=>({updates:{[cid]:{waitingSteps:[{step:stepValue}]}}});

test('only the native single-question wait shape can produce quick choices',()=>{
 const pending=pendingQuestion(summary(step),cid)!;
 assert.deepEqual(pending.view.options,question.options);
 assert.equal(pendingQuestion(summary({...step,status:2}),cid),undefined);
 assert.equal(pendingQuestion(summary({...step,requestedInteraction:{permission:{}}}),cid),undefined);
 assert.equal(pendingQuestion(summary({...step,requestedInteraction:{askQuestion:{questions:[{...question,isMultiSelect:true}]}}}),cid),undefined);
 assert.notEqual(pendingQuestion(summary({...step,metadata:{sourceTrajectoryStepInfo:{...sourceTrajectoryStepInfo,stepIndex:12}}}),cid)?.view.id,pending.view.id);
});

test('revalidates the selected step, confirms the native receipt, and blocks a repeat after restart',async()=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'pet-questions-'));
 const pending=pendingQuestion(summary(step),cid)!;
 let attempts=0;
 const rpc:RpcClient={configured:true,activitySnapshot:async()=>[],questionSnapshot:async()=>pending,
  async call<T>(method:string,request:unknown){
   if(method==='ListProjects')return {projectIds:[]} as T;
   if(method==='HandleCascadeUserInteraction'){
    attempts++;
    assert.deepEqual(request,{cascadeId:cid,interaction:{trajectoryId,stepIndex:11,askQuestion:{responses:[{...question,selectedOptionIds:['2']}],cancelled:false}}});
    return {} as T;
   }
   assert.equal(method,'GetCascadeTrajectorySteps');
   return {steps:[{...step,status:3,completedInteractions:[{response:{trajectoryId,stepIndex:11,askQuestion:{responses:[{question:question.question,selectedOptionIds:['2']}]}}}]}]} as T;
  },
 };
 const make=async()=>{const service=new BridgeService(data,rpc,undefined,false,async()=>DESKTOP_229_HASH);await service.initialize();return service;};
 let service=await make();
 const answer=(id:string,optionId:string)=>service.handle({apiVersion:1,op:'question.answer',id:randomUUID(),params:{cid,id,optionId}},'pet');
 try{
  assert.equal((await answer(pending.view.id,'2')).code,'question-unverified');
  fs.writeFileSync(path.join(data,'validated-capabilities.json'),JSON.stringify({apiVersion:1,bridgeVersion:'0.3.0',appVersion:'2.29.0',appHash:DESKTOP_229_HASH,capabilities:['question.answer']}));
  assert.equal((await answer('a'.repeat(64),'2')).code,'question-changed');
  const answers=await Promise.all([answer(pending.view.id,'2'),answer(pending.view.id,'2')]);
  assert.equal(answers.filter(result=>result.code==='same-step-confirmed').length,1);
  service.close();service=await make();
  assert.equal((await answer(pending.view.id,'1')).status,'unknown');
  assert.equal(attempts,1);
 }finally{service.close();fs.rmSync(data,{recursive:true,force:true});}
});

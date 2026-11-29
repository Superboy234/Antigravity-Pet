import {createHash} from 'node:crypto';
import type {RpcClient} from './context';
import {UUID,type QuestionView} from './protocol';

export interface PendingQuestion {
 view: QuestionView;
 attempt: string;
 trajectoryId: string;
 stepIndex: number;
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function pendingQuestion(raw: any, cid: string): PendingQuestion | undefined {
 const row = raw?.updates && Object.getOwnPropertyDescriptor(raw.updates, cid)?.value;
 if (!row || row.cloud !== undefined && row.cloud !== false || row.killed || row.interrupted ||
     row.status === 3 || row.status === 'CASCADE_RUN_STATUS_CANCELING' ||
     !Array.isArray(row.waitingSteps) || row.waitingSteps.length !== 1) return;
 const step = row.waitingSteps[0]?.step;
 if (step?.status !== 9 && step?.status !== 'CORTEX_STEP_STATUS_WAITING') return;
 const {cascadeId,trajectoryId,stepIndex = 0} = step.metadata?.sourceTrajectoryStepInfo ?? {};
 if (cascadeId !== cid || typeof trajectoryId !== 'string' || !UUID.test(trajectoryId) ||
     !Number.isSafeInteger(stepIndex) || stepIndex < 0 || stepIndex > 0xffffffff) return;
 const questions = step.requestedInteraction?.askQuestion?.questions;
 if (!Array.isArray(questions) || questions.length !== 1) return;
 const {question,options,isMultiSelect} = questions[0] ?? {};
 if (isMultiSelect || typeof question !== 'string' || !question.trim() || question.length > 500 ||
     !Array.isArray(options) || options.length < 2 || options.length > 6 || options.some(option =>
       typeof option?.id !== 'string' || !option.id || option.id.length > 100 ||
       typeof option.text !== 'string' || !option.text.trim() || option.text.length > 160)) return;
 const choices = options.map(({id,text}) => ({id,text}));
 if (new Set(choices.map(option => option.id)).size !== choices.length) return;
 const attempt = hash([cid,trajectoryId,stepIndex]);
 return {view:{cid,id:hash([attempt,question,choices]),question,options:choices},attempt,trajectoryId,stepIndex};
}

export async function submitQuestion(rpc: RpcClient, pending: PendingQuestion, optionId: string): Promise<boolean> {
 const {view,trajectoryId,stepIndex} = pending;
 // A transport failure can still mean the answer arrived. Always check the
 // native receipt, and never repeat the mutation on this step.
 await rpc.call('HandleCascadeUserInteraction',{cascadeId:view.cid,interaction:{trajectoryId,stepIndex,askQuestion:{
  responses:[{question:view.question,options:view.options,selectedOptionIds:[optionId]}],cancelled:false,
 }}},8000).catch(()=>undefined);
 for (let i=0;i<6;i++) {
  const page=await rpc.call('GetCascadeTrajectorySteps',{cascadeId:view.cid,stepOffset:stepIndex,trajectoryVerbosity:2},1800).catch(()=>undefined);
  const step=page?.steps?.find((row:any)=>{
   const source=row?.metadata?.sourceTrajectoryStepInfo;
   return source?.cascadeId===view.cid&&source.trajectoryId===trajectoryId&&(source.stepIndex??0)===stepIndex;
  });
  if (step?.status===3||step?.status==='CORTEX_STEP_STATUS_DONE') {
   const receipt=step.completedInteractions?.find((entry:any)=>{
    const response=entry?.response;
    return response?.trajectoryId===trajectoryId&&(response.stepIndex??0)===stepIndex&&response.askQuestion&&!response.askQuestion.cancelled;
   })?.response?.askQuestion?.responses;
   const selected=receipt?.find((entry:any)=>entry?.question===view.question)?.selectedOptionIds;
   return Array.isArray(selected)&&selected.length===1&&selected[0]===optionId;
  }
  await new Promise(resolve=>setTimeout(resolve,400));
 }
 return false;
}

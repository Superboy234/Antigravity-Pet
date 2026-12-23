import {createHash} from 'node:crypto';
import type {RpcClient} from './context';
import {UUID,type QuestionView} from './protocol';

export const COMMAND_PERMISSION_PROOF='permission.answer.command';
export const PERSISTENT_COMMAND_PERMISSION_PROOF='permission.answer.command.persist';
export const permissionOnce='PERMISSION_SCOPE_ONCE';
export const permissionGlobal='PERMISSION_SCOPE_GLOBAL';
export const permanentPermissionOption='allow-always';
const denied='deny';
const once='allow-once';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Used for commands only. What the card shows must be what runs, so refuse control and format characters,
// every separator except the ASCII space, the blank braille pattern and all characters that Unicode renders as nothing.
const displayable=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=2048&&
 !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|[^\P{Zs} ]/u.test(value);

export interface PendingPermission {
 view:QuestionView;
 attempt:string;
 trajectoryId:string;
 stepIndex:number;
}

export function pendingPermission(raw:any,cid:string):PendingPermission|undefined {
 const row=raw?.updates&&Object.getOwnPropertyDescriptor(raw.updates,cid)?.value;
 if(!row||row.cloud!==undefined&&row.cloud!==false||row.killed||row.interrupted||
    row.status===3||row.status==='CASCADE_RUN_STATUS_CANCELING'||!Array.isArray(row.waitingSteps)||row.waitingSteps.length!==1)return;
 const waiting=row.waitingSteps[0],step=waiting?.step,request=step?.requestedInteraction;
 if(step?.status!==9&&step?.status!=='CORTEX_STEP_STATUS_WAITING')return;
 const {cascadeId,trajectoryId,stepIndex=0}=step.metadata?.sourceTrajectoryStepInfo??{};
 if(cascadeId!==cid||typeof trajectoryId!=='string'||!UUID.test(trajectoryId)||
    !Number.isSafeInteger(stepIndex)||stepIndex<0||stepIndex>0xffffffff||(waiting.stepIndex??0)!==stepIndex)return;
 if(!request||Object.keys(request).length!==1)return;
 const permission=request.permission,target=permission?.resource?.target;
 if(permission?.resource?.action!=='command'||!displayable(target))return;
 const scopes:unknown=permission.approvalScopeFilter;
 if(scopes!==undefined&&!Array.isArray(scopes))return;
 const canAllowOnce=!scopes?.length||scopes.includes(permissionOnce)||scopes.includes(1);
 const suggestion=permission.persistSuggestionType;
 const trigger=permission.triggerSource?.type;
 const forced=trigger===6||typeof trigger==='string'&&/(?:^|_)FORCE_ASK_HOOK$/.test(trigger);
 const asks=(trigger===1||typeof trigger==='string'&&/(?:^|_)EFFECTIVE_GRANT$/.test(trigger))&&!!permission.triggerSource?.detail;
 const canPersist=(!scopes?.length||scopes.includes(permissionGlobal)||scopes.includes(4))&&
  suggestion!=='PERSIST_SUGGESTION_TYPE_BLOCKED'&&suggestion!==2&&!forced&&!asks;
 const suggested=(suggestion==='PERSIST_SUGGESTION_TYPE_SUGGESTED'||suggestion===1)&&permission.suggestedPersistPattern;
 const pattern=suggested||target;
 const permissionRule=canPersist&&displayable(pattern)?`command(${pattern})`:undefined;
 const attempt=hash([cid,trajectoryId,stepIndex]);
 const options:QuestionView['options']=[{id:denied,text:'拒絕'}];
 if(canAllowOnce)options.push({id:once,text:'僅允許這次'});
 if(permissionRule)options.push({id:permanentPermissionOption,text:'永遠允許',title:`全域永久允許 ${permissionRule}`});
 return {attempt,trajectoryId,stepIndex,view:{cid,id:hash([attempt,permission]),question:'指令執行權限',permissionTarget:target,permissionRule,options}};
}

export async function submitPermission(rpc:RpcClient,pending:PendingPermission,optionId:string):Promise<boolean> {
 if(!pending.view.options.some(option=>option.id===optionId))return false;
 const {view:{cid,permissionRule},trajectoryId,stepIndex}=pending,allow=optionId!==denied;
 const persistent=optionId===permanentPermissionOption;
 if(persistent&&!permissionRule)return false;
 const scope=persistent?permissionGlobal:permissionOnce;
 const persistGrants=persistent?{allow:[permissionRule],deny:[]}:undefined;
 await rpc.call('HandleCascadeUserInteraction',{cascadeId:cid,interaction:{trajectoryId,stepIndex,
  permission:{allow,scope,...(persistGrants&&{persistGrants})}}},8000).catch(()=>undefined);
 for(let i=0;i<6;i++){
  const page=await rpc.call('GetCascadeTrajectorySteps',{cascadeId:cid,stepOffset:stepIndex,trajectoryVerbosity:2},1800).catch(()=>undefined);
  const step=page?.steps?.find((row:any)=>{
   const source=row?.metadata?.sourceTrajectoryStepInfo;
   return source?.cascadeId===cid&&source.trajectoryId===trajectoryId&&(source.stepIndex??0)===stepIndex;
  });
  if(step?.status===3||step?.status==='CORTEX_STEP_STATUS_DONE'){
   const receipt=step.completedInteractions?.map((entry:any)=>entry.response).find((response:any)=>
     response?.trajectoryId===trajectoryId&&(response.stepIndex??0)===stepIndex&&response.permission);
   const permission=receipt?.permission;
   if(!permission||(permission.allow===true)!==allow||permission.scope!==scope||permission.editedTarget!==undefined)return false;
   if(!persistent)return !permission.persistGrants;
   const grants=permission.persistGrants;
   return !!grants&&Array.isArray(grants.allow)&&grants.allow.length===1&&grants.allow[0]===permissionRule&&
    Object.keys(grants).every(key=>key==='allow'||(key==='deny'||key==='ask')&&Array.isArray(grants[key])&&grants[key].length===0);
  }
  await new Promise(resolve=>setTimeout(resolve,400));
 }
 return false;
}

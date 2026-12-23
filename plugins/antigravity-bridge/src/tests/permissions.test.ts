import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {pendingPermission,permanentPermissionOption,permissionGlobal,permissionOnce,submitPermission} from '../permissions';
import type {RpcClient} from '../context';

function fixture() {
 const cid=randomUUID(),trajectoryId=randomUUID(),stepIndex=42;
 const source={cascadeId:cid,trajectoryId,stepIndex};
 const permission={resource:{action:'command',target:'Write-Output "permission QA"'},actionDescription:'Print the QA marker',persistSuggestionType:'PERSIST_SUGGESTION_TYPE_BLOCKED'};
 const step={status:'CORTEX_STEP_STATUS_WAITING',metadata:{sourceTrajectoryStepInfo:source},requestedInteraction:{permission}};
 const row={waitingSteps:[{step,stepIndex}],cloud:false};
 return {cid,source,permission,step,row,raw:{updates:{[cid]:row}}};
}

test('a command permission identifies the exact request and allows only two single-use decisions',()=>{
 const {cid,permission,raw,row,step}=fixture();
 const first=pendingPermission(raw,cid)!;
 assert.equal(first.view.permissionTarget,permission.resource.target);
 assert.deepEqual(first.view.options.map(option=>option.id),['deny','allow-once']);
 permission.resource.target+=' --new-target';
 const changed=pendingPermission(raw,cid)!;
 assert.equal(changed.attempt,first.attempt);
 assert.notEqual(changed.view.id,first.view.id);
 row.cloud=true;
 assert.equal(pendingPermission(raw,cid),undefined);
 row.cloud=false;
 row.waitingSteps.push({step,stepIndex:43});
 assert.equal(pendingPermission(raw,cid),undefined);
 row.waitingSteps.pop();
 permission.resource.target='gdrive\nother command';
 assert.equal(pendingPermission(raw,cid),undefined);
});

test('answering a permission uses the original native step and never persists access',async()=>{
 const {cid,source,raw}=fixture(),pending=pendingPermission(raw,cid)!;
 for(const [choice,allow] of [['deny',false],['allow-once',true]] as const){
  const calls:Array<{method:string;args:unknown}>=[];
  const {trajectoryId,stepIndex}=source;
  let answer={...(allow?{allow}:{}),scope:permissionOnce};
  const rpc:RpcClient={configured:true,async call<T>(method:string,args:unknown){
   calls.push({method,args});
   if(method==='HandleCascadeUserInteraction')return {} as T;
   return {steps:[{status:'CORTEX_STEP_STATUS_DONE',metadata:{sourceTrajectoryStepInfo:source},
     completedInteractions:[{response:{trajectoryId,stepIndex,permission:answer}}]}]} as T;
  }};
  assert.equal(await submitPermission(rpc,pending,'always'),false);
  assert.deepEqual(calls,[]);
  assert.equal(await submitPermission(rpc,pending,choice),true);
  assert.deepEqual(calls[0],{method:'HandleCascadeUserInteraction',args:{cascadeId:cid,interaction:{
   trajectoryId,stepIndex,permission:{allow,scope:permissionOnce},
  }}});
  answer={...answer,scope:'PERMISSION_SCOPE_GLOBAL'};
  assert.equal(await submitPermission(rpc,pending,choice),false);
 }
});

test('the global choice follows the installed native scope filter and explicit Ask rules',()=>{
 const {cid,permission,raw}=fixture();
 Object.assign(permission,{persistSuggestionType:'PERSIST_SUGGESTION_TYPE_SUGGESTED',suggestedPersistPattern:'Write-Output',approvalScopeFilter:[permissionOnce,'PERMISSION_SCOPE_PROJECT']});
 const offersAlways=()=>pendingPermission(raw,cid)?.view.options.some(option=>option.id===permanentPermissionOption);
 assert.equal(offersAlways(),false);
 Object.assign(permission,{approvalScopeFilter:[permissionOnce,4]});
 assert.equal(offersAlways(),true);
 Object.assign(permission,{triggerSource:{type:'TYPE_FORCE_ASK_HOOK'}});
 assert.equal(offersAlways(),false);
 Object.assign(permission,{triggerSource:{type:1,detail:'Ask'}});
 assert.equal(offersAlways(),false);
 Object.assign(permission,{triggerSource:undefined,persistSuggestionType:2});
 assert.equal(offersAlways(),false);
 Object.assign(permission,{persistSuggestionType:0});
 assert.equal(pendingPermission(raw,cid)?.view.permissionRule,`command(${permission.resource.target})`);
});

test('a single permanent approval sends the displayed native rule and requires the matching receipt',async()=>{
 const {cid,permission,source,raw}=fixture();
 Object.assign(permission,{persistSuggestionType:1,suggestedPersistPattern:'Write-Output'});
 const pending=pendingPermission(raw,cid)!;
 assert.equal(pending.view.permissionRule,'command(Write-Output)');
 const {trajectoryId,stepIndex}=source;
 const calls:Array<{method:string;args:unknown}>=[];
 let grants={allow:['command(Write-Output)']};
 const rpc:RpcClient={configured:true,async call<T>(method:string,args:unknown){
  calls.push({method,args});
  if(method==='HandleCascadeUserInteraction')return {} as T;
  return {steps:[{status:'CORTEX_STEP_STATUS_DONE',metadata:{sourceTrajectoryStepInfo:source},
   completedInteractions:[{response:{trajectoryId,stepIndex,permission:{allow:true,scope:permissionGlobal,persistGrants:grants}}}]}]} as T;
 }};
 assert.equal(await submitPermission(rpc,pending,permanentPermissionOption),true);
 assert.deepEqual(calls[0],{method:'HandleCascadeUserInteraction',args:{cascadeId:cid,interaction:{trajectoryId,stepIndex,
  permission:{allow:true,scope:permissionGlobal,persistGrants:{allow:['command(Write-Output)'],deny:[]}}}}});
 grants={allow:['command(Write-Output)','command(other)']};
 assert.equal(await submitPermission(rpc,pending,permanentPermissionOption),false);
 Object.assign(permission,{suggestedPersistPattern:'other'});
 assert.notEqual(pendingPermission(raw,cid)?.view.id,pending.view.id);
});

test('a command with invisible or look-alike space characters is not offered for quick approval',()=>{
 const {cid,permission,raw}=fixture();
 Object.assign(permission,{persistSuggestionType:1,suggestedPersistPattern:'git status'});
 const options=()=>pendingPermission(raw,cid)?.view.options.map(option=>option.id);
 const hidden=['\u00a0','\u2003','\u3000','\u2028','\u2029','\u200b','\u200d','\u2060','\ufeff','\u00ad','\u202e',
  '\u2800','\u3164','\u115f','\u1160','\uffa0',
  // Combining marks that never render: joiners, variation selectors and their Mongolian and Khmer relatives.
  '\u034f','\ufe00','\ufe0f','\u180b','\u180d','\u180f','\u17b4','\u17b5','\u{e0100}','\u{e01ef}'];
 const offered=hidden.filter(char=>{
  permission.resource.target='git status'+char.repeat(20)+'; other command';
  return options()!==undefined;
 });
 assert.deepEqual(offered.map(char=>char.codePointAt(0)!.toString(16)),[]);
 for(const command of ['git status  --short','Write-Output "測試，完成 😀"','echo é한글']){
  permission.resource.target=command;
  assert.deepEqual(options(),['deny','allow-once','allow-always']);
 }
 // A permanent rule is checked in the same way as the command itself.
 Object.assign(permission,{suggestedPersistPattern:'git\u00a0status'});
 assert.deepEqual(options(),['deny','allow-once']);
});

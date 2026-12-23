import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';

// Only ends a hook that hangs. The 3 s limit in hooks.json cannot be checked here: on a busy machine
// starting node with an empty script can take longer than that.
const HOOK_TIMEOUT=30000;
const stop=JSON.stringify({conversationId:'11111111-2222-4333-8444-555555555555',invocationId:'fixture',fullyIdle:true});
function runHook(input:string){
 const data=createTestDirectory('hook-');
 const {status,signal,stdout,stderr}=spawnSync(process.execPath,[path.join(__dirname,'../hook.js'),'Stop'],
  {input,encoding:'utf8',timeout:HOOK_TIMEOUT,windowsHide:true,env:{...process.env,AGY_BRIDGE_DATA:data}});
 const inbox=path.join(data,'inbox');
 return {status,signal,stdout,stderr,spooled:fs.existsSync(inbox)?fs.readdirSync(inbox).length:0};
}

test('the hook answers valid JSON, exits 0 and does not hang for unusable input',()=>{
 const inputs={empty:'',text:'not json',array:'[]',null:'null',oversized:stop+' '.repeat(1048577)};
 for(const [name,input] of Object.entries(inputs))
  assert.deepEqual({name,...runHook(input)},{name,status:0,signal:null,stdout:'{}',stderr:'',spooled:0});
});

test('the hook spools a usable event only into its configured data directory',()=>{
 assert.deepEqual(runHook(stop),{status:0,signal:null,stdout:'{}',stderr:'',spooled:1});
});

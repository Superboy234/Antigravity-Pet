import {createTestDirectory} from './scratch';
import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';
const hook=path.join(__dirname,'../hook.js');
const input={conversationId:'00000000-0000-4000-8000-000000000003',invocationId:'run',stepIdx:1,toolCall:{name:'run_command',id:'tool',args:{CommandLine:'PRIVATE-COMMAND'}}};
function run(data:string,text:string){return spawnSync(process.execPath,[hook,'PostToolUse'],{input:text,encoding:'utf8',env:{...process.env,AGY_BRIDGE_DATA:data},windowsHide:true});}

test('the hook process always answers {} and spools exactly one event for valid input',()=>{
 const data=createTestDirectory(),inbox=path.join(data,'inbox');
 for(const text of ['{partial','',JSON.stringify({...input,padding:'x'.repeat(1048576)})]){
  const r=run(data,text);assert.equal(r.status,0);assert.equal(r.stdout,'{}');assert.equal(fs.existsSync(inbox),false);
 }
 const r=run(data,JSON.stringify(input));assert.equal(r.status,0);assert.equal(r.stdout,'{}');assert.equal(r.stderr,'');
 const files=fs.readdirSync(inbox);assert.equal(files.length,1);
 const text=fs.readFileSync(path.join(inbox,files[0]),'utf8'),event=JSON.parse(text);
 assert.equal(event.id+'.json',files[0]);assert.equal(event.event,'PostToolUse');assert.equal(event.tool,'run_command');assert.ok(!text.includes('PRIVATE-COMMAND'));
 const blocked=path.join(data,'file');fs.writeFileSync(blocked,'');
 const failed=run(blocked,JSON.stringify(input));assert.equal(failed.status,0);assert.equal(failed.stdout,'{}');
});

test('the hook process loads only its own small module graph',()=>{
 const r=spawnSync(process.execPath,['-e','require(process.argv[1]);console.log(JSON.stringify(Object.keys(require.cache)))',hook],{encoding:'utf8',windowsHide:true});
 assert.equal(r.status,0,r.stderr);
 assert.deepEqual((JSON.parse(r.stdout) as string[]).map(file=>path.basename(file)).sort(),['address.js','hook-event.js','hook.js','protocol.js','storage.js']);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test,{afterEach} from 'node:test';
import {createTestDirectory} from './scratch';

const data=path.join(createTestDirectory(),'data');
process.env.GEMINI_PET_DATA=data;delete process.env.GEMINI_PET_HOST_PID;
const {hostControlDir,hostControlResultsDir,invokeHostControl}=require('../host-control') as typeof import('../host-control');
afterEach(()=>{delete process.env.GEMINI_PET_HOST_PID;});

test('without a host the pet answers status itself and refuses to restart',async()=>{
 const status=await invokeHostControl('C:\\pet','host-status',undefined,()=>({version:'1',buildHash:'h'}));
 assert.deepEqual([status.ok,status.managed,status.childPid,status.pluginDir,status.dataDir,status.version,status.buildHash],[true,false,process.pid,'C:\\pet',data,'1','h']);
 assert.equal((await invokeHostControl('C:\\pet','hot-restart',undefined,()=>({}))).ok,false);
 assert.equal(fs.existsSync(hostControlDir),false);
});

test('a managed pet hands the request to its host and takes the answer away',async()=>{
 process.env.GEMINI_PET_HOST_PID=String(process.pid);
 const pending=invokeHostControl('C:\\pet','rollback',{a:1},()=>assert.fail('not asked of the pet'));
 const [name]=fs.readdirSync(hostControlDir),request=JSON.parse(fs.readFileSync(path.join(hostControlDir,name),'utf8'));
 assert.equal(name,request.id+'.json');assert.deepEqual([request.action,request.payload],['rollback',{a:1}]);
 fs.mkdirSync(hostControlResultsDir,{recursive:true});
 fs.writeFileSync(path.join(hostControlResultsDir,name),JSON.stringify({ok:true,restored:3}));
 assert.deepEqual(await pending,{ok:true,restored:3});
 assert.deepEqual(fs.readdirSync(hostControlResultsDir),[]);
});

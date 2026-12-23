import {createTestDirectory} from './scratch';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {pipeAddress} from '../address';
import {ObserverWorker,WindowsPlatform} from '../platform';
import {startupFailureCode} from '../server';

const cid = '11111111-1111-4111-8111-111111111111';
const failure = {ok:false,code:'visible-ui-unavailable'};
// Speaks the observe.py line protocol. The first line of the plan file names the next reply.
const stub = `
const fs = require('node:fs'), [log, plan] = process.argv.slice(2);
fs.appendFileSync(log, process.pid + '\\n');
const reply = value => process.stdout.write(JSON.stringify(value) + '\\n');
const good = () => reply({ok:true,foreground:true,cid:'${cid}',state:null,source:'visible-ui',pid:process.pid});
require('node:readline').createInterface({input:process.stdin}).on('line', () => {
 const steps = fs.readFileSync(plan, 'utf8').split('\\n').filter(Boolean);
 fs.writeFileSync(plan, steps.slice(1).join('\\n'));
 switch (steps[0]) {
  case 'malformed': process.stdout.write('not json\\n'); break;
  case 'scalar': process.stdout.write('7\\n'); break;
  case 'hang': break;
  case 'exit': process.exit(3);
  case 'oversized': process.stdout.write('x'.repeat(70000)); break;
  case 'double': process.stdout.write(JSON.stringify({ok:true}) + '\\n' + JSON.stringify({ok:true}) + '\\n'); break;
  case 'last': process.stdout.write(JSON.stringify({ok:false,code:'visible-ui-unavailable'}) + '\\n', () => process.exit(1)); break;
  default: good();
 }
}).on('close', () => process.exit());
`;

function fixture(steps:string[] = [], limits:{timeout?:number;recycle?:number} = {}) {
 const data = createTestDirectory('observer-');
 const script = path.join(data,'stub.cjs'), log = path.join(data,'pids'), plan = path.join(data,'plan');
 fs.writeFileSync(script,stub);fs.writeFileSync(log,'');fs.writeFileSync(plan,steps.join('\n'));
 return {worker:new ObserverWorker(process.execPath,[script,log,plan],limits),
  pids:() => fs.readFileSync(log,'utf8').split('\n').filter(Boolean).map(Number)};
}
const alive = (pid:number) => {try{process.kill(pid,0);return true;}catch{return false;}};
async function gone(pid:number) {
 for (let i = 0; i < 100 && alive(pid); i++) await delay(50);
 assert.equal(alive(pid),false);
}

test('observations share one worker process and never overlap', {timeout:30000}, async () => {
 const {worker,pids} = fixture();
 try {
  const replies = await Promise.all([worker.request(),worker.request(),worker.request()]);
  assert.equal(pids().length,1);
  assert.deepEqual(replies.map(reply => reply.pid),Array(3).fill(pids()[0]));
 } finally {worker.dispose();}
 await gone(pids()[0]);
});

for (const step of ['malformed','scalar','oversized','double','exit','hang']) {
 test('a worker fault costs at most one respawn: '+step, {timeout:30000}, async () => {
  const {worker,pids} = fixture(['good',step],{timeout:step === 'hang' ? 5000 : 15000});
  try {
   assert.equal((await worker.request()).ok,true);
   if (step === 'double') await worker.request().catch(() => {});
   else await assert.rejects(worker.request(),/platform-result-unconfirmed/);
   assert.equal(pids().length,1);
   await gone(pids()[0]);
   const next = await worker.request();
   assert.equal(next.pid,pids()[1]);
   assert.equal(pids().length,2);
   assert.equal(worker.unsupported,false);
  } finally {worker.dispose();}
 });
}

test('a worker that answers and then exits is replaced without counting as unsupported', {timeout:30000}, async () => {
 const {worker,pids} = fixture(['last','last','last']);
 try {
  for (let i = 0; i < 3; i++) {
   assert.deepEqual(await worker.request(),failure);
   await gone(pids()[i]);
   // Windows can report the exit to Node after the pid is already gone.
   while ((worker as unknown as {child?:unknown}).child) await delay(20);
  }
  assert.equal(worker.unsupported,false);
  assert.equal((await worker.request()).ok,true);
  assert.equal(pids().length,4);
 } finally {worker.dispose();}
});

test('the worker is recycled after a bounded number of observations', {timeout:30000}, async () => {
 const {worker,pids} = fixture([],{recycle:2});
 try {
  for (let i = 0; i < 3; i++) assert.equal((await worker.request()).ok,true);
  assert.equal(pids().length,2);
  await gone(pids()[0]);
 } finally {worker.dispose();}
});

test('dispose fails the open request, ends the worker and prevents a respawn', {timeout:30000}, async () => {
 const {worker,pids} = fixture(['good','hang']);
 await worker.request();
 const open = assert.rejects(worker.request(),/platform-result-unconfirmed/);
 await delay(100);
 worker.dispose();
 await open;
 await gone(pids()[0]);
 await assert.rejects(worker.request(),/platform-unavailable/);
 assert.equal(pids().length,1);
});

test('a missing command fails the request without marking serve mode unsupported', async () => {
 const worker = new ObserverWorker(path.join(createTestDirectory('observer-'),'missing.exe'),[]);
 for (let i = 0; i < 3; i++) await assert.rejects(worker.request());
 assert.equal(worker.unsupported,false);
 worker.dispose();
});

test('an idle worker does not keep its owner alive', {timeout:30000}, async () => {
 const data = createTestDirectory('observer-');
 const script = path.join(data,'stub.cjs'), log = path.join(data,'pids'), plan = path.join(data,'plan');
 fs.writeFileSync(script,stub);fs.writeFileSync(plan,'');
 const owner = spawn(process.execPath,['-e',`
  const {ObserverWorker} = require(${JSON.stringify(path.join(__dirname,'../platform.js'))});
  new ObserverWorker(process.execPath,${JSON.stringify([script,log,plan])}).request().then(value => console.log(value.ok));
 `],{stdio:['ignore','pipe','ignore'],windowsHide:true});
 let output = '';owner.stdout.setEncoding('utf8').on('data',chunk => {output += chunk;});
 assert.deepEqual(await once(owner,'close'),[0,null]);
 assert.equal(output.trim(),'true');
 await gone(Number(fs.readFileSync(log,'utf8')));
});

function platformFixture(script:string) {
 const root = createTestDirectory('observer-platform-');
 fs.writeFileSync(path.join(root,'observe.py'),script);
 const previous = process.env.AGY_BRIDGE_PYTHON;
 process.env.AGY_BRIDGE_PYTHON = process.execPath;
 try {return {root,platform:new WindowsPlatform(root,root)};}
 finally {if (previous === undefined) delete process.env.AGY_BRIDGE_PYTHON; else process.env.AGY_BRIDGE_PYTHON = previous;}
}

test('the platform filters worker replies and stops observing after dispose', {
 skip:process.platform !== 'win32', timeout:30000
}, async () => {
 const {platform} = platformFixture(`
  const replies = [{ok:true,foreground:true,cid:'${cid}',state:'waiting',source:'visible-ui',title:'secret'},
   {ok:true,foreground:null,cid:'nope',state:'other',source:'visible-ui'},{ok:false,code:'visible-ui-unavailable'}];
  if (process.argv[2] !== '--serve') process.exit(1);
  require('node:readline').createInterface({input:process.stdin}).on('line',() => console.log(JSON.stringify(replies.shift())));
 `);
 assert.deepEqual(await platform.observe(),{ok:true,foreground:true,cid,state:'waiting',source:'visible-ui'});
 assert.deepEqual(await platform.observe(),{ok:true,source:'visible-ui'});
 assert.deepEqual(await platform.observe(),failure);
 platform.dispose();
 assert.deepEqual(await platform.observe(),failure);
});

test('a runtime without serve mode falls back to one-shot observations', {
 skip:process.platform !== 'win32', timeout:30000
}, async () => {
 const {root,platform} = platformFixture(`
  require('node:fs').appendFileSync(__dirname + '/runs',(process.argv[2] ?? 'one-shot') + '\\n');
  if (process.argv[2]) process.exit(2);
  console.log(JSON.stringify({ok:true,foreground:false,cid:null,state:null,source:'visible-ui'}));
 `);
 const observed = {ok:true,foreground:false,source:'visible-ui'};
 for (const expected of [failure,failure,observed,observed]) assert.deepEqual(await platform.observe(),expected);
 assert.deepEqual(fs.readFileSync(path.join(root,'runs'),'utf8').trim().split('\n'),['--serve','--serve','one-shot','one-shot']);
 platform.dispose();
});

const python = process.env.AGY_BRIDGE_TEST_PYTHON || 'python';
test('observe.py serves one line per request, ends on EOF and exits after a long failure run', {
 skip:spawnSync(python,['--version'],{windowsHide:true}).status !== 0, timeout:60000
}, () => {
 const root = createTestDirectory('observer-python-'), script = path.join(root,'observe.py');
 fs.copyFileSync(path.join(__dirname,'../../platform/observe.py'),script);
 fs.writeFileSync(path.join(root,'uiautomation.py'),'');
 // The window lookup fails while the "broken" file exists, and on the second lookup otherwise.
 fs.writeFileSync(path.join(root,'navigate.py'),`
import os
calls=0
class Window:
    NativeWindowHandle=7
    def GetForegroundWindow(self):return 7
    def IsIconic(self,_):return False
def app_window(_):
    global calls
    calls+=1
    if calls==2 or os.path.exists(os.path.join(os.path.dirname(__file__),'broken')):raise RuntimeError('private')
    return Window()
def window_api():return Window()
def document_controls(_):return []
def conversation_documents(_):return {}
exact_url=uia_client=value=None
`);
 const run = (args:string[],input = '') => {
  const {status,stdout,stderr} = spawnSync(python,['-B',script,...args],{input,encoding:'utf8',windowsHide:true});
  return {status,stderr,replies:stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))};
 };
 const good = {ok:true,foreground:true,cid:null,state:null,source:'visible-ui'};
 assert.deepEqual(run([]),{status:0,stderr:'',replies:[good]});
 assert.deepEqual(run(['--serve'],'observe\n'.repeat(3)),{status:0,stderr:'',replies:[good,failure,good]});
 fs.writeFileSync(path.join(root,'broken'),'');
 assert.deepEqual(run([]),{status:1,stderr:'',replies:[failure]});
 assert.deepEqual(run(['--serve'],'observe\n'.repeat(60)),{status:1,stderr:'',replies:Array(40).fill(failure)});
});

test('startup failures map to fixed codes that never carry the original message', () => {
 const errno = (code:string,syscall:string) => Object.assign(Error('C:\\private\\data'),{code,syscall});
 assert.equal(startupFailureCode(errno('EADDRINUSE','listen')),'startup-pipe-in-use');
 assert.equal(startupFailureCode(errno('EPERM','open')),'startup-data-unwritable');
 assert.equal(startupFailureCode(errno('ENOSPC','write')),'startup-data-unwritable');
 assert.equal(startupFailureCode(errno('EACCES','listen')),'startup-failed');
 assert.equal(startupFailureCode(errno('ENOENT','spawnSync whoami.exe')),'startup-acl-tool');
 assert.equal(startupFailureCode(Object.assign(Error('Command failed: icacls.exe C:\\private'),{status:1})),'startup-acl-tool');
 for (const code of ['startup-acl-tool','startup-initialize-failed']) assert.equal(startupFailureCode(Error(code)),code);
 for (const other of [Error('C:\\private\\data'),undefined,null,'text']) assert.equal(startupFailureCode(other),'startup-failed');
});

test('an occupied pipe is reported by code on stderr and in diagnostics', {
 skip:process.platform !== 'win32', timeout:30000
}, async () => {
 const data = createTestDirectory('startup-'), scope = randomUUID(), previous = process.env.AGY_BRIDGE_PIPE_SCOPE;
 process.env.AGY_BRIDGE_PIPE_SCOPE = scope;
 const address = pipeAddress();
 if (previous === undefined) delete process.env.AGY_BRIDGE_PIPE_SCOPE; else process.env.AGY_BRIDGE_PIPE_SCOPE = previous;
 const owner = net.createServer();
 owner.listen(address);await once(owner,'listening');
 try {
  const env:NodeJS.ProcessEnv = {...process.env,AGY_BRIDGE_DATA:data,AGY_BRIDGE_PIPE_SCOPE:scope,AGY_BRIDGE_PYTHON:'',ANTIGRAVITY_LS_ADDRESS:''};
  // Git Bash can resolve GNU whoami before the Windows tool.
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'Path';
  env[key] = path.join(process.env.SystemRoot ?? 'C:\\Windows','System32')+';'+env[key];
  const child = spawn(process.execPath,[path.join(__dirname,'../server.js')],{env,stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr = '';child.stderr.setEncoding('utf8').on('data',chunk => {stderr += chunk;});
  assert.deepEqual(await once(child,'close'),[1,null]);
  assert.match(stderr,/\(startup-pipe-in-use\)/);
  assert.ok(!stderr.includes(data));
  const folder = path.join(data,'diagnostics'), lines = fs.readdirSync(folder).flatMap(name => fs.readFileSync(path.join(folder,name),'utf8').trim().split('\n'));
  assert.deepEqual(lines.map(line => {const {source,code} = JSON.parse(line);return {source,code};}),[{source:'bridge',code:'startup-pipe-in-use'}]);
  assert.ok(!fs.existsSync(path.join(data,'runtime.json')));
 } finally {owner.close();}
});

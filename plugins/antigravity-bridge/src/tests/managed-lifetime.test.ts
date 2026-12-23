import {createTestDirectory} from './scratch';
import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {BridgeClient} from '../client';
import type {Capabilities, EventSnapshot} from '../protocol';
import type {CompanionDescription} from '../companion-contract';
import {read} from '../storage';

// Like Antigravity with the sidecar's restart_policy "on-failure": a child that fails to start is started again.
const managerScript = `
 const {spawn} = require('node:child_process');
 function start() {
  const child = spawn(process.execPath, [process.argv[1]], {detached:true, stdio:'ignore', windowsHide:true});
  child.once('spawn', () => process.send({pid:child.pid}));
  child.once('exit', code => {
   if (code === 0) process.exit(0);
   process.send({pid:child.pid, failed:String(code)});
   setTimeout(start, 250);
  });
 }
 start();
`;

async function waitUntil<T>(probe: () => T | Promise<T>, message: string, details = () => ''): Promise<NonNullable<T>> {
 // Only reached when a step fails; generous so a busy machine does not turn a slow start into a failure.
 const deadline = Date.now() + 30000;
 do {
  const result = await probe();
  if (result) return result;
  await delay(50);
 } while (Date.now() < deadline);
 throw Error(message + details());
}

test('Windows managed replacement binds only after the orphan releases its pipe', {
 skip:process.platform !== 'win32', timeout:120000
}, async () => {
 const data = createTestDirectory('managed-');
 const scope = randomUUID();
 const managers:ChildProcess[] = [];
 const bridgePids: number[] = [];
 const clients:BridgeClient[] = [];
 const endpoints:http.Server[] = [];
 const runtimeFile = path.join(data,'runtime.json');
 const accessFile = path.join(data,'access.json');
 const runtime = () => read<{pid?:number;exitCode?:number;pipe?:string}>(runtimeFile,{});
 const access = () => read<{token?:string}>(accessFile,{}).token;
 const connect = (address:string) => {
  const client = new BridgeClient({data,address,timeout:1000});
  clients.push(client);
  return client;
 };
 async function startManager(responds:boolean, companion:'mock'|'native') {
  let probes = 0;
  const endpoint = http.createServer((request,response) => {
   assert.equal(request.url,'/exa.language_server_pb.LanguageServerService/ListProjects');
   assert.equal(request.headers['x-codeium-csrf-token'],'fixture-token');
   probes++;
   request.resume();
   response.writeHead(responds ? 200 : 503);
   response.end(JSON.stringify({projectIds:[]}));
  });
  endpoints.push(endpoint);
  endpoint.listen(0,'127.0.0.1');
  await once(endpoint,'listening');
  const address = endpoint.address();
  assert.ok(address && typeof address !== 'string');
  const manager = spawn(process.execPath,['-e',managerScript,path.join(__dirname,'../server.js')],{
   env:{...process.env,AGY_BRIDGE_DATA:data,AGY_BRIDGE_PIPE_SCOPE:scope,AGY_BRIDGE_PYTHON:'',
    AGY_BRIDGE_COMPANION_MOCK:companion==='mock'?'1':'',
    AGY_BRIDGE_COMPANION_NATIVE_QA:companion==='native'?'1':'',AGY_BRIDGE_COMPANION_RESOURCES:path.join(data,'missing'),
    AGY_BRIDGE_RPC_URL:'',AGY_BRIDGE_CSRF:'fixture-token',ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:'+address.port},
   stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,
  });
  managers.push(manager);
  let pid = 0;
  const failures:string[] = [];
  manager.on('message',(message:{pid:number; failed?:string}) => {
   bridgePids.push(message.pid);
   if (message.failed) failures.push(message.pid + ' exit ' + message.failed);
   else pid = message.pid;
  });
  await once(manager,'message');
  assert.ok(pid > 0);
  return {manager,get pid(){return pid;},failures,probes:()=>probes};
 }
 try {
  const previous = await startManager(false,'mock');
  const address = await waitUntil(() => {
   const owner = runtime();
   if (owner.pid === previous.pid) return owner.pipe;
  },'first owner never listened');
  const token = access();
  assert.ok(token);
  const client = connect(address);
  await waitUntil(() => previous.probes() > 0,'first native check missing');
  const unavailable = await client.request<Capabilities>('capabilities');
  assert.equal(unavailable.value?.connected,false);
  assert.equal((await client.request<CompanionDescription>('backend.v1.describe')).value?.code,'companion-isolation-required');
  // Give the parent watcher a full tick while the native endpoint is unhealthy.
  await delay(2100);
  assert.equal(runtime().pid,previous.pid);

  const next = await startManager(true,'native');
  await delay(700);
  assert.equal(runtime().pid,previous.pid);
  assert.equal(access(),token);
  assert.equal(next.probes(),0);
  const before = await client.request<EventSnapshot>('events.snapshot');
  assert.equal(before.status,'confirmed');

  const ended = once(previous.manager,'exit');
  previous.manager.kill();
  await ended;
  await waitUntil(() => runtime().pid === next.pid,'replacement did not take ownership',
   () => ' ' + JSON.stringify({previous:previous.pid,next:next.pid,failures:next.failures,runtime:runtime()}));
  assert.notEqual(access(),token);
  const diagnostics = path.join(data,'diagnostics');
  assert.ok(fs.readdirSync(diagnostics).some(name => fs.readFileSync(path.join(diagnostics,name),'utf8').includes('managed-parent-exited')));
  const replacement = connect(address);
  const recovered = await waitUntil(async () => {
   const reply = await replacement.request<Capabilities>('capabilities');
   if (reply.value?.connected) return reply.value;
  },'new inherited native endpoint never became ready');
  assert.equal(recovered.capabilities['projects.list'].state,'available');
  assert.equal((await replacement.request<CompanionDescription>('backend.v1.describe')).value?.code,'companion-native-setup-unavailable');
  assert.ok(next.probes() > 0);
  const after = await replacement.request<EventSnapshot>('events.snapshot');
  assert.notEqual(before.value?.instanceId,after.value?.instanceId);
  assert.equal(runtime().pid,next.pid);
 } finally {
  for (const client of clients) client.close();
  for (const manager of managers) if (manager.exitCode === null && manager.signalCode === null) manager.kill();
  await Promise.all(endpoints.map(endpoint => new Promise<void>(resolve => endpoint.close(() => resolve()))));
  await waitUntil(() => bridgePids.every(pid => {
   try { process.kill(pid, 0); return false; }
   catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return true;
   }
  }), 'managed Bridge still running after its manager exited');
 }
});

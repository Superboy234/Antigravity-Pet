import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestDirectory} from './scratch';

// Only reached when a step fails; copying and starting the stand-in executable is slow on a busy machine.
const patience = 30000;

async function waitUntil(predicate: () => boolean, message: string) {
  const deadline = Date.now() + patience;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(40);
  }
  assert.fail(message);
}

async function waitForJson<T>(file: string, message: string): Promise<T> {
  // The stand-in Pet writes these files in place, so they exist for a moment before they hold complete JSON.
  const deadline = Date.now() + patience;
  while (Date.now() < deadline) {
    try {return JSON.parse(fs.readFileSync(file,'utf8')) as T;}
    catch {await delay(40);}
  }
  return assert.fail(message);
}

test('managed Pet exits when its own manager exits even with another Antigravity process open', {
  skip: process.platform !== 'win32', timeout: 120000,
}, async () => {
  const folder = createTestDirectory();
  const data = path.join(folder,'pet');
  const dist = path.join(folder,'dist');
  const inbox = path.join(data,'inbox');
  const app = path.join(folder,'Antigravity.exe');
  const ready = path.join(data,'ready.json');
  const receipt = path.join(data,'quit.json');
  fs.mkdirSync(inbox,{recursive:true});
  fs.mkdirSync(dist);
  fs.copyFileSync(process.execPath,app);
  for (const file of ['host.js','host-support.js','io.js']) fs.copyFileSync(path.join(__dirname,'..',file),path.join(dist,file));
  fs.writeFileSync(path.join(dist,'main.js'), `
    const fs = require('node:fs'), path = require('node:path');
    const {GEMINI_PET_DATA: data, GEMINI_PET_HOST_PID: host} = process.env;
    const {pid} = process;
    const inbox = path.join(data,'inbox');
    fs.writeFileSync(path.join(data,'ready.json'), JSON.stringify({pid,host:Number(host)}));
    setInterval(() => {
      for (const file of fs.readdirSync(inbox).filter(v=>v.endsWith('.json'))) {
        const event = JSON.parse(fs.readFileSync(path.join(inbox,file),'utf8'));
        if (event.event!=='quit' || event.pid!==pid || event.hostPid!==Number(host)) continue;
        fs.writeFileSync(path.join(data,'quit.json'), JSON.stringify(event));
        process.exit(0);
      }
    },30);
  `);
  const children: ChildProcess[] = [];
  const exists = (pid: number) => {
    try {process.kill(pid,0); return true;}
    catch {return false;}
  };
  const launch = (args: string[], ipc = false) => {
    const child = spawn(app,args,{windowsHide:true,stdio:ipc?['ignore','ignore','ignore','ipc']:'ignore',
      env:{...process.env,ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:1',GEMINI_PET_DATA:data,
        GEMINI_PET_ELECTRON:process.execPath}});
    children.push(child);
    return child;
  };
  let ownHost: number | undefined, ownPet: number | undefined;
  try {
    const unrelated = launch(['-e','setInterval(()=>{},1000)']);
    await once(unrelated,'spawn');
    const manager = launch(['-e',`
      const {spawn}=require('node:child_process');
      const child=spawn(process.env.GEMINI_PET_ELECTRON,[process.argv[1]],{detached:true,windowsHide:true,stdio:'ignore'});
      child.once('spawn',()=>process.send(child.pid));
      child.once('exit',()=>process.exit());
    `,path.join(dist,'host.js')],true);
    const [hostPid] = await once(manager,'message');
    assert.equal(typeof hostPid,'number');
    ownHost = hostPid;
    const registered = await waitForJson<{pid: number; host: number}>(ready,'managed Pet did not start');
    assert.equal(registered.host,hostPid);
    ownPet = registered.pid;
    assert.ok(ownPet && exists(ownPet));
    const managerExited = once(manager,'exit');
    manager.kill();
    await managerExited;
    const quit = await waitForJson<{pid: number}>(receipt,'managed Pet did not receive a graceful quit');
    assert.deepEqual(quit.pid,ownPet);
    await waitUntil(()=>!exists(hostPid) && !exists(registered.pid),'managed Pet process tree did not exit');
    assert.ok(unrelated.pid && exists(unrelated.pid),'unrelated Antigravity process closed');
  } finally {
    for (const child of children) if (child.exitCode===null && child.signalCode===null) child.kill();
    for (const pid of [ownHost,ownPet]) if (pid && exists(pid)) process.kill(pid);
  }
});

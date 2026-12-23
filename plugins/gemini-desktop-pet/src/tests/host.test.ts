import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {computeBuildHash} from '../hot-updater';
import {createTestDirectory} from './scratch';

function isRunning(pid:number){
 try{process.kill(pid,0);return true;}catch{return false;}
}

async function waitUntil(predicate:()=>boolean,message:string,timeout=15000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  if(predicate())return;
  await delay(25);
 }
 assert.fail(message);
}

/** Stand-in for dist/main.js: records its start and takes a while to quit, like a real pet that is saving its state. */
function fakeMain(version:string){
 return `
  const fs=require('node:fs'),path=require('node:path');
  const data=process.env.GEMINI_PET_DATA,host=Number(process.env.GEMINI_PET_HOST_PID),inbox=path.join(data,'inbox');
  fs.appendFileSync(path.join(data,'starts.txt'),${JSON.stringify(version)}+' '+process.pid+'\\n');
  let quitting=false;
  setInterval(()=>{
   try{process.kill(host,0);}catch{process.exit(0);}
   for(const name of fs.readdirSync(inbox).filter(value=>value.endsWith('.json'))){
    let event;try{event=JSON.parse(fs.readFileSync(path.join(inbox,name),'utf8'));}catch{continue;}
    if(quitting||event.event!=='quit'||event.pid!==process.pid||event.hostPid!==host)continue;
    quitting=true;
    fs.appendFileSync(path.join(data,'quits.txt'),${JSON.stringify(version)}+'\\n');
    setTimeout(()=>process.exit(0),1500);
   }
  },25);
 `;
}

/** Runs the compiled host.js with a fake Electron below a manager process of our own, so that ending the manager makes the host stop. */
async function startManagedHost(){
 const pluginDir=createTestDirectory();
 const sourceDir=createTestDirectory();
 const dataDir=createTestDirectory();
 for(const dir of ['inbox','host-control'])fs.mkdirSync(path.join(dataDir,dir));
 for(const [dir,version] of [[pluginDir,'v1'],[sourceDir,'v2']]){
  for(const sub of ['dist','ui'])fs.mkdirSync(path.join(dir,sub));
  for(const file of ['host.js','io.js','hot-updater.js'])fs.copyFileSync(path.join(__dirname,'..',file),path.join(dir,'dist',file));
  fs.writeFileSync(path.join(dir,'plugin.json'),JSON.stringify({id:'gemini-desktop-pet',tag:version}));
  fs.writeFileSync(path.join(dir,'dist/main.js'),fakeMain(version));
  for(const file of ['dist/renderer.js','dist/preload.js','ui/style.css','ui/antigravity-settings-pane.js'])fs.writeFileSync(path.join(dir,file),`/* ${version} */`);
 }
 const lines=(name:string)=>{try{return fs.readFileSync(path.join(dataDir,name),'utf8').trim().split('\n');}catch{return [];}};
 const manager=spawn(process.execPath,['-e',`
  const child=require('node:child_process').spawn(process.execPath,[process.argv[1]],{detached:true,windowsHide:true,stdio:'ignore'});
  child.once('spawn',()=>process.send(child.pid));
  child.once('exit',()=>process.exit());
 `,path.join(pluginDir,'dist/host.js')],{
  windowsHide:true,
  stdio:['ignore','ignore','ignore','ipc'],
  env:{...process.env,ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:1',GEMINI_PET_DATA:dataDir,GEMINI_PET_ELECTRON:process.execPath,GEMINI_PET_TEST:'1',GEMINI_PET_CDP_PORT_FILE:''},
 });
 const [hostPid]=await once(manager,'message') as [number];
 return {
  pluginDir,
  sourceDir,
  hostPid,
  starts:()=>lines('starts.txt').map(line=>line.split(' ')[0]),
  quits:()=>lines('quits.txt'),
  request(action:string,payload:object={}){
   fs.writeFileSync(path.join(dataDir,'host-control','request.json'),JSON.stringify({id:'request',action,payload,at:Date.now()}));
  },
  endManager(){manager.kill();},
  async close(){
   if(manager.exitCode===null&&manager.signalCode===null)manager.kill();
   for(const pid of [hostPid,...lines('starts.txt').map(line=>Number(line.split(' ')[1]))])if(pid&&isRunning(pid))try{process.kill(pid);}catch{}
  },
 };
}

const windowsOnly={skip:process.platform!=='win32',timeout:45000};

test('a hot update is abandoned when the host has to stop while the old pet is still quitting',windowsOnly,async()=>{
 const host=await startManagedHost();
 try{
  const v1=computeBuildHash(host.pluginDir);
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  await waitUntil(()=>host.quits().length===1,'the hot update did not retire the old pet');
  host.endManager();
  await waitUntil(()=>!isRunning(host.hostPid),'the host did not exit');
  assert.deepEqual(host.starts(),['v1'],'a pet was started while the host was shutting down');
  assert.equal(computeBuildHash(host.pluginDir),v1);
 }finally{await host.close();}
});

test('a hot update is not rolled back because the host has to stop while the new pet is starting',windowsOnly,async()=>{
 const host=await startManagedHost();
 try{
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  await waitUntil(()=>host.starts().length===2,'the hot update did not start the new pet');
  host.endManager();
  await waitUntil(()=>!isRunning(host.hostPid),'the host did not exit');
  assert.deepEqual(host.starts(),['v1','v2'],'another pet was started while the host was shutting down');
  assert.deepEqual(host.quits(),['v1','v2']);
  assert.equal(computeBuildHash(host.pluginDir),computeBuildHash(host.sourceDir),'the update was rolled back');
 }finally{await host.close();}
});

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

async function waitUntil(predicate:()=>boolean,message:string,timeout=30000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  if(predicate())return;
  await delay(25);
 }
 assert.fail(message);
}

/** Stand-in for dist/main.js: records its start, reports in runtime.json and takes a while to quit, like a real pet that is saving its state. */
function fakeMain(version:string,start='report({pid:process.pid,started:Date.now()});'){
 return `
  const fs=require('node:fs'),path=require('node:path');
  const data=process.env.GEMINI_PET_DATA,host=Number(process.env.GEMINI_PET_HOST_PID),inbox=path.join(data,'inbox');
  fs.appendFileSync(path.join(data,'starts.txt'),${JSON.stringify(version)}+' '+process.pid+'\\n');
  const report=value=>{const file=path.join(data,'runtime.json');fs.writeFileSync(file+'.tmp',JSON.stringify(value));fs.renameSync(file+'.tmp',file);};
  ${start}
  let quitting=false;
  setInterval(()=>{
   try{process.kill(host,0);}catch{process.exit(0);}
   for(const name of fs.readdirSync(inbox).filter(value=>value.endsWith('.json'))){
    let event;try{event=JSON.parse(fs.readFileSync(path.join(inbox,name),'utf8'));}catch{continue;}
    if(quitting||event.event!=='quit'||event.pid!==process.pid||event.hostPid!==host)continue;
    quitting=true;
    fs.appendFileSync(path.join(data,'quits.txt'),${JSON.stringify(version)}+'\\n');
    fs.rmSync(path.join(data,'late.txt'),{force:true});
    setTimeout(()=>process.exit(0),1500);
   }
  },25);
 `;
}

/**
 * Loaded into the host: while fail-starts.txt holds a count, starting the pet fails at once, however busy the machine is.
 * While late.txt exists, the host's clock is past every time limit; the pet removes it when it quits.
 */
const hostPreload=`
 const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),spawn=cp.spawn;
 const data=process.env.GEMINI_PET_DATA,file=path.join(data,'fail-starts.txt'),now=Date.now;
 Date.now=()=>now()+(fs.existsSync(path.join(data,'late.txt'))?600000:0);
 cp.spawn=(exe,...rest)=>{
  let left=0;try{left=Number(fs.readFileSync(file,'utf8'));}catch{}
  if(!(left>0))return spawn(exe,...rest);
  fs.writeFileSync(file,String(left-1));
  fs.appendFileSync(path.join(data,'starts.txt'),'failed\\n');
  return spawn(path.join(data,'missing.exe'),...rest);
 };
`;

/** Runs the compiled host.js with a fake Electron below a manager process of our own, so that ending the manager makes the host stop. */
async function startManagedHost(bridgeSource?:string,updatedStart?:string){
 const pluginDir=createTestDirectory();
 const sourceDir=createTestDirectory();
 const dataDir=createTestDirectory();
 for(const dir of ['inbox','host-control'])fs.mkdirSync(path.join(dataDir,dir));
 for(const [dir,version] of [[pluginDir,'v1'],[sourceDir,'v2']]){
  for(const sub of ['dist','ui','assets','pet/bridge-sdk'])fs.mkdirSync(path.join(dir,sub),{recursive:true});
  for(const file of ['host.js','host-support.js','io.js','hot-updater.js'])fs.copyFileSync(path.join(__dirname,'..',file),path.join(dir,'dist',file));
  fs.writeFileSync(path.join(dir,'plugin.json'),JSON.stringify({id:'gemini-desktop-pet',tag:version}));
  fs.writeFileSync(path.join(dir,'dist/main.js'),fakeMain(version,version==='v2'?updatedStart:undefined));
  fs.writeFileSync(path.join(dir,'assets/character.json'),'{}');
  for(const name of ['client','session','protocol','address','companion-contract'])fs.writeFileSync(path.join(dir,'pet/bridge-sdk',name+'.js'),`// ${version}`);
  for(const file of ['dist/renderer.js','dist/preload.js','ui/style.css','ui/antigravity-settings-pane.js'])fs.writeFileSync(path.join(dir,file),`/* ${version} */`);
 }
 if(bridgeSource)fs.writeFileSync(path.join(pluginDir,'dist/cdp-settings-bridge.js'),bridgeSource);
 const preload=path.join(dataDir,'host-preload.cjs');
 fs.writeFileSync(preload,hostPreload);
 const lines=(name:string)=>{try{return fs.readFileSync(path.join(dataDir,name),'utf8').trim().split('\n');}catch{return [];}};
 const manager=spawn(process.execPath,['-e',`
  const child=require('node:child_process').spawn(process.execPath,['--require',process.argv[2],process.argv[1]],{detached:true,windowsHide:true,stdio:'ignore'});
  child.once('spawn',()=>process.send(child.pid));
  child.once('exit',()=>process.exit());
 `,path.join(pluginDir,'dist/host.js'),preload],{
  windowsHide:true,
  stdio:['ignore','ignore','ignore','ipc'],
  env:{...process.env,ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:1',GEMINI_PET_DATA:dataDir,GEMINI_PET_ELECTRON:process.execPath,GEMINI_PET_TEST:'1',GEMINI_PET_CDP_PORT_FILE:bridgeSource?path.join(dataDir,'no-port'):''},
 });
 const [hostPid]=await once(manager,'message') as [number];
 return {
  pluginDir,
  sourceDir,
  dataDir,
  hostPid,
  starts:()=>lines('starts.txt').map(line=>line.split(' ')[0]),
  quits:()=>lines('quits.txt'),
  lines,
  request(action:string,payload:object={}){
   // Renamed into place like the pet does it: the host deletes a request that it finds half-written, and never answers it.
   const file=path.join(dataDir,'host-control','request.json');
   fs.writeFileSync(file+'.tmp',JSON.stringify({id:'request',action,payload,at:Date.now()}));
   fs.renameSync(file+'.tmp',file);
  },
  async result(){
   const file=path.join(dataDir,'host-control-results','request.json');
   await waitUntil(()=>fs.existsSync(file),'the host did not answer the request');
   const value=JSON.parse(fs.readFileSync(file,'utf8'));
   fs.unlinkSync(file);
   return value;
  },
  failNextStarts(count:number){fs.writeFileSync(path.join(dataDir,'fail-starts.txt'),String(count));},
  endManager(){manager.kill();},
  async close(){
   if(manager.exitCode===null&&manager.signalCode===null)manager.kill();
   for(const pid of [hostPid,...lines('starts.txt').map(line=>Number(line.split(' ')[1]))])if(pid&&isRunning(pid))try{process.kill(pid);}catch{}
  },
 };
}

const windowsOnly={skip:process.platform!=='win32',timeout:90000};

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

test('a hot update that changed no files is never rolled back when the pet fails to start',windowsOnly,async()=>{
 const host=await startManagedHost();
 try{
  const v1=computeBuildHash(host.pluginDir);
  const v2=computeBuildHash(host.sourceDir);
  const backupHash=()=>JSON.parse(fs.readFileSync(path.join(host.dataDir,'hot-backups','prev','manifest.json'),'utf8')).buildHash;
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  assert.equal((await host.result()).ok,true);
  assert.equal(computeBuildHash(host.pluginDir),v2);
  assert.deepEqual(host.starts(),['v1','v2']);

  // Same source again: the running pet is left alone, and so is the backup, which holds v1.
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  const same=await host.result();
  assert.equal(same.ok,true,same.error);
  assert.equal(same.noChanges,true);
  assert.deepEqual(same.changedFiles,[]);
  assert.equal(same.rolledBack,undefined);
  assert.deepEqual(host.starts(),['v1','v2']);
  assert.equal(computeBuildHash(host.pluginDir),v2,'an update that changed nothing installed the older backup');
  assert.equal(backupHash(),v1);

  // Restarting that build fails twice: reported and tried again, with files and backup untouched.
  host.failNextStarts(2);
  host.request('hot-restart',{force:true});
  const failed=await host.result();
  assert.equal(failed.ok,false);
  assert.equal(failed.rolledBack,undefined);
  assert.equal(failed.childPid,null);
  assert.match(failed.error,/^桌寵啟動失敗/);
  await waitUntil(()=>host.starts().length===5,'the pet was not started again');
  assert.deepEqual(host.starts(),['v1','v2','failed','failed','v2']);
  assert.equal(computeBuildHash(host.pluginDir),v2);
  assert.equal(backupHash(),v1);
 }finally{await host.close();}
});

test('a hot update succeeds only once the new pet has reported that it is ready',windowsOnly,async()=>{
 const host=await startManagedHost(undefined,`setTimeout(()=>report({pid:process.pid,started:Date.now()}),3500);`);
 try{
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  const updated=await host.result();
  assert.equal(updated.ok,true,updated.error);
  assert.equal(JSON.parse(host.lines('runtime.json').join('')).pid,updated.childPid,'the update was reported before the new pet was ready');
  assert.deepEqual(host.starts(),['v1','v2']);
 }finally{await host.close();}
});

test('a hot update whose new pet crashes late in its start is rolled back',windowsOnly,async()=>{
 const host=await startManagedHost(undefined,`setTimeout(()=>process.exit(1),3500);`);
 try{
  const v1=computeBuildHash(host.pluginDir);
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  const updated=await host.result();
  assert.equal(updated.ok,false,'a pet that never got ready was reported as a successful update');
  assert.equal(updated.rolledBack,true);
  assert.equal(computeBuildHash(host.pluginDir),v1);
  await waitUntil(()=>host.starts().length===3,'the previous pet was not started again');
  assert.deepEqual(host.starts(),['v1','v2','v1']);
  assert.equal(isRunning(host.hostPid),true);
 }finally{await host.close();}
});

test('a hot update whose new pet hangs before it is ready is retired and rolled back',windowsOnly,async()=>{
 const host=await startManagedHost(undefined,'');
 try{
  const v1=computeBuildHash(host.pluginDir);
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  await waitUntil(()=>host.starts().length===2,'the hot update did not start the new pet');
  fs.writeFileSync(path.join(host.dataDir,'late.txt'),'');
  const updated=await host.result();
  assert.equal(updated.ok,false,'a pet that never got ready was reported as a successful update');
  assert.equal(updated.rolledBack,true);
  assert.deepEqual(host.quits(),['v1','v2'],'the hung pet was left running');
  assert.equal(computeBuildHash(host.pluginDir),v1);
  await waitUntil(()=>host.starts().length===3,'the previous pet was not started again');
 }finally{await host.close();}
});

test('a new pet that the user quits right after a hot update is neither rolled back nor started again',windowsOnly,async()=>{
 const host=await startManagedHost(undefined,`report({pid:null,stopped:Date.now()});process.exit(0);`);
 try{
  await waitUntil(()=>host.starts().length===1,'the pet did not start');
  host.request('hot-update',{sourceDir:host.sourceDir,force:true});
  await waitUntil(()=>!isRunning(host.hostPid),'the host did not exit');
  assert.deepEqual(host.starts(),['v1','v2']);
  assert.equal(computeBuildHash(host.pluginDir),computeBuildHash(host.sourceDir),'the update was rolled back');
 }finally{await host.close();}
});

/** Stand-in for dist/cdp-settings-bridge.js: records how it is stopped, once the stop has finished. */
const recordingBridge=`
 const fs=require('node:fs'),path=require('node:path');
 const log=line=>fs.appendFileSync(path.join(process.env.GEMINI_PET_DATA,'bridge.txt'),line+'\\n');
 exports.startSettingsBridge=()=>{
  log('start');
  return {reinjectAll:async()=>{},stop:async options=>{await new Promise(resolve=>setTimeout(resolve,100));log('stop '+(options?.removePane===true));}};
 };
`;

test('the settings tab leaves Antigravity when the pet is quit, but not when it is hot-restarted',windowsOnly,async()=>{
 const host=await startManagedHost(recordingBridge);
 const bridge=()=>host.lines('bridge.txt');
 try{
  await waitUntil(()=>host.starts().length===1&&bridge().length===1,'the pet did not start');
  host.request('hot-restart',{force:true});
  assert.equal((await host.result()).ok,true);
  await waitUntil(()=>bridge().length===3,'the bridge was not reloaded');
  // What the tray command leaves behind on its way out.
  fs.writeFileSync(path.join(host.dataDir,'runtime.json'),JSON.stringify({pid:null,stopped:Date.now()}));
  await waitUntil(()=>!isRunning(host.hostPid),'the host did not exit');
  assert.deepEqual(bridge(),['start','stop false','start','stop true']);
 }finally{await host.close();}
});

/** Sends one command, lets the host's clock run past every time limit once the pet had its chance, and records the answer. */
const commandingBridge=(op:string,taken:boolean)=>`
 const fs=require('node:fs'),path=require('node:path'),data=process.env.GEMINI_PET_DATA,inbox=path.join(data,'inbox');
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 exports.startSettingsBridge=host=>{
  (async()=>{
   while(!fs.existsSync(path.join(data,'starts.txt')))await wait(25);
   const reply=host.sendCommand(${JSON.stringify(op)});
   // The pet removes a request from its inbox before it acts on it.
   if(${taken})for(const name of fs.readdirSync(inbox))fs.unlinkSync(path.join(inbox,name));
   const now=Date.now;Date.now=()=>now()+31000;
   const answer=await reply;
   Date.now=now;
   fs.writeFileSync(path.join(data,'answer.tmp'),JSON.stringify(answer));
   fs.renameSync(path.join(data,'answer.tmp'),path.join(data,'answer.json'));
  })();
  return {reinjectAll:async()=>{},stop:async()=>{}};
 };
`;

for(const [name,op,taken,expected] of [
 ['a diagnostics export whose save dialog is still open is not reported as failed','export-diagnostics',true,{ok:true}],
 ['a diagnostics export that the pet never took names the time it waited','export-diagnostics',false,{ok:false,error:'等待桌寵回應逾時（30 秒）'}],
 ['another command without an answer still fails','open-mini',true,{ok:false,error:'等待桌寵回應逾時（4 秒）'}],
] as const)test(name,windowsOnly,async()=>{
 const host=await startManagedHost(commandingBridge(op,taken));
 try{
  const file=path.join(host.dataDir,'answer.json');
  await waitUntil(()=>fs.existsSync(file),'the command was not answered');
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),expected);
 }finally{await host.close();}
});

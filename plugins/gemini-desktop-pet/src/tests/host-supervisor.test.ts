import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {describe,test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestDirectory} from './scratch';

/** A stand-in for Electron's main. Each launch appends its pid to launches.txt; `behaviour` runs with n = launch number. */
const petMain=(tag:string,behaviour='',ready='register();')=>`
 const fs=require('node:fs'),path=require('node:path');
 const data=process.env.GEMINI_PET_DATA,host=Number(process.env.GEMINI_PET_HOST_PID),inbox=path.join(data,'inbox');
 // Windows reuses pids quickly, so the tests recognise a live stand-in by its pipe.
 require('node:net').createServer().listen('\\\\\\\\.\\\\pipe\\\\'+path.basename(data)+'-'+process.pid,()=>{
 fs.appendFileSync(path.join(data,'launches.txt'),${JSON.stringify(tag)}+' '+process.pid+'\\n');
 const n=fs.readFileSync(path.join(data,'launches.txt'),'utf8').trim().split('\\n').length;
 const record=value=>fs.writeFileSync(path.join(data,'runtime.json'),JSON.stringify(value));
 const register=()=>record({pid:process.pid,started:Date.now()});
 let other=()=>{};
 let quit=()=>{record({pid:null,stopped:Date.now(),stoppedPid:process.pid});process.exit(0);};
 ${behaviour}
 ${ready}
 fs.mkdirSync(inbox,{recursive:true});
 setInterval(()=>{
  for(const name of fs.readdirSync(inbox).filter(v=>v.endsWith('.json'))){
   let e;try{e=JSON.parse(fs.readFileSync(path.join(inbox,name),'utf8'));fs.unlinkSync(path.join(inbox,name));}catch{continue;}
   if(e.event==='quit'&&e.pid===process.pid&&e.hostPid===host)quit();
   else other(e);
  }
 },25);
 // Never outlive a killed host.
 setInterval(()=>{try{process.kill(host,0);}catch{process.exit(0);}},200);
 setTimeout(()=>process.exit(0),90000);
 });
`;

function tree(root:string,files:Record<string,string>){
 for(const [rel,content] of Object.entries(files)){
  fs.mkdirSync(path.dirname(path.join(root,rel)),{recursive:true});
  fs.writeFileSync(path.join(root,rel),content);
 }
}

function pluginFiles(tag:string,main:string):Record<string,string>{
 const compiled=Object.fromEntries(['host','host-support','io','hot-updater'].map(name=>[`dist/${name}.js`,fs.readFileSync(path.join(__dirname,'..',`${name}.js`),'utf8')]));
 const sdk=Object.fromEntries(['client','session','protocol','address','companion-contract'].map(name=>[`pet/bridge-sdk/${name}.js`,'']));
 return {...compiled,...sdk,'plugin.json':JSON.stringify({version:tag}),'dist/main.js':main,'dist/renderer.js':'','dist/preload.js':'',
  'ui/style.css':'','ui/antigravity-settings-pane.js':'','assets/character.json':'{}'};
}

class Rig{
 readonly root=createTestDirectory();
 readonly data=createTestDirectory();
 /** A private copy, so a test can make launches fail at once by moving it away. */
 readonly electron=path.join(this.data,'electron.exe');
 host!:ChildProcess;
 extraEnv:Record<string,string>={};
 constructor(main:string,extra:Record<string,string>={}){tree(this.root,{...pluginFiles('v1',main),...extra});fs.copyFileSync(process.execPath,this.electron);}
 get env(){return {...process.env,GEMINI_PET_DATA:this.data,GEMINI_PET_ELECTRON:this.electron,GEMINI_PET_TEST:'1',
  GEMINI_PET_DISABLE_CDP_BRIDGE:'1',ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:1',...this.extraEnv};}
 start(nodeArgs:string[]=[]){
  this.host=spawn(process.execPath,[...nodeArgs,path.join(this.root,'dist/host.js')],{windowsHide:true,stdio:'ignore',env:this.env});
  return this;
 }
 launches(){
  try{return fs.readFileSync(path.join(this.data,'launches.txt'),'utf8').trim().split('\n').map(line=>{const [tag,pid]=line.split(' ');return {tag,pid:Number(pid)};});}
  catch{return [];}
 }
 alive(pid:number){return fs.readdirSync('\\\\.\\pipe\\').includes(path.basename(this.data)+'-'+pid);}
 running(){return this.launches().filter(row=>this.alive(row.pid));}
 async until(check:()=>boolean,message:string,ms=15000){
  const deadline=Date.now()+ms*2;
  while(!check()){if(Date.now()>deadline)assert.fail(message);await delay(30);}
 }
 async ready(){await this.until(()=>this.launches().length>0&&this.runtime()?.pid===this.launches()[0].pid,'pet did not start');}
 runtime(){try{return JSON.parse(fs.readFileSync(path.join(this.data,'runtime.json'),'utf8'));}catch{return undefined;}}
 record(value:unknown){fs.writeFileSync(path.join(this.data,'runtime.json'),JSON.stringify(value));}
 request(action:string,payload:object={},at=Date.now()){
  const id=randomUUID(),dir=path.join(this.data,'host-control');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,id+'.tmp'),JSON.stringify({id,action,payload,at}));
  fs.renameSync(path.join(dir,id+'.tmp'),path.join(dir,id+'.json'));
  return id;
 }
 async result(id:string,ms=20000){
  const file=path.join(this.data,'host-control-results',id+'.json');
  await this.until(()=>fs.existsSync(file),'host did not answer',ms);
  return JSON.parse(fs.readFileSync(file,'utf8'));
 }
 async exitCode(ms=15000){
  await this.until(()=>this.host.exitCode!==null||this.host.signalCode!==null,'host did not exit',ms);
  return this.host.exitCode;
 }
 async close(){
  if(this.host&&this.host.exitCode===null&&this.host.signalCode===null){const gone=once(this.host,'exit');this.host.kill();await gone;}
  await this.reap();
 }
 async reap(){
  for(const {pid} of this.running())try{process.kill(pid);}catch{}
  await this.until(()=>!this.running().length,'stand-in pet did not exit');
 }
}

function scenario(name:string,rig:()=>Rig,run:(rig:Rig)=>Promise<void>){
 test(name,{timeout:120000,skip:process.platform!=='win32'},async()=>{
  const it=rig();
  try{await run(it);}finally{await it.close();}
 });
}

describe('host supervisor',{concurrency:3},()=>{
 scenario('a failed relaunch is retried until a pet runs',()=>new Rig(petMain('v1')).start(),async rig=>{
  await rig.ready();
  fs.renameSync(rig.electron,rig.electron+'.away');
  assert.equal((await rig.result(rig.request('hot-restart'))).ok,false);
  fs.renameSync(rig.electron+'.away',rig.electron);
  await rig.until(()=>rig.launches().length===2,'no pet was relaunched');
  await delay(3500);
  assert.equal(rig.host.exitCode,null);
  const status=await rig.result(rig.request('host-status'));
  assert.equal(status.running,true);
  assert.equal(status.restarting,false);
  assert.equal(status.childPid,rig.launches()[1].pid);
 });

 scenario('the host exits with a failure when no relaunch succeeds',()=>new Rig(petMain('v1')).start(),async rig=>{
  await rig.ready();
  fs.renameSync(rig.electron,rig.electron+'.away');
  rig.request('hot-restart');
  assert.equal(await rig.exitCode(25000),1);
  assert.equal(rig.launches().length,1);
 });

 scenario('an exception while syncing brings the pet back',()=>{
  const real=fs.readFileSync(path.join(__dirname,'../hot-updater.js'),'utf8');
  return new Rig(petMain('v1'),{'dist/updater-real.js':real,'dist/hot-updater.js':`module.exports={...require('./updater-real.js'),syncFromSource(){throw Object.assign(Error('locked'),{code:'EBUSY'});}};`}).start();
 },async rig=>{
  const source=createTestDirectory();tree(source,pluginFiles('v2',petMain('v2')));
  await rig.ready();
  const result=await rig.result(rig.request('hot-update',{sourceDir:source}));
  assert.equal(result.ok,false);
  assert.equal(result.error,'locked');
  await rig.until(()=>rig.launches().length===2&&rig.running().length===1,'no pet was relaunched');
  await delay(2500);
  assert.equal(rig.host.exitCode,null);
  assert.deepEqual(rig.running(),[rig.launches()[1]]);
 });

 scenario('an update that stays alive without becoming ready is rolled back',()=>new Rig(petMain('v1')).start(),async rig=>{
  const source=createTestDirectory();tree(source,pluginFiles('v2',petMain('v2','','')));
  await rig.ready();
  const result=await rig.result(rig.request('hot-update',{sourceDir:source}),40000);
  assert.equal(result.ok,false);
  assert.equal(result.rolledBack,true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(rig.root,'plugin.json'),'utf8')).version,'v1');
  await rig.until(()=>rig.running().length===1&&rig.running()[0].tag==='v1','the old version is not running');
 });

 scenario('a slow update is accepted, reports a changed host and a repeat is a no-op',()=>new Rig(petMain('v1')).start(),async rig=>{
  const source=createTestDirectory();
  const files=pluginFiles('v2',petMain('v2','','setTimeout(register,4000);'));
  tree(source,{...files,'dist/host.js':files['dist/host.js']+'\n// v2'});
  await rig.ready();
  const before=(await rig.result(rig.request('host-status'))).buildHash;
  const result=await rig.result(rig.request('hot-update',{sourceDir:source}));
  assert.equal(result.ok,true,result.error);
  assert.equal(result.hostRestartRequired,true);
  const status=await rig.result(rig.request('host-status'));
  assert.notEqual(status.buildHash,before);
  assert.equal(status.buildHash,result.buildHash);
  assert.equal(status.hasRollback,true);
  const again=await rig.result(rig.request('hot-update',{sourceDir:source}));
  assert.equal(again.ok,true);
  assert.equal(again.noChanges,true);
  assert.equal(again.childPid,result.childPid);
  assert.equal(rig.launches().length,2);
 });

 scenario('a stop record of another instance is ignored; the own record carries the exit code',
  ()=>new Rig(petMain('v1','quit=()=>setTimeout(()=>process.exit(0),900);')).start(),async rig=>{
  await rig.ready();
  const {pid}=rig.launches()[0];
  rig.record({pid:null,stopped:Date.now()+500,stoppedPid:pid+1});
  await delay(2800);
  const status=await rig.result(rig.request('host-status'));
  assert.equal(status.running,true);
  assert.equal(status.childPid,pid);
  rig.record({pid:null,stopped:Date.now(),stoppedPid:pid,exitCode:1});
  assert.equal(await rig.exitCode(),1);
 });

 scenario('a recorded failure wins over a clean process exit',
  ()=>new Rig(petMain('v1','setTimeout(()=>{record({pid:null,stopped:Date.now(),stoppedPid:process.pid,exitCode:1});process.exit(0);},700);')).start(),
  async rig=>{assert.equal(await rig.exitCode(),1);});

 scenario('an ordinary quit still ends the host cleanly',()=>new Rig(petMain('v1','setTimeout(()=>quit(),700);')).start(),
  async rig=>{assert.equal(await rig.exitCode(),0);assert.equal(rig.launches().length,1);});

 scenario('a pet that will not leave blocks the cycle, and its late exit is not taken for a user quit',()=>{
  const rig=new Rig(petMain('v1',`if(n===1){quit=()=>{};setInterval(()=>{if(fs.existsSync(path.join(data,'leave')))process.exit(0);},25);}`));
  tree(rig.data,{'no-kill.cjs':`const cp=require('node:child_process'),real=cp.execFile;cp.execFile=(file,args,options,done)=>/taskkill/i.test(file)?setTimeout(done,10):real(file,args,options,done);`});
  return rig.start(['--require',path.join(rig.data,'no-kill.cjs')]);
 },async rig=>{
  const source=createTestDirectory();tree(source,pluginFiles('v2',petMain('v2')));
  await rig.ready();
  const result=await rig.result(rig.request('hot-update',{sourceDir:source}));
  assert.equal(result.ok,false);
  assert.match(result.error,/沒有結束/);
  assert.equal(result.childPid,rig.launches()[0].pid);
  assert.equal(rig.launches().length,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(rig.root,'plugin.json'),'utf8')).version,'v1');
  assert.equal((await rig.result(rig.request('host-status'))).restarting,false);
  fs.writeFileSync(path.join(rig.data,'leave'),'');
  await rig.until(()=>rig.launches().length===2,'no pet was relaunched');
  assert.equal(rig.host.exitCode,null);
 });

 scenario('a shutdown while a failed update is retired still restores the old version',()=>{
  const rig=new Rig(petMain('v1'));
  tree(rig.data,{'stop.cjs':`const cp=require('node:child_process'),real=cp.spawn;let n=0;cp.spawn=(...args)=>{const proc=real(...args);if(++n===2)proc.once('exit',()=>setTimeout(()=>process.emit('SIGTERM'),20));return proc;};`});
  return rig.start(['--require',path.join(rig.data,'stop.cjs')]);
 },async rig=>{
  const source=createTestDirectory();tree(source,pluginFiles('v2',petMain('v2','','')));
  await rig.ready();
  rig.request('hot-update',{sourceDir:source});
  assert.equal(await rig.exitCode(40000),0);
  assert.equal(rig.launches().length,2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(rig.root,'plugin.json'),'utf8')).version,'v1');
 });

 scenario('a page needs a confirmation to change the source directory, and only a real exit removes its pane',()=>{
  const rig=new Rig(petMain('v1',`other=e=>{
   if(e.event!=='confirm-source-dir'||e.pid!==process.pid||e.hostPid!==host)return;
   fs.appendFileSync(path.join(data,'asked.txt'),'x');
   if(e.sourceDir.endsWith('closed'))return process.exit(0);
   fs.mkdirSync(path.join(data,'command-results'),{recursive:true});
   fs.writeFileSync(path.join(data,'command-results',e.id+'.json'),JSON.stringify({ok:true,result:{accepted:e.sourceDir.endsWith('yes')}}));
  };`),{'dist/cdp-settings-bridge.js':`
   const fs=require('node:fs'),path=require('node:path'),data=process.env.GEMINI_PET_DATA;
   exports.startSettingsBridge=host=>{
    const log=line=>fs.appendFileSync(path.join(data,'bridge.txt'),line+' ');log('start');
    const timer=setInterval(()=>{
     let call;try{call=JSON.parse(fs.readFileSync(path.join(data,'page.json'),'utf8'));fs.unlinkSync(path.join(data,'page.json'));}catch{return;}
     host.setSourceDir(call.dir).then(value=>fs.writeFileSync(path.join(data,'page-'+call.n+'.json'),JSON.stringify(value)));
    },25);
    let stopped;
    return {stop:options=>stopped??=(clearInterval(timer),new Promise(done=>setTimeout(()=>{log('stop:'+!!options?.removePane);done();},100))),reinjectAll:async()=>{}};
   };`});
  rig.extraEnv={GEMINI_PET_DISABLE_CDP_BRIDGE:'',GEMINI_PET_CDP_PORT_FILE:path.join(rig.data,'none')};
  return rig.start();
 },async rig=>{
  const base=createTestDirectory(),dir=(name:string)=>{const full=path.join(base,name);fs.mkdirSync(full,{recursive:true});return full;};
  const text=(name:string)=>{try{return fs.readFileSync(path.join(rig.data,name),'utf8');}catch{return '';}};
  let n=0;
  const page=async(target:string)=>{
   const file='page-'+(++n)+'.json';
   tree(rig.data,{'page.tmp':JSON.stringify({n,dir:target})});fs.renameSync(path.join(rig.data,'page.tmp'),path.join(rig.data,'page.json'));
   await rig.until(()=>text(file).endsWith('}'),'the page got no answer');
   return JSON.parse(text(file));
  };
  const saved=()=>text('updater-prefs.json')?JSON.parse(text('updater-prefs.json')).sourceDir:undefined;
  await rig.ready();
  assert.match((await page('\\\\server\\share')).error,/網路或裝置/);
  assert.equal(text('asked.txt'),'');
  assert.match((await page(dir('no'))).error,/已取消/);
  assert.equal(saved(),undefined);
  assert.equal((await page(dir('yes'))).ok,true);
  assert.equal(saved(),dir('yes'));
  assert.equal((await page(dir('yes'))).ok,true);
  assert.equal(text('asked.txt'),'xx');
  // The pet's own settings window uses the other channel and needs no second question.
  assert.equal((await rig.result(rig.request('set-source-dir',{sourceDir:dir('no')}))).ok,true);
  assert.equal(text('asked.txt'),'xx');
  // An older build restored under this host cannot ask, so the page is refused at once.
  const updaterFile=path.join(rig.root,'dist/hot-updater.js'),real=fs.readFileSync(updaterFile,'utf8');
  tree(rig.root,{'dist/updater-real.js':real,'dist/hot-updater.js':`module.exports={...require('./updater-real.js'),sourceDirPolicyError:undefined};`});
  await rig.result(rig.request('check-update'));
  const asked=Date.now(),refused=await page(dir('yes'));
  assert.equal(refused.ok,false);
  assert.match(refused.error,/設定視窗.*重新啟動 Antigravity/);
  assert.ok(Date.now()-asked<20000);
  assert.equal(text('asked.txt'),'xx');
  assert.equal(saved(),dir('no'));
  assert.equal((await rig.result(rig.request('set-source-dir',{sourceDir:dir('yes')}))).ok,true);
  assert.equal(saved(),dir('yes'));
  fs.writeFileSync(updaterFile,real);
  await rig.result(rig.request('check-update'));
  assert.match((await rig.result(rig.request('hot-update',{sourceDir:'\\\\server\\share'}))).error,/網路或裝置/);
  fs.writeFileSync(path.join(rig.data,'updater-prefs.json'),JSON.stringify({sourceDir:'\\\\?\\C:\\x'}));
  assert.match((await rig.result(rig.request('hot-update'))).error,/網路或裝置/);
  assert.equal((await rig.result(rig.request('hot-restart'))).ok,true);
  await rig.until(()=>text('bridge.txt')==='start stop:false start ','the bridge was not reloaded');
  // The pet goes away while it is asking: nothing is saved, and the pane is removed before the host exits.
  const before=saved();
  tree(rig.data,{'page.json':JSON.stringify({n:99,dir:dir('closed')})});
  assert.equal(await rig.exitCode(),0);
  assert.equal(saved(),before);
  assert.equal(text('bridge.txt'),'start stop:false start stop:true ');
 });

 scenario('stale and duplicate hot actions are refused',()=>new Rig(petMain('v1')),async rig=>{
  const stale=rig.request('hot-restart',{},Date.now()-60000);
  rig.start();
  assert.equal((await rig.result(stale)).code,'request-expired');
  await rig.ready();
  const ids=[rig.request('hot-restart'),rig.request('hot-restart')];
  const results=await Promise.all(ids.map(id=>rig.result(id)));
  assert.deepEqual(results.map(row=>row.ok).sort(),[false,true]);
  assert.equal(rig.launches().length,2);
 });

 scenario('status requests hash the installed tree once until a hot cycle',()=>{
  const real=fs.readFileSync(path.join(__dirname,'../hot-updater.js'),'utf8');
  return new Rig(petMain('v1'),{'dist/updater-real.js':real,'dist/hot-updater.js':`const real=require('./updater-real.js');module.exports={...real,computeBuildHash(root){require('node:fs').appendFileSync(require('node:path').join(process.env.GEMINI_PET_DATA,'hashes.txt'),'x');return real.computeBuildHash(root);}};`}).start();
 },async rig=>{
  const hashes=()=>fs.readFileSync(path.join(rig.data,'hashes.txt'),'utf8').length;
  await rig.ready();
  for(let i=0;i<3;i++)assert.match((await rig.result(rig.request('host-status'))).buildHash,/^[0-9a-f]{12}$/);
  assert.equal(hashes(),1);
  assert.equal((await rig.result(rig.request('hot-restart'))).ok,true);
  const after=hashes();
  await rig.result(rig.request('host-status'));
  assert.equal(hashes(),after+1);
 });

 scenario('requests are served without a directory watcher',()=>{
  const rig=new Rig(petMain('v1'));
  tree(rig.data,{'no-watch.cjs':`require('node:fs').watch=()=>{throw Error('unavailable');};`});
  return rig.start(['--require',path.join(rig.data,'no-watch.cjs')]);
 },async rig=>{
  await rig.ready();
  assert.equal((await rig.result(rig.request('host-status'),3500)).running,true);
 });

 test('closing the owner during an update neither syncs nor launches another pet',{timeout:120000,skip:process.platform!=='win32'},async()=>{
  const rig=new Rig(petMain('v1','quit=()=>setTimeout(()=>process.exit(0),600);'));
  const source=createTestDirectory();tree(source,pluginFiles('v2',petMain('v2')));
  const marker=path.join(rig.data,'marker.cjs');
  fs.writeFileSync(marker,`require('node:net').createServer().listen('\\\\\\\\.\\\\pipe\\\\'+${JSON.stringify(path.basename(rig.data))}+'-'+process.pid).unref();`);
  const manager=spawn(process.execPath,['-e',`
   const child=require('node:child_process').spawn(process.execPath,['--require',process.argv[2],process.argv[1]],{detached:true,windowsHide:true,stdio:'ignore'});
   child.once('spawn',()=>process.send(child.pid));setInterval(()=>{},1000);
  `,path.join(rig.root,'dist/host.js'),marker],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],env:rig.env});
  let host=0;
  try{
   [host]=await once(manager,'message') as [number];
   await rig.ready();
   assert.ok(rig.alive(host));
   rig.request('hot-update',{sourceDir:source});
   await rig.until(()=>!fs.readdirSync(path.join(rig.data,'host-control')).some(name=>name.endsWith('.json')),'request was not taken');
   await delay(150);
   const gone=once(manager,'exit');manager.kill();await gone;
   await rig.until(()=>!rig.alive(host),'host did not exit',15000);
   assert.equal(rig.launches().length,1);
   assert.equal(JSON.parse(fs.readFileSync(path.join(rig.root,'plugin.json'),'utf8')).version,'v1');
  }finally{
   if(manager.exitCode===null&&manager.signalCode===null)manager.kill();
   if(host)try{process.kill(host);}catch{}
   await rig.reap();
  }
 });
});

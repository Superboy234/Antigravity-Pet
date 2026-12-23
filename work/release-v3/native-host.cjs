const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {NAMES,read,within,noLinks}=require('./coordinator.cjs'),{withLock}=require('./lock.cjs');
const tools=path.join(os.homedir(),'Documents/Codex/tools'),system=path.join(process.env.SystemRoot||'C:\\Windows','System32');
function run(file,args,code,env=process.env){try{return execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],env}).trim();}catch{throw Error(code);}}
function regular(file){if(!path.isAbsolute(file)||!fs.statSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('invalid-runtime-file');}
class WindowsHost {
 constructor(layout,options={}){if(process.platform!=='win32')throw Error('windows-required');this.layout=layout;this.agy=options.agy??path.join(tools,'antigravity-cli/agy.exe');this.python=options.python??path.join(tools,'local-conversation-links/runtime/Scripts/python.exe');}
 verifyRuntimes(r){for(const file of Object.values(r))regular(file);if(!/^v24\./.test(run(r.node,['--version'],'node-version-unavailable')))throw Error('node-24-required');if(!/^Python 3\.14\./.test(run(r.python,['--version'],'python-version-unavailable')))throw Error('python-314-required');const electron=fs.openSync(r.electron,'r');try{const header=Buffer.alloc(2);fs.readSync(electron,header,0,2,0);if(header.toString()!=='MZ')throw Error('windows-electron-required');}finally{fs.closeSync(electron);}regular(path.join(path.dirname(r.python),'pythonw.exe'));}
 validate(root){regular(this.agy);run(this.agy,['plugin','validate','--strict',root],'plugin-strict-validation-failed');}
 desktopExecutableFingerprint(){
  return this.desktopProgramFingerprint('Antigravity.exe');
 }
 desktopFingerprint(){
  return this.desktopResourceFingerprint('app.asar');
 }
 desktopLanguageServerFingerprint(){
  return this.desktopResourceFingerprint('bin/language_server.exe');
 }
 desktopResourceFingerprint(relative){
  return this.desktopProgramFingerprint(relative,'resources');
 }
 desktopProgramFingerprint(relative,subdirectory=''){
  const root=path.join(os.homedir(),'AppData/Local/Programs/Antigravity',subdirectory);
  const file=within(path.join(root,relative),root);
  noLinks(file);regular(file);
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 }
 processStatus(){
  const roots=[...NAMES.map(name=>path.join(this.layout.config,'plugins',name)),...Object.values(this.layout.data),this.layout.runtime,path.join(tools,'gemini-pet-electron/0.2.0')].map(p=>path.resolve(p).replace(/\\/g,'/')+'/');
  const recordedPids=Object.values(this.layout.data).map(dir=>read(path.join(dir,'runtime.json'),{}).pid).filter(pid=>Number.isSafeInteger(pid)&&pid>0);
  const linksRuntime=read(path.join(this.layout.data['local-conversation-links'],'runtime.json'),{});
  const legacyLinksPid=linksRuntime.version==='0.2.0'&&recordedPids.includes(linksRuntime.pid)?linksRuntime.pid:null;
  const scope=Buffer.from(JSON.stringify({roots,recordedPids,legacyLinksPid,legacyLinksPython:this.python.replace(/\\/g,'/')}),'utf8').toString('base64');
  const output=run(path.join(system,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',fs.readFileSync(path.join(__dirname,'processes.ps1'),'utf8')],'process-inspection-unavailable',{...process.env,GEMINI_V3_PROCESS_SCOPE:scope});
  const value=JSON.parse(output);for(const k of ['appCount','cliCount','ownedRuntimeCount','unverifiedOwnedPidCount'])if(!Number.isSafeInteger(value[k])||value[k]<0)throw Error('invalid-process-inspection');return value;
 }
 appRunning(){this.lastProcessStatus=this.processStatus();return this.lastProcessStatus.appCount>0;}
 assertOwnedProcessesStopped(){const info=this.lastProcessStatus??this.processStatus();this.lastProcessStatus=undefined;if(info.cliCount||info.ownedRuntimeCount||info.unverifiedOwnedPidCount)throw Error('owned-runtime-or-cli-still-running-no-change');}
 privateDirectory(dir){
  const absolute=path.resolve(dir);if(![this.layout.backups,this.layout.runtime,...Object.values(this.layout.data)].some(root=>{if(absolute===path.resolve(root))return true;try{within(absolute,root);return true;}catch{return false;}}))throw Error('private-directory-outside-owned-layout');
  noLinks(absolute);fs.mkdirSync(absolute,{recursive:true});
  if(!this.sid){const who=run(path.join(system,'whoami.exe'),['/user','/fo','csv','/nh'],'current-user-sid-unavailable');this.sid=who.match(/(S-1-[0-9]+(?:-[0-9]+)+)"?$/)?.[1];if(!this.sid)throw Error('current-user-sid-unavailable');}
  run(path.join(system,'icacls.exe'),[absolute,'/inheritance:r','/grant:r','*'+this.sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],'private-directory-acl-failed');
 }
 async withUpgradeLock(action){
  regular(this.python);
  noLinks(this.layout.backups);
  return withLock({directory:this.layout.backups,python:this.python},lease=>{
   this.privateDirectory(this.layout.backups);
   return action(lease);
  });
 }
 registry(action,args=[]){regular(this.python);return run(this.python,['-I',path.join(__dirname,'registry.py'),action,...args],'registry-'+action+'-failed');}
 checkRegistryOwner(){const value=JSON.parse(this.registry('check'));if(value.safe!==true)throw Error('registry-ownership-unconfirmed');return {safe:true,present:value.owner!==null};}
 registrySnapshot(file){within(file,this.layout.backups);noLinks(path.dirname(file));this.registry('backup',['--file',file]);}
 registerScheme(plugin,python,data){if(path.resolve(plugin)!==path.join(this.layout.config,'plugins','local-conversation-links')||path.resolve(data)!==this.layout.data['local-conversation-links'])throw Error('wrong-registry-target');this.registry('install',['--plugin',plugin,'--python',python,'--data',data]);}
 restoreRegistry(file){within(file,this.layout.backups);noLinks(file);this.registry('restore',['--file',file]);}
 install(source){const manifest=read(path.join(source,'plugin.json'),{});if(!NAMES.includes(manifest.name))throw Error('plugin-not-owned');regular(this.agy);run(this.agy,['plugin','install',source],'plugin-install-failed:'+manifest.name);}
 removeRegistration(name){if(!NAMES.includes(name))throw Error('plugin-not-owned');const target=within(path.join(this.layout.config,'plugins',name),path.join(this.layout.config,'plugins'));noLinks(target);if(!fs.existsSync(target))return;const manifest=read(path.join(target,'plugin.json'),{});if(manifest.name!==name)throw Error('plugin-not-owned');regular(this.agy);run(this.agy,['plugin','uninstall',name],'plugin-uninstall-failed:'+name);}
}
module.exports={WindowsHost};

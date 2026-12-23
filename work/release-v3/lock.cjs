const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
function deadline(promise,ms,code){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(code)),ms);})]).finally(()=>clearTimeout(timer));}
async function acquireLock({directory,python}){
 if(!path.isAbsolute(directory)||!path.isAbsolute(python)||!fs.statSync(python).isFile())throw Error('invalid-lock-runtime');
 fs.mkdirSync(directory,{recursive:true,mode:0o700});if(fs.lstatSync(directory).isSymbolicLink())throw Error('symlink-lock-directory');
 const child=spawn(python,['-I',path.join(__dirname,'lock.py'),'--lock',path.join(directory,'.upgrade.lock')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 let resolveReady,rejectReady,buffer='',ready=false;
 const announced=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;}),terminal=new Promise(resolve=>{child.once('exit',(code,signal)=>{if(!ready)rejectReady(Error('upgrade-lock-unavailable'));resolve({code,signal});});child.once('error',()=>{rejectReady(Error('upgrade-lock-unavailable'));resolve({code:null,signal:null});});});
 child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{buffer+=chunk;if(buffer.length>1024){rejectReady(Error('invalid-lock-result'));child.stdin.end();return;}const end=buffer.indexOf('\n');if(end<0)return;try{const record=JSON.parse(buffer.slice(0,end));if(record.locked!==true)throw Error(record.code==='upgrade-busy'?'upgrade-busy':'upgrade-lock-unavailable');ready=true;resolveReady();}catch(error){rejectReady(error);child.stdin.end();}});
 child.stdin.on('error',()=>{});
 try{await deadline(announced,5000,'upgrade-lock-timeout');}catch(error){child.stdin.end();await deadline(terminal,1000,'lock-helper-exit-timeout').catch(()=>{child.kill();});throw error;}
 let released=false;
 return {
  pid:child.pid,
  assertHeld(){if(released||child.exitCode!==null||child.signalCode!==null)throw Error('upgrade-lock-lost');try{process.kill(child.pid,0);}catch{throw Error('upgrade-lock-lost');}},
  async release(){if(released)return;released=true;child.stdin.end('release\n');const result=await deadline(terminal,5000,'lock-helper-exit-timeout').catch(async error=>{child.kill();await terminal;throw error;});if(result.code!==0)throw Error('upgrade-lock-release-unconfirmed');}
 };
}
async function withLock(options,action){const lock=await acquireLock(options);try{return await action(lock);}finally{await lock.release();}}
module.exports={acquireLock,withLock,deadline};

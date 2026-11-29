/** Managed Node supervisor: owns exactly one Electron process tree. */
import {spawn,execFile,execFileSync} from 'node:child_process';import path from 'node:path';import {read,emit,DATA} from './io';
const root=path.resolve(__dirname,'..');const install=read<any>(path.join(DATA,'v2-install.json'),{});
const exe=process.env.GEMINI_PET_ELECTRON||path.join(install.runtime||'', 'electron/electron.exe');
const managedParent=process.platform==='win32'&&process.env.ANTIGRAVITY_LS_ADDRESS?process.ppid:undefined;
function parentGone(pid:number){try{process.kill(pid,0);return false;}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}}
if(managedParent&&parentGone(managedParent))process.exit(0);
const started=Date.now();let ending=false;let exitCode=0;
const smoke=process.argv.includes('--smoke');if(smoke&&!process.env.GEMINI_PET_TEST)throw Error('冒煙測試必須使用隔離測試環境');
const child=spawn(exe,[path.join(root,'dist/main.js'),...(smoke?['--smoke']:[])],{windowsHide:true,stdio:'inherit',env:{...process.env,GEMINI_PET_HOST_PID:String(process.pid)}});
function stop(code=0){
 if(ending)return;
 ending=true;exitCode=code;
 if(!child.pid){process.exit(code);return;}
 const pid=child.pid;
 try{emit({event:'quit',pid,hostPid:process.pid,at:Date.now()});}catch{/* The bounded fallback still retires the child. */}
 setTimeout(()=>{
  if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:3000},()=>process.exit(code));
  else{child.kill('SIGTERM');setTimeout(()=>process.exit(code),500);}
 },3500);
}
child.once('error',()=>stop(1));
child.once('exit',(code,signal)=>process.exit(ending?exitCode:code??(signal?1:0)));
let appHosts:number[]=[];
if(!managedParent&&process.platform==='win32')try{const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"@(Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress"],{encoding:'utf8',windowsHide:true,timeout:5000});const ids=JSON.parse(result);appHosts=(Array.isArray(ids)?ids:[ids]).filter(Number.isInteger);}catch{}
setInterval(()=>{
 const runtime=read<any>(path.join(DATA,'runtime.json'),{});
 if(runtime.pid===null&&runtime.stopped>=started){stop();return;}
 // Match Bridge's managed-lifetime rule. Another Desktop instance can outlive this sidecar.
 if(managedParent?parentGone(managedParent):appHosts.length>0&&!appHosts.some(pid=>{try{process.kill(pid,0);return true;}catch{return false;}}))stop();
},400);
process.on('SIGTERM',()=>stop());process.on('SIGINT',()=>stop());

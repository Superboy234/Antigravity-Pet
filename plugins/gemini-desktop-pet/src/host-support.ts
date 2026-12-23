import {execFileSync} from 'node:child_process';
import path from 'node:path';

const REQUEST_MAX_AGE_MS=15000;
const REQUEST_MAX_SKEW_MS=5000;

/** Bare names would resolve through a PATH that other software may have changed. */
export function systemTool(name:string,env:NodeJS.ProcessEnv=process.env):string{
 const root=env.SystemRoot&&/^[a-z]:[\\/]/i.test(env.SystemRoot)?env.SystemRoot:'C:\\Windows';
 return path.win32.join(root,'System32',name==='powershell.exe'?'WindowsPowerShell\\v1.0\\powershell.exe':name);
}

export function findAppHosts(query:(file:string,args:string[])=>string=(file,args)=>execFileSync(file,args,{encoding:'utf8',windowsHide:true,timeout:5000})):number[]{
 try{
  const ids=JSON.parse(query(systemTool('powershell.exe'),['-NoProfile','-NonInteractive','-Command',"@(Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress"]));
  return (Array.isArray(ids)?ids:[ids]).filter(Number.isInteger);
 }catch{return [];}
}

export function requestExpired(at:unknown,now=Date.now()):boolean{
 return typeof at!=='number'||!Number.isFinite(at)||now-at>REQUEST_MAX_AGE_MS||at-now>REQUEST_MAX_SKEW_MS;
}

/**
 * runtime.json is shared by successive instances, so a stop record counts only for the child that wrote it.
 * Builds without stoppedPid clear the record only while it holds their own pid, so a child seen registered owns it.
 */
export function ownsStopRecord(runtime:any,child:{pid?:number;startedAt:number;registered:boolean}):boolean{
 if(!child.pid||!runtime||runtime.pid!==null||!(runtime.stopped>=child.startedAt))return false;
 return runtime.stoppedPid===undefined?child.registered:runtime.stoppedPid===child.pid;
}

export function recordedExitCode(runtime:any):number{
 const code=runtime?.exitCode;
 return Number.isInteger(code)&&code>0&&code<256?code:0;
}

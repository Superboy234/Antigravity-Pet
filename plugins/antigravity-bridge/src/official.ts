import {execFile} from 'node:child_process';import path from 'node:path';import os from 'node:os';
export function agentApi(args:string[],timeout=40000):Promise<string>{
 if(!process.env.ANTIGRAVITY_LS_ADDRESS)return Promise.reject(Error('official-not-managed'));
 const exe=process.env.AGY_BRIDGE_AGENT_EXE||path.join(os.homedir(),'AppData/Local/Programs/Antigravity/resources/bin/language_server.exe');
 return new Promise((resolve,reject)=>execFile(exe,['agentapi',...args],{encoding:'utf8',timeout,windowsHide:true,maxBuffer:1048576},(err,out)=>{if(err){reject(Error(err.killed?'official-result-unknown':'official-command-failed'));return;}resolve(out);}));
}

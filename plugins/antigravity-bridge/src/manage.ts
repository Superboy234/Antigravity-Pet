import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFileSync} from 'node:child_process';
import {BridgeClient} from './client';import {bridgeData} from './address';import {read} from './storage';
const root=path.resolve(__dirname,'..');
async function main(){const action=process.argv[2]??'diagnose';
 if(action==='validate'){
  for(const file of ['plugin.json','hooks.json','sidecars/bridge/sidecar.json','dist/server.js','dist/hook.js','dist/hook-event.js','dist/client.js','docs/INTERFACES.md'])if(!fs.existsSync(path.join(root,file)))throw Error('missing-package-file');
  const agy=process.env.AGY_EXE??path.join(os.homedir(),'Documents/Codex/tools/antigravity-cli/agy.exe');
  process.stdout.write(execFileSync(agy,['plugin','validate','--strict',root],{encoding:'utf8',windowsHide:true}));return;
 }
 if(action!=='diagnose')throw Error('release-gates-pending-use-coordinated-upgrade');
 const client=new BridgeClient();try{const capabilities=await client.request('capabilities');const health=await client.request('health');console.log(JSON.stringify({capabilities,health},null,2));}
 catch{const runtime=read<any>(path.join(bridgeData(),'runtime.json'),{});console.log(JSON.stringify({connected:false,code:'bridge-unavailable',version:runtime.version??null,managed:runtime.managed===true}));process.exitCode=1;}
 finally{client.close();}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});

import {execFile} from 'node:child_process';import path from 'node:path';import os from 'node:os';import fs from 'node:fs';import {read} from './io';
export interface VisibleObservation{ok:boolean;foreground?:boolean;cid?:string;title?:string;state?:'waiting'|'error';font?:string;size?:number;code?:string;source:'visible-ui';}
export async function observe():Promise<VisibleObservation>{
  const root=path.join(os.homedir(),'.gemini');const install=read<any>(path.join(root,'antigravity/sidecar_data/local-conversation-links/broker/data/install.json'),{});const helper=path.resolve(__dirname,'../platform/observe.py');
  if(!install.python||!fs.existsSync(helper))return {ok:false,source:'visible-ui',code:'adapter-not-installed'};
  return new Promise(resolve=>execFile(install.python,[helper],{timeout:6000,windowsHide:true,maxBuffer:65536},(err,out)=>{if(err){resolve({ok:false,source:'visible-ui',code:'adapter-unavailable'});return;}try{resolve(JSON.parse(out));}catch{resolve({ok:false,source:'visible-ui',code:'invalid-adapter-result'});}}));
}

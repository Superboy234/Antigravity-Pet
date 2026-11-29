import type {RpcClient} from './context';
import {OUTSIDE_PROJECT} from './projects';
import type {SlashRoute} from './native-candidates';

export const BROWSER_PROOF='context.browser';
const record=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);

/** Local Desktop only. No state is changed, and an unknown route or policy
 * cannot be inferred from the presence of a slash command. */
export async function requireBrowserPolicy(rpc:RpcClient,{cid,projectId}:SlashRoute){
 if(!cid||!rpc.conversationCloud)throw Error('browser-route-unverified');
 const project=projectId&&projectId!==OUTSIDE_PROJECT?projectId:undefined;
 const [cloud,nativeProject]=await Promise.all([
  rpc.conversationCloud(cid).catch(()=>undefined),
  project?rpc.call('ReadProject',{id:project},2500).catch(()=>undefined):undefined,
 ]);
 if(cloud!==false)throw Error(cloud===true?'browser-policy-denied':'browser-route-unverified');
 if(project){
  const row=nativeProject?.project;
  if(row?.id!==project||nativeProject?.notFoundOnDisk===true||row.archived===true)
   throw Error('browser-route-unverified');
  // The native renderer falls back to the summary cloud flag for the
  // unspecified backend. An explicit non-local backend is out of scope.
  if(![undefined,0,1,'BACKEND_TYPE_UNSPECIFIED','BACKEND_TYPE_LOCAL'].includes(row.backendType))
   throw Error('browser-policy-denied');
 }
 const [flags,admin]=await Promise.all([
  rpc.call('GetMendelFlags',{},2500).catch(()=>undefined),
  rpc.call('FetchAdminControls',{},2500).catch(()=>undefined),
 ]);
 const entries=flags?.experimentConfig?.experiments;
 if(!Array.isArray(entries)||!record(admin)||
    admin.adminControlsApplicable!==undefined&&typeof admin.adminControlsApplicable!=='boolean')
  throw Error('browser-policy-unverified');
 const flag=entries.filter(row=>row?.keyString==='enable-browser-subagent-v2');
 if(!flag.length||flag.length===1&&flag[0].disabled===true)throw Error('browser-policy-denied');
 if(flag.length!==1||flag[0].disabled!==undefined&&flag[0].disabled!==false)
  throw Error('browser-policy-unverified');
 if(admin.adminControlsApplicable===true){
  const controls=admin.browserControls;
  if(controls!==undefined&&!record(controls)||controls?.browserEnabled!==undefined&&typeof controls.browserEnabled!=='boolean')
   throw Error('browser-policy-unverified');
  if(controls?.browserEnabled===false)throw Error('browser-policy-denied');
 }
}

export async function requireChromeReady(rpc:RpcClient){
 const status=await rpc.call('CheckDevToolsActivePort',{},2500).catch(()=>undefined);
 if(!record(status)||status.exists!==true)throw Error('browser-chrome-not-ready');
}

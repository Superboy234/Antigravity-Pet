import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {CandidateQuery,ContextItem,PromptArgument,UUID} from './protocol';

/** Native schemas and mappings are from the Desktop 2.29 UI snapshot, not the
 * older IDE SDK. See research/bridge-native-plus.md for provenance. This module
 * returns server-side values; expose only labels and opaque IDs to clients. */
export interface CandidateRpc {call<T=any>(method:string,request:unknown,timeout?:number):Promise<T>}
export interface NativeCandidate {
 kind:ContextItem['kind'];label:string;scope?:Record<string,any>;
 disabled?:boolean;
 promptArguments?:PromptArgument[];
 /** Category rows are navigation, not attachable context. Value is a query prefix. */
 category?:'rules:'|'conversation:';
}
export interface NativeCandidateContext {
 workspaceUris?:string[];cascadeConfig?:Record<string,unknown>;
 browserEnabled?:boolean;verifiedOperationsOnly?:boolean;
 verifiedOperations?:ReadonlySet<string>;
 customAgentSpec?:Record<string,unknown>;selectedAgentScript?:Record<string,unknown>;
 activeProfile?:string;enablePersonal?:boolean;
 /** Receives stable codes only, never a server error or prompt contents. */
 onSourceError?:(source:string,code:string)=>void;
}
const str=(x:unknown):x is string=>typeof x==='string';
const promptName=(x:unknown):x is string=>str(x)&&!!x.trim()&&x.length<=240;
const record=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
function list(response:unknown,key:string):any[]{
 if(!record(response))throw Error('invalid-candidates');
 if(response[key]===undefined)return [];
 if(!Array.isArray(response[key]))throw Error('invalid-candidates');
 return response[key];
}
function matches(query:string,...values:unknown[]){return !query||values.some(v=>str(v)&&v.toLocaleLowerCase().includes(query.toLocaleLowerCase()));}
// Some of these values are sent back to the native server, so never cut a surrogate pair in half.
const shorten=(value:string,length:number)=>Array.from(value).slice(0,length).join('');
function label(value:unknown,fallback:string){return shorten(str(value)&&value.trim()?value:fallback,240);}
function argumentsRequired(args:unknown){return Array.isArray(args)&&args.some(a=>record(a)&&a.required===true);}
function argsValid(args:unknown){return args===undefined||Array.isArray(args)&&args.every(a=>record(a)&&str(a.name));}
function promptArguments(args:unknown):PromptArgument[]|undefined{
 if(args===undefined)return [];
 if(!Array.isArray(args)||args.length>16)return;
 const names=new Set<string>(),result:PromptArgument[]=[];
 for(const arg of args){
  if(!record(arg)||!str(arg.name)||!arg.name.trim()||arg.name.length>128||
   ['__proto__','constructor','prototype'].includes(arg.name)||names.has(arg.name))return;
  if(arg.required!==undefined&&typeof arg.required!=='boolean')return;
  names.add(arg.name);
  result.push({name:arg.name,required:arg.required===true,...(str(arg.description)?{description:shorten(arg.description,500)}:{})});
 }
 return result;
}
export function mcpPromptCapability(serverName:string,name:string,args:PromptArgument[]){
 return 'context.operation.mcp.'+JSON.stringify([serverName,name,args.map(arg=>[arg.name,arg.required===true])]);
}
export function isMcpPromptCapability(value:string):boolean{
 const prefix='context.operation.mcp.';
 if(!value.startsWith(prefix)||value.length>13000)return false;
 try{
  const tuple=JSON.parse(value.slice(prefix.length));
  if(!Array.isArray(tuple)||tuple.length!==3)return false;
  const [server,name,fields]=tuple;
  if(!promptName(server)||!promptName(name)||!Array.isArray(fields)||fields.length>16||
    fields.some(field=>!Array.isArray(field)||field.length!==2||typeof field[1]!=='boolean'))return false;
  const args=promptArguments(fields.map(([name,required])=>({name,required})));
  return !!args&&mcpPromptCapability(server,name,args)===value;
 }catch{return false;}
}
export function promptValues(args:PromptArgument[],values:unknown):Record<string,string>{
 if(!record(values))throw Error('invalid-prompt-arguments');
 const pairs=Object.entries(values);
 if(pairs.some(([name,value])=>!args.some(arg=>arg.name===name)||!str(value)||value.length>4096))
  throw Error('invalid-prompt-arguments');
 if(args.some(arg=>arg.required&&(!Object.hasOwn(values,arg.name)||!values[arg.name].trim())))
  throw Error('prompt-arguments-required');
 return Object.fromEntries(pairs.filter(([,value])=>value!==''));
}
export function isSkill(type:unknown){return type===2||type==='SLASH_COMMAND_TYPE_SKILL';}
export function isSystemSlash(type:unknown){return type===1||type==='SLASH_COMMAND_TYPE_SYSTEM';}
const systemCommandsWithDesktopHandling=new Set(['browser','browser-vision','btw']);
export function systemSlashProof(name:unknown){
 if(typeof name==='string'&&!systemCommandsWithDesktopHandling.has(name)&&/^[a-z][a-z0-9_-]{0,63}$/.test(name))
  return 'context.operation.system.'+name;
}
export function systemSlashInfo(definition:unknown){
 const info=zeroArgumentSystemInfo(definition);
 return info&&systemSlashProof(info.name)?info:undefined;
}
function zeroArgumentSystemInfo(definition:unknown){
 if(!record(definition)||!record(definition.info)||!isSystemSlash(definition.info.type)||
    !str(definition.info.name))return;
 if(definition.arguments!==undefined&&(!Array.isArray(definition.arguments)||definition.arguments.length))return;
 const native=definition.info;
 // The release proof identifies built-ins by name. Plugin commands need a separate identity.
 if(native.plugin!==undefined)return;
 const info:Record<string,string|number>={name:native.name,type:native.type};
 for(const field of ['modelFacingText','icon','definitionPath','displayName','logo']){
  const value=native[field];
  if(value===undefined)continue;
  if(!str(value))return;
  info[field]=value;
 }
 return info;
}
export function browserSlashInfo(commands:unknown[]){
 const matches=commands.filter((row:any)=>row?.info?.name==='browser'&&isSystemSlash(row.info.type));
 return matches.length===1?zeroArgumentSystemInfo(matches[0]):undefined;
}
function workspaceBody(ctx:NativeCandidateContext){return {
 workspaceUris:(ctx.workspaceUris??[]).filter(str),
 ...(str(ctx.activeProfile)?{activeProfile:ctx.activeProfile}:{}),
 ...(typeof ctx.enablePersonal==='boolean'?{enablePersonal:ctx.enablePersonal}:{})
};}
async function source(rpc:CandidateRpc,method:string,body:unknown,key:string,ctx:NativeCandidateContext):Promise<any[]>{
 try{return list(await rpc.call(method,body),key);}catch{ctx.onSourceError?.(method,'candidate-source-unavailable');return [];}
}

export type SlashRoute=Pick<CandidateQuery,'cid'|'projectId'>;
export function lookupSlashCommands(rpc:CandidateRpc,q:SlashRoute,ctx:NativeCandidateContext):Promise<any[]>{
 if(!ctx.cascadeConfig){
  ctx.onSourceError?.('GetSlashCommands','candidate-config-required');
  return Promise.resolve([]);
 }
 return source(rpc,'GetSlashCommands',{
  ...workspaceBody(ctx),cascadeConfig:ctx.cascadeConfig,
  ...(q.cid?{cascadeId:q.cid}:{}),
  ...(ctx.customAgentSpec?{customAgentSpec:ctx.customAgentSpec}:{}),
  ...(!q.cid&&ctx.selectedAgentScript?{selectedAgentScript:ctx.selectedAgentScript}:{}),
  ...(!q.cid&&q.projectId?{projectId:q.projectId}:{})
 },'commands',ctx);
}

/** Bare @ exposes category navigation. Unprefixed text returns matching native
 * categories only; callers may merge separately validated SearchFiles results. */
export async function nativeCandidates(rpc:CandidateRpc,q:CandidateQuery,ctx:NativeCandidateContext={}):Promise<NativeCandidate[]>{
 const query=q.query.replace(/^[@/]/,'');
 if(q.kind==='mention'){
  const lower=query.toLocaleLowerCase();
  if(lower.startsWith('rules:')){
   const search=query.slice(6).trim();
   const rows=await source(rpc,'GetAllRules',workspaceBody(ctx),'memories',ctx);
   return rows.flatMap((m):NativeCandidate[]=>{
    if(!record(m))return [];
    const project=record(m.scope)&&record(m.scope.projectScope)?m.scope.projectScope:undefined;
    const rulePath=project?.absoluteFilePath??m.memoryId,ruleName=project?.filePath??m.memoryId;
    if(!str(rulePath)||!str(ruleName)||!matches(search,ruleName,m.title))return [];
    const description=record(m.textMemory)&&str(m.textMemory.content)?m.textMemory.content:'';
    return [{kind:'mention',label:label(ruleName,m.memoryId),scope:{rule:{rulePath,ruleName,description}}}];
   }).slice(0,50);
  }
  if(lower.startsWith('conversation:')){
   const rows=await source(rpc,'SearchConversations',{query:query.slice(13).trim(),limit:30},'results',ctx);
   return rows.flatMap((m):NativeCandidate[]=>{
    if(!record(m)||!str(m.cascadeId)||!UUID.test(m.cascadeId))return [];
    const title=label(m.title,m.cascadeId.slice(0,8));
    return [{kind:'mention',label:title,scope:{conversation:{id:m.cascadeId,title,
     ...(record(m.lastModifiedTime)?{lastModifiedTime:m.lastModifiedTime}:{})}}}];
   }).slice(0,30);
  }
  const categories:NativeCandidate[]=[];
  if(matches(query,'rules','規則','规则'))categories.push({kind:'mention',label:'Rules',category:'rules:'});
  if(matches(query,'conversation','對話','对话'))categories.push({kind:'mention',label:'Conversation',category:'conversation:'});
  return categories;
 }
 if(q.kind!=='operation'&&q.kind!=='browser')return [];

 const commands=lookupSlashCommands(rpc,q,ctx);
 const workflowRows=q.kind==='browser'?Promise.resolve([]):source(rpc,'GetAllWorkflows',workspaceBody(ctx),'workflows',ctx);
 const promptRows=q.kind==='browser'?Promise.resolve([]):source(rpc,'ListMcpPrompts',{},'prompts',ctx);
 const [slash,workflows,prompts]=await Promise.all([commands,workflowRows,promptRows]);
 const browserInfo=ctx.browserEnabled?browserSlashInfo(slash):undefined;
 const result:NativeCandidate[]=[];
 const skillNames=new Set<string>();
 const systemCounts=new Map<string,number>();
 for(const row of slash){
  const info=row?.info;
  if(str(info?.name)&&isSystemSlash(info.type))systemCounts.set(info.name,(systemCounts.get(info.name)??0)+1);
 }
 for(const d of slash){
  if(!record(d)||!record(d.info)||!str(d.info.name))continue;
  const skill=isSkill(d.info.type);
  if(skill)skillNames.add(d.info.name.toLocaleLowerCase());
  const namedBrowser=d.info.name==='browser';
  const browser=namedBrowser&&isSystemSlash(d.info.type);
  if(q.kind==='browser'&&!browser||namedBrowser&&!browser&&!skill||!matches(query,d.info.name,d.title,d.info.displayName))continue;
  const systemInfo=systemCounts.get(d.info.name)===1?systemSlashInfo(d):undefined;
  const proof=systemInfo?systemSlashProof(d.info.name):undefined;
  const available=browser?!!browserInfo:skill||!!proof&&(!ctx.verifiedOperationsOnly||ctx.verifiedOperations?.has(proof));
  const disabled=!available||!argsValid(d.arguments)||argumentsRequired(d.arguments);
  result.push({kind:q.kind,label:label(d.title,label(d.info.displayName,d.info.name)),
   ...(disabled?{disabled:true}:{scope:{slashCommand:{info:browser?browserInfo:systemInfo??d.info,argumentValues:{}}}})});
 }
 // The desktop can synthesize Browser after its feature and policy checks.
 // Command discovery alone cannot establish those checks.
 for(const w of workflows){
  if(!record(w)||!str(w.name)||!str(w.path)||skillNames.has(w.name.toLocaleLowerCase())||!matches(query,w.name,w.displayName,w.description))continue;
  const disabled=w.disableSlashCommand===true||w.disableModelInvocation===true||!str(w.content);
  let uri:string|undefined;
  if(path.isAbsolute(w.path))uri=pathToFileURL(w.path).href;
  else if(/^[a-z][a-z0-9+.-]*:/i.test(w.path))uri=w.path;
  result.push({kind:'operation',label:label(w.displayName,w.name),...(disabled?{disabled:true}:{scope:{recipe:{recipeId:w.path,title:w.name,description:str(w.description)?w.description:'',systemPrompt:w.content,...(uri?{uri}:{})}}})});
 }
 for(const p of prompts){
  if(!record(p)||!promptName(p.serverName)||!promptName(p.name)||!matches(query,p.name,p.title,p.description,p.serverName))continue;
  const args=promptArguments(p.arguments);
  const verified=args&&ctx.verifiedOperations?.has(mcpPromptCapability(p.serverName,p.name,args));
  const disabled=!args||ctx.verifiedOperationsOnly&&!verified;
  result.push({kind:'operation',label:label(`${p.serverName} · ${label(p.title,p.name)}`,p.name),...(disabled?{disabled:true}:{
   ...(args?.length?{promptArguments:args}:{}),
   scope:{mcpPrompt:{serverName:p.serverName,name:p.name,description:str(p.description)?p.description:'',arguments:args,argumentValues:{},messages:[]}}
  })});
 }
 return result.slice(0,100);
}

/** Confirm selected prompts against one current catalog before resolving any of them. */
export async function verifyMcpPrompts(rpc:CandidateRpc,scopes:Record<string,any>[]):Promise<void>{
 const selected=scopes.flatMap(scope=>record(scope.mcpPrompt)?[scope.mcpPrompt]:[]);
 if(!selected.length)return;
 let catalog;
 try{catalog=list(await rpc.call('ListMcpPrompts',{},3000),'prompts');}
 catch{throw Error('mcp-prompt-unavailable');}
 for(const {serverName,name,arguments:expected} of selected){
  const entries=catalog.filter(prompt=>record(prompt)&&prompt.serverName===serverName&&prompt.name===name);
  const current=entries.length===1?promptArguments(entries[0].arguments):undefined;
  if(!current||mcpPromptCapability(serverName,name,current)!==mcpPromptCapability(serverName,name,expected))
   throw Error('mcp-prompt-changed');
 }
}

/** Invoke only on explicit send. The native result already uses ProtoJSON oneof
 * fields. Keep the resolved messages on the Bridge side. */
export async function prepareNativeScope(rpc:CandidateRpc,scope:Record<string,any>):Promise<Record<string,any>>{
 if(!record(scope.mcpPrompt))return scope;
 const p=scope.mcpPrompt;
 const args=promptArguments(p.arguments);
 if(!promptName(p.serverName)||!promptName(p.name)||!args)throw Error('invalid-prompt-arguments');
 const values=promptValues(args,p.argumentValues??{});
 let response;
 try{response=await rpc.call('GetMcpPrompt',{serverName:p.serverName,name:p.name,arguments:values});}
 catch{throw Error('mcp-prompt-unavailable');}
 if(!record(response)||!Array.isArray(response.messages)||!response.messages.length)throw Error('invalid-prompt-result');
 const messages=response.messages.map(message=>{
  if(!record(message)||message.role!=='user'&&message.role!=='assistant')throw Error('invalid-prompt-result');
  const fields=['text','media','resource'].filter(field=>Object.hasOwn(message,field));
  const [field]=fields;
  if(fields.length!==1||!(field==='text'?str(message[field]):record(message[field])))throw Error('invalid-prompt-result');
  return {role:message.role,[field]:message[field]};
 });
 return {mcpPrompt:{...p,argumentValues:values,messages,...(str(response.description)?{description:response.description}:{})}};
}

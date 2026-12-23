import {browserSlashInfo,isSkill,isSystemSlash,lookupSlashCommands,mcpPromptCapability,nativeCandidates,prepareNativeScope,promptValues,SlashRoute,systemSlashInfo,systemSlashProof,verifyMcpPrompts} from './native-candidates';
import {BROWSER_PROOF,requireBrowserPolicy,requireChromeReady} from './browser';
import {ATTACHMENT_TYPES,IMAGE_ATTACHMENT_TYPES,NEW_ATTACHMENT_FORMATS,VIDEO_ATTACHMENT_TYPES,MIB,TOTAL_MEDIA_LIMIT,PDF_MIME,artifactDisplayName,fileLimit,stagesAsArtifact} from './media';
import {cascadeConfig} from './settings';
import {conversationRoute,localProject,localWorkspaceUris,OUTSIDE_PROJECT} from './projects';
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';import {createHash,randomUUID} from 'node:crypto';import {ContextItem,CandidateQuery,UUID,NativeActivitySnapshot} from './protocol';
import type {PendingQuestion} from './questions';
import type {PendingPermission} from './permissions';
export interface RpcClient {configured:boolean;activitySnapshot?(cids:string[],includeTitles?:boolean,includeQuestions?:boolean,includePermissions?:boolean):Promise<Array<NativeActivitySnapshot & {pendingQuestion?:PendingQuestion;pendingPermission?:PendingPermission}>>;questionSnapshot?(cid:string):Promise<PendingQuestion|undefined>;permissionSnapshot?(cid:string):Promise<PendingPermission|undefined>;summaryPresent?(cid:string):Promise<boolean>;conversationCloud?(cid:string):Promise<boolean|undefined>;selectedPreferences?():Promise<{model?:unknown;policy?:unknown;review?:unknown;useAiCredits?:boolean}>;call<T=any>(method:string,request:unknown,timeout?:number):Promise<T>;}
export interface ImageBytes {inlineData:string;thumbnail:string;}
export interface VideoBytes extends ImageBytes {mimeType:string;durationSeconds:number;}
interface Attachment {mimeType:string;inlineData:string;displayName:string;mediaId:string;description?:string;thumbnail?:string;durationSeconds?:number;}
interface Stored {owner:string;at:number;item:ContextItem;scope?:Record<string,any>;media?:Attachment;candidateKey?:string;browserCid?:string;query?:CandidateQuery;extension?:string;transfer?:'drop'|'paste';}
interface CandidateOptions {browserEnabled?:boolean;verifiedOperationsOnly?:boolean;verifiedOperations?:ReadonlySet<string>;desktop230?:boolean;desktop231?:boolean;signal?:AbortSignal;}
type CurrentSlashRoute=SlashRoute&{workspaceUris:string[];cascadeConfig:Record<string,unknown>};
function desktop230Scope(scope:Record<string,any>){
 if(scope.rule)return 'context.mention';
 if(scope.conversation)return 'context.mention.conversation';
 if(scope.file)return 'context.mention.file';
 if(scope.directory)return 'context.mention.folder';
 if(scope.recipe)return 'context.operation';
 if(isSkill(scope.slashCommand?.info?.type))return 'context.operation.skill';
}
function desktop231Scope(scope:Record<string,any>){
 if(scope.rule)return 'context.mention.rule';
 if(scope.recipe)return 'context.operation.workflow';
 if(scope.mcpPrompt){
  const {serverName,name,arguments:args}=scope.mcpPrompt;
  return mcpPromptCapability(serverName,name,args);
 }
 if(isSystemSlash(scope.slashCommand?.info?.type)){
  const name=scope.slashCommand.info.name;
  return name==='browser'?BROWSER_PROOF:systemSlashProof(name);
 }
 return desktop230Scope(scope);
}
function scopeIdentity(scope:Record<string,any>){
 if(scope.rule)return [scope.rule.rulePath,scope.rule.ruleName,scope.rule.description];
 if(scope.conversation)return [scope.conversation.id];
 if(scope.recipe)return [scope.recipe.recipeId,scope.recipe.title,scope.recipe.systemPrompt];
 if(isSkill(scope.slashCommand?.info?.type))return [scope.slashCommand.info];
}
function requireOpen(signal?:AbortSignal){if(signal?.aborted)throw Error('connection-closed');}
function workspaceContains(uri:unknown,workspaces:string[]){
 const normalized=(value:string)=>{
  const decoded=decodeURIComponent(new URL(value).pathname);
  if(decoded.includes('\\')||decoded.includes('\0'))throw Error('invalid-workspace-uri');
  const pathname=path.posix.normalize(decoded);
  return process.platform==='win32'?pathname.toLowerCase():pathname;
 };
 try{
  const [local]=localWorkspaceUris([uri]);
  return !!local&&workspaces.some(root=>normalized(local).startsWith(normalized(root).replace(/\/$/,'')+'/'));
 }catch{return false;}
}
function requirePromptProof(scope:Record<string,any>,verified?:ReadonlySet<string>){
 const p=scope.mcpPrompt;
 if(p&&verified&&!verified.has(mcpPromptCapability(p.serverName,p.name,p.arguments)))
  throw Error('mcp-prompt-unverified');
}
function readAttachment(file:string,limit:number):Buffer{
 const fd=fs.openSync(file,'r');
 try{
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.size>limit)throw Error('file-too-large');
  // Bound the read even if another program appends after fstat.
  const buffer=Buffer.alloc(Math.min(stat.size,limit)+1);
  let length=0;
  while(length<buffer.length){
   const count=fs.readSync(fd,buffer,length,buffer.length-length,null);
   if(count===0)break;
   length+=count;
  }
  if(length!==stat.size)throw Error(length>limit?'file-too-large':'attachment-changed');
  return buffer.subarray(0,length);
 }finally{fs.closeSync(fd);}
}
const sizeOf=(media:Attachment)=>Buffer.byteLength(media.inlineData,'base64');
/** Only server-produced native scope/media values are retained. Renderers get
 * opaque references, never a raw-RPC or arbitrary protobuf escape hatch. */
export class ContextStore {
 private entries=new Map<string,Stored>();
 constructor(private rpc:RpcClient,private prepareImage?:(file:string,extension:string)=>Promise<ImageBytes>,
  private prepareVideo?:(bytes:Buffer,extension:string)=>Promise<VideoBytes>){}
 private add(owner:string,kind:ContextItem['kind'],label:string,payload:{scope?:Stored['scope'];media?:Attachment;disabled?:boolean;category?:ContextItem['category'];promptArguments?:ContextItem['promptArguments'];browserCid?:string;query?:CandidateQuery;extension?:string;transfer?:'drop'|'paste'},candidate:Set<string>|false=false,signal?:AbortSignal):ContextItem{
  requireOpen(signal);
  const {scope,media,disabled,category,promptArguments,browserCid,query,extension,transfer}=payload;
  const item={id:randomUUID(),kind,label:label.slice(0,240),...(disabled?{disabled:true}:{}),...(category?{category}:{}),...(promptArguments?{promptArguments}:{})};
  if(payload.disabled||payload.category)return item;
  const now=Date.now();
  // A search row can carry query-dependent fields; its file is the identity.
  const target=scope?.file??scope?.directory;
  const candidateKey=candidate?createHash('sha256').update(JSON.stringify([kind,item.label,target?[scope?.file?'file':'directory',target.absoluteUri]:scope,browserCid,query?.cid,query?.projectId])).digest('hex'):undefined;
  let bufferedBytes=0;
  this.prune(now);
  for(const entry of this.entries.values()){
   if(candidate&&entry.owner===owner&&entry.candidateKey===candidateKey){
    // Rechecks repeat the search that last found the item.
    entry.at=now;entry.query=query;if(target)entry.scope=scope;
    candidate.add(entry.item.id);return entry.item;
   }
   if(media&&entry.media)bufferedBytes+=sizeOf(entry.media);
  }
  if(media&&bufferedBytes+sizeOf(media)>64*MIB)throw Error('media-buffer-limit');
  if(this.entries.size>=1000)this.evictCandidate(owner,candidate||undefined);
  this.entries.set(item.id,{owner,at:now,item,scope,media,candidateKey,browserCid,query,extension,transfer});
  if(candidate)candidate.add(item.id);
  return item;
 }
 /** Search results are replaceable, except those the current lookup returns; media, folders and configured prompts are not. */
 private evictCandidate(owner:string,offered?:ReadonlySet<string>){
  let victim:[string,Stored]|undefined;
  for(const row of this.entries){
   if(!row[1].candidateKey||offered?.has(row[0]))continue;
   const own=row[1].owner===owner,victimOwn=victim?.[1].owner===owner;
   // Reused candidates refresh their time in place, so Map order is not age.
   if(!victim||own&&!victimOwn||own===victimOwn&&row[1].at<victim[1].at)victim=row;
  }
  if(!victim)throw Error('context-limit');
  this.entries.delete(victim[0]);
 }
 prune(now=Date.now()){for(const [id,entry] of this.entries)if(now-entry.at>3600000)this.entries.delete(id);}
 private entry(owner:string,id:string){
  const e=this.entries.get(id);
  if(!e||e.owner!==owner)throw Error('context-expired');
  if(Date.now()-e.at>3600000){this.entries.delete(id);throw Error('context-expired');}
  return e;
 }
 resolve(owner:string,ids:string[]=[]){
  if(ids.length>32)throw Error('context-limit');
  const items:{item:Record<string,any>}[]=[],media:Attachment[]=[];
  for(const id of ids){
   const e=this.entry(owner,id);
   if(e.item.promptArguments)throw Error('prompt-arguments-required');
   if(e.scope)items.push({item:e.scope});
   if(e.media)media.push(e.media);
  }
  return {items,media};
 }
 configurePrompt(owner:string,id:string,values:unknown,verified?:ReadonlySet<string>){
  const {scope,item,query}=this.entry(owner,id);
  if(!scope?.mcpPrompt||!item.promptArguments)throw Error('invalid-prompt');
  requirePromptProof(scope,verified);
  const argumentValues=promptValues(item.promptArguments,values);
  return this.add(owner,item.kind,item.label,{scope:{mcpPrompt:{...scope.mcpPrompt,argumentValues}},query});
 }
 async candidates(owner:string,q:CandidateQuery,options:CandidateOptions={}):Promise<ContextItem[]>{
  requireOpen(options.signal);
  if(!q||!['file','folder','mention','operation','browser'].includes(q.kind)||typeof q.query!=='string'||q.query.length>500||q.cid&&!UUID.test(q.cid)||q.projectId&&!UUID.test(q.projectId))throw Error('invalid-query');
  const mentionQuery=q.query.replace(/^@/,'');
  const route=q.cid?await conversationRoute(this.rpc,q.cid):undefined;
  if(route&&q.projectId&&q.projectId!==route.projectId)throw Error('project-move-unverified');
  const projectId=route?route.projectId:q.projectId;
  const workspaceUris=route?.workspaceUris??(projectId?(await localProject(this.rpc,projectId)).workspaceUris:[]);
  const verified=(proof:string|undefined)=>proof!==undefined&&options.verifiedOperations?.has(proof)===true;
  let extra:ContextItem[]=[];
  const offered=new Set<string>();
  if(['operation','browser','mention'].includes(q.kind)){
   const config=q.kind==='mention'?undefined:await cascadeConfig(this.rpc,projectId);
   const browserEnabled=q.kind!=='mention'&&options.browserEnabled===true&&options.verifiedOperations?.has(BROWSER_PROOF)===true
    &&await requireBrowserPolicy(this.rpc,{cid:q.cid,projectId}).then(()=>true,()=>false);
   const rows=await nativeCandidates(this.rpc,{...q,projectId:projectId??OUTSIDE_PROJECT},{workspaceUris,cascadeConfig:config,...options,browserEnabled});
   const allowed=options.desktop231?rows.filter(row=>row.category==='rules:'?verified('context.mention.rule'):
    row.category==='conversation:'?verified('context.mention.conversation'):row.scope&&verified(desktop231Scope(row.scope))):
    options.desktop230?rows.filter(row=>row.category==='rules:'||
    row.category==='conversation:'&&verified('context.mention.conversation')||row.scope&&verified(desktop230Scope(row.scope))):rows;
   const items=allowed.map(({kind,label,...payload})=>this.add(owner,kind,label,{...payload,
    ...(options.desktop231?{query:{...q,projectId}}:{}),
    ...(browserEnabled&&isSystemSlash(payload.scope?.slashCommand?.info?.type)&&payload.scope?.slashCommand.info.name==='browser'?{browserCid:q.cid}:{}),
   },offered,options.signal));
   extra=[...new Map(items.map(item=>[item.id,item])).values()];
   if(q.kind!=='mention'||!mentionQuery.trim()||/^(rules|conversation):/i.test(mentionQuery)||
      (options.desktop230||options.desktop231)&&!verified('context.mention.file')&&!verified('context.mention.folder'))return extra;
  }
  // SearchFiles returns the exact native PathScopeItem, including directory
  // identity. A file reference never modifies selected project membership.
  const searches=await Promise.allSettled(workspaceUris.map(workspaceUri=>this.rpc.call('SearchFiles',{query:mentionQuery,workspaceUri,includeDirectories:true,maxResults:30,...(q.cid?{conversationId:q.cid}:{})})));
  const folders=searches.map(response=>response.status==='fulfilled'&&Array.isArray(response.value?.results)?response.value.results as any[]:[]);
  const seen=new Set<string>();
  let remaining=30;
  // Every folder may fill the list on its own, so take their rows in turn.
  for(let index=0;remaining&&folders.some(rows=>index<rows.length);index++)for(const rows of folders){
   const row=rows[index];
   const [uri]=localWorkspaceUris([row?.absoluteUri]);
   if(!remaining||!uri||seen.has(uri)||(options.desktop230||options.desktop231)&&!workspaceContains(uri,workspaceUris))continue;
   seen.add(uri);
   const directory=Number(row.numFiles)>1||uri.endsWith('/');
   if((options.desktop230||options.desktop231)&&!verified(directory?'context.mention.folder':'context.mention.file'))continue;
   if(q.kind==='folder'&&!directory||q.kind==='file'&&directory)continue;
   let name:string;
   try{name=path.basename(decodeURIComponent(new URL(uri).pathname));}catch{continue;}
   extra.push(this.add(owner,q.kind,name||uri,{scope:{[directory?'directory':'file']:row},
    ...(options.desktop231?{query:{...q,projectId}}:{})},offered,options.signal));
   remaining--;
  }
  return extra;
 }
 async prepare(owner:string,ids:string[]=[],fileExtensions:readonly string[]=['txt'],verifiedOperations?:ReadonlySet<string>,route?:CurrentSlashRoute,desktop230=false,desktop231=false){
  const payload=this.resolve(owner,ids);
  const entries=ids.map(id=>this.entry(owner,id));
  if((desktop230||desktop231)&&entries.some(({item,scope,media,extension,transfer})=>{
   if(media)return !verifiedOperations?.has('context.file')||desktop231&&(!extension||!fileExtensions.includes(extension)||
    !!transfer&&!verifiedOperations.has('context.file.'+transfer));
   if(!scope)return true;
   // The local Folder picker uses a file scope. Search results use a
   // directory scope and remain subject to the destination workspace.
   if(item.kind==='folder'&&scope.file)return !verifiedOperations?.has('context.folder');
   const proof=(desktop231?desktop231Scope:desktop230Scope)(scope),target=scope.file??scope.directory;
   return !proof||!verifiedOperations?.has(proof)||target&&!workspaceContains(target.absoluteUri,route?.workspaceUris??[]);
  }))
   throw Error('context-unverified');
  const allowedMimes=new Set(fileExtensions.map(extension=>ATTACHMENT_TYPES.get(extension)));
  if(payload.media.some(media=>!allowedMimes.has(media.mimeType)))throw Error('media-type-unverified');
  if(payload.media.length>5||payload.media.reduce((total,media)=>total+sizeOf(media),0)>TOTAL_MEDIA_LIMIT)throw Error('media-limit');
  if(desktop231){
   const catalogs=new Map<string,ReturnType<typeof nativeCandidates>>();
   for(const {scope,query} of entries){
    if(!scope||!query)continue;
    if(!route||query.cid!==route.cid||(query.projectId??OUTSIDE_PROJECT)!==route.projectId)throw Error('native-context-changed');
    const identity=scopeIdentity(scope);
    if(!identity)continue;
    const catalog=JSON.stringify(query);
    let lookup=catalogs.get(catalog);
    if(!lookup){lookup=nativeCandidates(this.rpc,{...query,projectId:route.projectId},route);catalogs.set(catalog,lookup);}
    const rows=await lookup;
    if(!rows.some(row=>row.scope&&desktop231Scope(row.scope)===desktop231Scope(scope)&&
      JSON.stringify(scopeIdentity(row.scope))===JSON.stringify(identity)))throw Error('native-context-changed');
   }
  }
  for(const {item} of payload.items)requirePromptProof(item,verifiedOperations);
  const browser=payload.items.filter(({item})=>isSystemSlash(item.slashCommand?.info?.type)&&item.slashCommand.info.name==='browser');
  if(browser.length){
   if(!verifiedOperations?.has(BROWSER_PROOF))throw Error('browser-policy-unverified');
   if(browser.length!==1||!route?.cid||!ids.some(id=>{
    const stored=this.entry(owner,id);
    return stored.scope===browser[0].item&&stored.browserCid===route.cid;
   }))throw Error('browser-route-unverified');
   await requireBrowserPolicy(this.rpc,route);
   const info=browserSlashInfo(await lookupSlashCommands(this.rpc,route,route));
   if(!info||(info.definitionPath??'')!==(browser[0].item.slashCommand.info.definitionPath??''))
    throw Error('browser-command-unavailable');
   browser[0].item={slashCommand:{info,argumentValues:{}}};
  }
  const systemCommands=payload.items.filter(({item})=>isSystemSlash(item.slashCommand?.info?.type)&&item.slashCommand.info.name!=='browser');
  if(systemCommands.length){
   if(!route)throw Error('system-command-unavailable');
   const names=systemCommands.map(({item})=>item.slashCommand.info.name);
   for(const name of names){
    const proof=systemSlashProof(name);
    if(!proof||verifiedOperations&&!verifiedOperations.has(proof))throw Error('system-command-unverified');
   }
   const fresh=await lookupSlashCommands(this.rpc,route,route);
   for(const [index,name] of names.entries()){
    const matches=fresh.filter(definition=>definition?.info?.name===name&&isSystemSlash(definition.info.type));
    const info=matches.length===1?systemSlashInfo(matches[0]):undefined;
    const selected=systemCommands[index].item.slashCommand.info;
    if(!info||(info.definitionPath??'')!==(selected.definitionPath??''))throw Error('system-command-unavailable');
    systemCommands[index].item={slashCommand:{info,argumentValues:{}}};
   }
  }
  await verifyMcpPrompts(this.rpc,payload.items.map(({item})=>item));
  payload.items=await Promise.all(payload.items.map(async({item})=>({item:await prepareNativeScope(this.rpc,item)})));
  if(browser.length)await requireChromeReady(this.rpc);
  return payload;
 }
 async attach(owner:string,kind:'file'|'folder',file:string,fileExtensions:readonly string[]=['txt'],signal?:AbortSignal,transfer?:'drop'|'paste'):Promise<ContextItem>{
  requireOpen(signal);
  if(!['file','folder'].includes(kind)||typeof file!=='string'||file.length>32768||!path.isAbsolute(file))throw Error('invalid-path');const real=fs.realpathSync(file),stat=fs.statSync(real);
  if(kind==='folder'){if(!stat.isDirectory())throw Error('not-directory');return this.add(owner,'folder',path.basename(real),{scope:{file:{absoluteUri:pathToFileURL(real).href}}});}
  if(!stat.isFile())throw Error('invalid-file');
  const extension=path.extname(real).slice(1).toLowerCase(),mimeType=ATTACHMENT_TYPES.get(extension);
  if(!mimeType||!fileExtensions.includes(extension))throw Error('media-type-unverified');
  const name=path.basename(real),mediaId=randomUUID();
  if(IMAGE_ATTACHMENT_TYPES.has(extension)){
   if(!this.prepareImage)throw Error('image-attachment-unavailable');
   const image=await this.prepareImage(real,extension);
   return this.add(owner,'file',name,{media:{mimeType,...image,displayName:name,mediaId},extension,transfer},false,signal);
  }
  const bytes=readAttachment(real,fileLimit(extension));
  if(mimeType===PDF_MIME&&!bytes.subarray(0,1024).includes('%PDF-'))throw Error('invalid-pdf-attachment');
  const displayName=stagesAsArtifact(mimeType)?artifactDisplayName(name):name;
  if(VIDEO_ATTACHMENT_TYPES.has(extension)){
   if(!this.prepareVideo)throw Error('video-attachment-unavailable');
   const video=await this.prepareVideo(bytes,extension);
   // A sub-second clip comes back padded as WebM. Gate and name the entry by what will be sent.
   const [sent]=[...VIDEO_ATTACHMENT_TYPES].find(([,mime])=>mime===video.mimeType)??[];
   if(!sent||!fileExtensions.includes(sent))throw Error('media-type-unverified');
   const videoName=sent===extension?displayName:artifactDisplayName(path.parse(name).name+'.'+sent);
   return this.add(owner,'file',name,{media:{...video,displayName:videoName,description:name,mediaId},extension:sent,transfer},false,signal);
  }
  return this.add(owner,'file',name,{media:{mimeType,inlineData:bytes.toString('base64'),displayName,mediaId,
   ...(NEW_ATTACHMENT_FORMATS.has(extension)?{description:name}:{})},extension,transfer},false,signal);
 }
 releaseMedia(owner:string,ids:unknown){
  if(!Array.isArray(ids)||ids.length>32||ids.some(id=>typeof id!=='string'||!UUID.test(id)))throw Error('invalid-context-id');
  for(const id of ids){const entry=this.entries.get(id);if(entry?.owner===owner&&entry.media)this.entries.delete(id);}
 }
 dropOwner(owner:string){for(const [id,e] of this.entries)if(e.owner===owner)this.entries.delete(id);}
}

import {activityCids} from './activity';
import {BROWSER_PROOF} from './browser';
import {ATTACHMENT_TYPES,IMAGE_ATTACHMENT_TYPES,NEW_ATTACHMENT_FORMATS,PDF_MIME,VIDEO_ATTACHMENT_TYPES,stagesAsArtifact} from './media';
import {modelValues} from './model-values';
import {cascadeConfig,modelCatalog} from './settings';
import {readDesktopTypeface} from './typeface';
import {submitQuestion} from './questions';
import {COMMAND_PERMISSION_PROOF,PERSISTENT_COMMAND_PERMISSION_PROOF,permanentPermissionOption,submitPermission} from './permissions';
import {installedFingerprint,DESKTOP_229_HASH,DESKTOP_230_HASH,DESKTOP_230_PROOF,DESKTOP_230_CAPABILITIES,
 BRIDGE_VERSION,desktopScopedProfileForFingerprint,desktopVersionForFingerprint,desktop231VerifiedCapabilities,
 desktop231MentionAvailable,desktop231OperationAvailable,desktop231EvidenceChecks} from './version';
import {conversationRoute,listProjects,localProject,OUTSIDE_PROJECT} from './projects';
import {startConversation,verifyCreatedRoute,registerConversation} from './conversation-create';
import path from 'node:path';import {randomUUID} from 'node:crypto';import {LocalRpc} from './rpc';import {ContextStore,ImageBytes,RpcClient,VideoBytes} from './context';import {EventHub} from './events';import {read} from './storage';import {OperationJournal} from './journal';import {Capabilities,Capability,CapabilityName,BridgeRequest,BridgeResult,FileTransferSource,OperationPhase,SendInput,UUID,assertSend,result} from './protocol';
type Checkpoint=(phase:OperationPhase,cid?:string)=>void;
export interface Platform {
 open(cid?:string,readProject?:()=>Promise<string|undefined>,allowHistory?:boolean):Promise<{observedAt:number}>;
 foreground():Promise<void>;observe():Promise<any>;available():boolean;
 setDesktopFingerprint?(appHash:string|undefined):void;
 imagesAvailable?():boolean;prepareImage?(file:string,extension:string):Promise<ImageBytes>;
 videosAvailable?():boolean;prepareVideo?(bytes:Buffer,extension:string):Promise<VideoBytes>;
}
export class BridgeService {
 readonly events:EventHub;readonly contexts:ContextStore;private journal:OperationJournal;private nativeReady=false;private appHash:string|undefined;private verified=new Set<string>();private locks=new Set<string>();
 constructor(private data:string,private rpc:RpcClient=new LocalRpc(),private platform?:Platform,private validation=false,private fingerprint=installedFingerprint){this.events=new EventHub(data);this.contexts=new ContextStore(rpc,platform?.prepareImage?.bind(platform),platform?.prepareVideo?.bind(platform));this.journal=new OperationJournal(data);}
 private closed=false;private refreshing=false;private probeRetries=0;private probeTimer:NodeJS.Timeout|undefined;
 async initialize(){this.appHash=await this.fingerprint();if(this.closed)return;this.platform?.setDesktopFingerprint?.(this.appHash);this.events.start();await this.refreshNative();}
 async refreshNative(){
  this.contexts.prune();
  if(!this.rpc.configured||this.closed||this.refreshing)return;
  this.refreshing=true;clearTimeout(this.probeTimer);
  try{const projects=await this.rpc.call('ListProjects',{},5000);if(this.closed)return;this.nativeReady=Array.isArray(projects.projectIds);this.events.setHealth('native-rpc',this.nativeReady,this.nativeReady?'read-contract-confirmed':'invalid-project-response');}
  catch{if(!this.closed){this.nativeReady=false;this.events.setHealth('native-rpc',false,'unavailable');}}
  finally{this.refreshing=false;}
  if(this.closed)return;
  if(this.nativeReady)this.probeRetries=0;
  else if(this.probeRetries<3){this.probeTimer=setTimeout(()=>void this.refreshNative(),1000*2**this.probeRetries++);this.probeTimer.unref();}
 }
 private get desktopScopedProfile(){return desktopScopedProfileForFingerprint(this.appHash);}
 private get scopedDesktop(){return this.appHash===DESKTOP_230_HASH||!!this.desktopScopedProfile;}
 private get legacyValidation(){return this.validation&&this.appHash===DESKTOP_229_HASH;}

 capabilities():Capabilities{
  const profile=this.desktopScopedProfile,desktop230=this.appHash===DESKTOP_230_HASH,desktop229=this.appHash===DESKTOP_229_HASH;
  const appVersion=desktopVersionForFingerprint(this.appHash)??'unverified';
  const proofFile=profile?.proofFile??(desktop230?DESKTOP_230_PROOF:desktop229?'validated-capabilities.json':undefined);
  const proof=proofFile?read<any>(path.join(this.data,proofFile),{}):undefined;
  const matching=!!proof&&proof.appHash===this.appHash&&proof.appVersion===appVersion&&
   proof.bridgeVersion===(desktop229?'0.3.0':BRIDGE_VERSION)&&proof.apiVersion===1&&Array.isArray(proof.capabilities);
  this.verified=new Set(matching?(profile?desktop231VerifiedCapabilities(proof):
   desktop230?DESKTOP_230_CAPABILITIES.filter(name=>proof.capabilities.includes(name)):proof.capabilities):[]);
  const qaScope=process.env.AGY_BRIDGE_PIPE_SCOPE;
  if(matching&&profile&&this.validation&&qaScope&&profile.qaScope.test(qaScope)&&
    path.basename(this.data)==='bridge'&&path.basename(path.dirname(this.data))===qaScope&&Array.isArray(proof.qaCapabilities)){
   for(const key of proof.qaCapabilities)if(typeof key==='string'&&desktop231EvidenceChecks(key))this.verified.add(key);
  }
  const out={} as Record<CapabilityName,Capability>;for(const name of ['chat.send','chat.createOutside','context.file','context.folder','context.mention','context.operation','context.browser','projects.list','projects.apply','projects.move','navigation.open','navigation.foreground','events'] as CapabilityName[])out[name]={state:'unverified',transport:'none',code:'not-validated'};
  out['chat.send']={state:'unavailable',transport:'native-rpc',code:'native-chat-unavailable'};
  const projectScopedDesktop=appVersion==='2.34.0'||appVersion==='2.35.1';
  if((desktop229||this.scopedDesktop&&(!projectScopedDesktop||matching))&&this.nativeReady)out['chat.send']={state:this.verified.has('chat.send')?'available':'unverified',transport:'native-rpc',code:this.verified.has('chat.send')?'live-validated':'native-user-message-awaiting-validation'};
  if(this.nativeReady){
   out['projects.list']={state:'available',transport:'native-rpc',code:'read-contract-confirmed'};
   for(const name of ['chat.createOutside','context.file','context.folder','context.mention','context.operation','projects.apply'] as const){
    const verified=profile&&name==='context.mention'?desktop231MentionAvailable(this.verified):
     profile&&name==='context.operation'?desktop231OperationAvailable(this.verified):this.verified.has(name);
    out[name]={state:verified?'available':'unverified',transport:'native-rpc',code:verified?'live-validated':'native-contract-awaiting-validation'};
   }
  }
  if(out['context.file'].state==='available'){
   out['context.file'].fileExtensions=this.fileExtensions();
   out['context.file'].fileTransfers=this.fileTransfers();
  }
  // This only permits attempting the per-conversation policy check.
  const browserVerified=out['chat.send'].state==='available'&&this.verified.has(BROWSER_PROOF)&&!!this.rpc.conversationCloud;
  out[BROWSER_PROOF]={state:browserVerified?'available':'unverified',transport:'native-rpc',code:browserVerified?'conversation-policy-required':'browser-policy-unverified'};
  out['projects.move']={state:'unavailable',transport:'none',code:'move-contract-unverified'};
  const typefaceVerified=process.platform==='win32'&&this.verified.has('appearance.typeface');
  out['appearance.typeface']={state:typefaceVerified?'available':'unverified',transport:'config',code:typefaceVerified?'live-validated':'typeface-unverified'};
  for(const name of ['navigation.open','navigation.foreground'] as CapabilityName[])out[name]={state:this.platform?.available()?'available':'unavailable',transport:'visible-ui',code:this.platform?.available()?'adapter-installed':'adapter-unavailable'};
  out['activity.read']={state:(desktop229||this.scopedDesktop&&this.verified.has('activity.read'))&&this.nativeReady&&!!this.rpc.activitySnapshot?'available':'unavailable',transport:'native-rpc',code:'explicit-cid-summary-scalars-with-blocked'};
  const questions=out['activity.read'].state==='available'&&!!this.rpc.questionSnapshot;
  out['question.answer']={state:!questions?'unavailable':this.verified.has('question.answer')?'available':'unverified',transport:'native-rpc',code:questions&&this.verified.has('question.answer')?'live-validated':'question-unverified'};
  const permissions=out['activity.read'].state==='available'&&!!this.rpc.permissionSnapshot;
  const permissionVerified=permissions&&this.verified.has(COMMAND_PERMISSION_PROOF);
  out['permission.answer']={state:permissionVerified?'available':permissions?'unverified':'unavailable',transport:'native-rpc',code:permissionVerified?'live-validated':'permission-unverified'};
  out.events={state:'available',transport:'official-hook',code:'hooks-and-public-progress'};return {apiVersion:1,bridgeVersion:BRIDGE_VERSION,appVersion,connected:this.nativeReady,capabilities:out};
 }
 private fileExtensions(){
  const images=this.platform?.imagesAvailable?.()===true;
  return [...ATTACHMENT_TYPES.keys()].filter(extension=>{
   if(IMAGE_ATTACHMENT_TYPES.has(extension)&&!images)return false;
   if(VIDEO_ATTACHMENT_TYPES.has(extension)&&this.platform?.videosAvailable?.()!==true)return false;
   // Scoped proofs name the JPEG format "jpg"; a .jpeg file is the same format.
   if(this.desktopScopedProfile)return this.verified.has('context.file.'+(extension==='jpeg'?'jpg':extension));
   if(extension==='txt')return true;
   const format=extension==='jpg'?'jpeg':extension;
   return this.appHash===DESKTOP_229_HASH&&(this.verified.has('context.file.'+format)||this.validation&&!NEW_ATTACHMENT_FORMATS.has(format));
  });
 }
 private fileTransfers():FileTransferSource[]{
  const sources:FileTransferSource[]=['drop','paste'];
  return this.appHash===DESKTOP_229_HASH||this.desktopScopedProfile?sources.filter(source=>this.verified.has('context.file.'+source)):[];
 }
 private async requireModelMedia(model:number,mimes:ReadonlySet<string>){
  if(!mimes.size)return;
  const configs=await modelCatalog(this.rpc);
  const selected=configs?.filter(row=>{
   const value=row?.modelOrAlias?.model;
   return row?.disabled!==true&&(typeof value==='string'?modelValues[value]:value)===model;
  })??[];
  if(!selected.length||selected.some(row=>[...mimes].some(mime=>row.supportedMimeTypes?.[mime]!==true)))
   throw Error('model-media-unavailable');
 }
 private allow(name:CapabilityName){return this.capabilities().capabilities[name]?.state==='available'||this.legacyValidation&&name!==BROWSER_PROOF&&this.nativeReady;}
 async handle(request:BridgeRequest,owner:string,signal?:AbortSignal):Promise<BridgeResult>{
  const action=async(checkpoint?:Checkpoint)=>{try{return await this.execute(request,owner,signal,checkpoint);}catch(e){const code=(e as Error).message;return result(request.id,/timeout|result-unknown/.test(code)?'unknown':'failed',/^[a-z0-9-]{1,100}$/.test(code)?code:'operation-failed');}};
  return ['chat.create','chat.send'].includes(request.op)?this.journal.run(request,action):action();
 }
 private async execute(r:BridgeRequest,owner:string,signal?:AbortSignal,checkpoint?:Checkpoint):Promise<BridgeResult>{const p=r.params as any;
  if(r.op==='capabilities')return result(r.id,'confirmed','ok',this.capabilities());
  if(r.op==='health')return result(r.id,'confirmed','ok',this.events.health);
  if(r.op==='chat.receipt'){
   if(typeof p?.operationId!=='string'||!UUID.test(p.operationId))throw Error('invalid-operation-id');
   try{
    const receipt=this.journal.lookup(p.operationId);
    return receipt?result(r.id,'confirmed','operation-receipt',receipt):result(r.id,'failed','operation-not-found');
   }catch{return result(r.id,'unknown','journal-result-unknown');}
  }
  if(r.op==='appearance.typeface'){
   if(this.capabilities().capabilities['appearance.typeface'].state!=='available')throw Error('typeface-unverified');
   const typeface=await readDesktopTypeface().catch(()=>undefined);
   if(!typeface)throw Error('typeface-unavailable');
   return result(r.id,'confirmed','explicit-desktop-typeface',typeface);
  }
  // Read only structural metadata for an explicit CID. Never fetch trajectory
  // steps, private reasoning, prompts, title/summary text, or tool arguments.
  if(r.op==='chat.inspect'){
   if(!UUID.test(p?.cid??''))throw Error('invalid-conversation');
   if(!this.nativeReady)throw Error('native-unavailable');
   const response=await this.rpc.call('GetConversationMetadata',{conversationId:p.cid});
   const metadata=response.metadata;
   if(!metadata||typeof metadata!=='object')throw Error('conversation-not-found');
   const config=await cascadeConfig(this.rpc);let nativeSummaryPresent:boolean|undefined;try{nativeSummaryPresent=await this.rpc.summaryPresent?.(p.cid);}catch{}
   return result(r.id,'confirmed','metadata-only',{cid:p.cid,numSteps:Number.isInteger(response.numSteps)?response.numSteps:0,projectKind:!metadata.projectId||metadata.projectId==='outside-of-project'?'outside':'project',workspaceCount:Array.isArray(metadata.workspaceUris)?metadata.workspaceUris.length:0,nativeSummaryPresent,selectedModelConfigured:Number.isInteger(config.plannerConfig.planModel)});
  }

  if(r.op==='activity.inspect'){
   const cids=activityCids(p?.cids),capabilities=this.capabilities().capabilities;
   if(capabilities['activity.read'].state!=='available'||!this.rpc.activitySnapshot)throw Error('native-activity-unavailable');
   const includeQuestions=p?.includeQuestions===true&&capabilities['question.answer'].state==='available';
   const includePermissions=p?.includePermissions===true&&capabilities['permission.answer'].state==='available';
   try{
    const rows=await this.rpc.activitySnapshot(cids,p?.includeTitles===true,includeQuestions,includePermissions);
    const value=rows.map(({pendingQuestion,pendingPermission,...row})=>{
     const pending=includeQuestions&&pendingQuestion||includePermissions&&pendingPermission;
     if(!pending||this.journal.hasAttempt(pending.attempt))return row;
     const view=pending.view;
     const question=view.permissionRule&&!this.verified.has(PERSISTENT_COMMAND_PERMISSION_PROOF)
      ?{...view,permissionRule:undefined,options:view.options.filter(option=>option.id!==permanentPermissionOption)}:view;
     return {...row,question};
    });
    this.events.setHealth('native-activity',true,'summary-snapshot');
    return result(r.id,'confirmed','snapshot-only',value);
   }catch{this.events.setHealth('native-activity',false,'unavailable');throw Error('native-activity-unavailable');}
  }
  if(r.op==='permission.answer'){
   if(this.capabilities().capabilities['permission.answer'].state!=='available'||!this.rpc.permissionSnapshot)throw Error('permission-unverified');
   if(typeof p?.cid!=='string'||!UUID.test(p.cid)||typeof p.id!=='string'||!/^([a-f0-9]{64})$/.test(p.id)||typeof p.optionId!=='string')throw Error('invalid-permission');
   if(p.optionId===permanentPermissionOption&&!this.verified.has(PERSISTENT_COMMAND_PERMISSION_PROOF))throw Error('permission-unverified');
   const pending=await this.rpc.permissionSnapshot(p.cid);
   if(!pending||pending.view.id!==p.id||!pending.view.options.some(option=>option.id===p.optionId))throw Error('permission-changed');
   if(this.journal.hasAttempt(pending.attempt))return result(r.id,'unknown','permission-result-unknown');
   const receipt=await this.journal.run({apiVersion:1,id:pending.attempt,op:r.op},async()=>{
    const confirmed=await submitPermission(this.rpc,pending,p.optionId);
    return result(pending.attempt,confirmed?'confirmed':'unknown',confirmed?'same-step-confirmed':'permission-result-unknown');
   });
   return result(r.id,receipt.status,receipt.code);
  }
  if(r.op==='question.answer'){
   if(this.capabilities().capabilities['question.answer'].state!=='available'||!this.rpc.questionSnapshot)throw Error('question-unverified');
   if(typeof p?.cid!=='string'||!UUID.test(p.cid)||typeof p.id!=='string'||!/^([a-f0-9]{64})$/.test(p.id)||typeof p.optionId!=='string')throw Error('invalid-question');
   const pending=await this.rpc.questionSnapshot(p.cid);
   if(!pending||pending.view.id!==p.id||!pending.view.options.some(option=>option.id===p.optionId))throw Error('question-changed');
   if(this.journal.hasAttempt(pending.attempt))return result(r.id,'unknown','question-result-unknown');
   // Journal one native step, independent of the IPC request ID and choice.
   const receipt=await this.journal.run({apiVersion:1,id:pending.attempt,op:r.op},async()=>{
    const confirmed=await submitQuestion(this.rpc,pending,p.optionId);
    return result(pending.attempt,confirmed?'confirmed':'unknown',confirmed?'same-step-confirmed':'question-result-unknown');
   });
   return result(r.id,receipt.status,receipt.code);
  }
  if(r.op==='events.snapshot'||r.op==='events.subscribe')return result(r.id,'confirmed','ok',this.events.snapshot(Number(p?.after)||0,typeof p?.instanceId==='string'?p.instanceId:undefined));
  if(r.op==='projects.list'){if(!this.nativeReady)throw Error('projects-unavailable');return result(r.id,'confirmed','ok',await listProjects(this.rpc));}
  if(r.op==='projects.apply'){
   if(p?.cid!==undefined)throw Error('project-move-unverified');
   if(!this.allow('projects.apply'))throw Error('project-route-unverified');
   return result(r.id,'confirmed','selection-validated',{project:await localProject(this.rpc,p?.projectId)});
  }
  if(r.op==='context.candidates'){
   const kind=p?.kind==='file'||p?.kind==='folder'?'mention':p?.kind;
   if(!['mention','operation','browser'].includes(kind)||!this.allow(('context.'+kind) as CapabilityName))throw Error('context-unavailable');
   const browserEnabled=this.allow(BROWSER_PROOF);
   return result(r.id,'confirmed','ok',await this.contexts.candidates(owner,p,{browserEnabled,verifiedOperationsOnly:!this.validation,verifiedOperations:this.verified,
    desktop230:this.appHash===DESKTOP_230_HASH,desktop231:!!this.desktopScopedProfile,signal}));
  }
  if(r.op==='context.attach'){
   if(!p||!['file','folder'].includes(p.kind)||!this.allow(('context.'+p.kind) as CapabilityName))throw Error('context-unavailable');
   if(p.source!==undefined&&(p.kind!=='file'||!this.fileTransfers().includes(p.source)))throw Error('file-transfer-unverified');
   return result(r.id,'confirmed','ok',await this.contexts.attach(owner,p.kind,p.path,this.fileExtensions(),signal,p.source));
  }
  if(r.op==='context.release'){this.contexts.releaseMedia(owner,p?.ids);return result(r.id,'confirmed','ok');}
  if(r.op==='context.configurePrompt'){
   if(typeof p?.id!=='string'||!UUID.test(p.id)||!this.allow('context.operation'))throw Error('context-unavailable');
   return result(r.id,'confirmed','ok',this.contexts.configurePrompt(owner,p.id,p.values,this.legacyValidation?undefined:this.verified));
  }
  if(r.op==='navigation.open'){
   const cid=p?.cid;
   if(cid!==undefined&&(typeof cid!=='string'||!UUID.test(cid)))throw Error('invalid-conversation');
   if(!this.platform)throw Error('navigation-unavailable');
   const allowHistory=cid!==undefined&&this.appHash===DESKTOP_229_HASH;
   const appVersion=desktopVersionForFingerprint(this.appHash);
   const supportsProjectNavigation=appVersion==='2.34.0'||appVersion==='2.35.1'||appVersion==='2.35.2'||appVersion==='2.40.0';
   const readProject=cid!==undefined&&this.nativeReady&&(allowHistory||supportsProjectNavigation)
    ?async()=>{try{const route=await conversationRoute(this.rpc,cid,1000);return route.invalidWorkspace?undefined:route.projectId;}catch{return undefined;}}
    :undefined;
   return result(r.id,'confirmed','navigation-confirmed',await this.platform.open(cid,readProject,allowHistory));
  }
  if(r.op==='navigation.foreground'){if(!this.platform)throw Error('navigation-unavailable');await this.platform.foreground();return result(r.id,'confirmed','foreground-confirmed');}
  if(r.op==='chat.send'||r.op==='chat.create'){assertSend(p);return this.send(r.id,p,owner,r.op==='chat.create',checkpoint!);}
  throw Error('unsupported-operation');
 }
 private async send(id:string,input:SendInput,owner:string,create:boolean,checkpoint:Checkpoint):Promise<BridgeResult>{
  if(create&&input.cid||!create&&!input.cid)throw Error('invalid-conversation');
  const key=input.cid||'create:'+owner;if(this.locks.has(key))throw Error('send-in-progress');
  this.locks.add(key);
  let cid=input.cid,createAttempted=false,messageAttempted=false;
  const stagedUris=new Set<string>();
  try{
  // agentapi send-message was live-observed as SYSTEM_MESSAGE injection, so
  // normal user chat always uses the verified native TextOrScopeItem route.
  if(!this.nativeReady)throw Error('native-unavailable');
  if(!create&&!this.allow('chat.send'))throw Error('native-chat-send-unverified');
  if(create&&!this.allow('chat.createOutside'))throw Error('background-create-unverified');
  let projectId=input.projectId;
  let workspaceUris:string[]=[];
  let selectedProject;
  if(cid){
   const route=await conversationRoute(this.rpc,cid);
   if(projectId&&projectId!==route.projectId)throw Error('project-move-unverified');
   projectId=route.projectId;
   workspaceUris=route.workspaceUris;
  }else if(projectId){
   if(!this.allow('projects.apply'))throw Error('project-route-unverified');
   selectedProject=await localProject(this.rpc,projectId);
   workspaceUris=selectedProject.workspaceUris;
  }
  const nativeConfig=await cascadeConfig(this.rpc,projectId,{strict:true});
  if(!Number.isInteger(nativeConfig?.plannerConfig.planModel))throw Error('selected-model-unavailable');
   const context=await this.contexts.prepare(owner,input.contextIds,this.fileExtensions(),this.legacyValidation?undefined:this.verified,{
    cid,projectId:projectId??OUTSIDE_PROJECT,workspaceUris,cascadeConfig:nativeConfig,
   },this.appHash===DESKTOP_230_HASH,!!this.desktopScopedProfile);
   await this.requireModelMedia(nativeConfig.plannerConfig.planModel,new Set(
    context.media.map(attachment=>attachment.mimeType).filter(mime=>mime===PDF_MIME||mime.startsWith('video/')),
   ));
   const media:Array<Omit<(typeof context.media)[number],'inlineData'>&{inlineData?:string;uri?:string}>=context.media.slice();
   const staged=await Promise.allSettled(media.map(async(attachment,index)=>{
    const artifactOnly=stagesAsArtifact(attachment.mimeType);
    if(!artifactOnly&&!attachment.thumbnail)return;
    const failure=artifactOnly?'media-artifact-unavailable':'image-artifact-unavailable';
    const saved=await this.rpc.call('SaveMediaAsArtifact',{media:attachment},artifactOnly?8000:2500).catch(()=>undefined);
    const uri=saved?.uri;
    if(typeof uri!=='string'||!uri.trim()||uri.length>8192)throw Error(failure);
    stagedUris.add(uri);
    const {inlineData,...descriptor}=attachment;
    media[index]={...descriptor,uri,...(!artifactOnly||uri.startsWith('remote-artifact://')?{inlineData}:{})};
   }));
   const failed=staged.find(result=>result.status==='rejected');
   if(failed)throw failed.reason;
   if(this.closed)throw Error('bridge-stopping');
   if(create){checkpoint('creating');createAttempted=true;const created=await startConversation(this.rpc,randomUUID(),nativeConfig.plannerConfig.planModel,projectId);if(!UUID.test(created.cascadeId??''))return result(id,'unknown','created-cid-unconfirmed');cid=created.cascadeId;checkpoint('created',cid);
    const route=await verifyCreatedRoute(this.rpc,created.cascadeId,created.projectEnvInfo?.workspaceUris,projectId,selectedProject?.workspaceUris);
    if(route.code)return result(id,'unknown',route.code,{cid});
    await registerConversation(this.rpc,created.cascadeId,input.text,route.workspaceUris,projectId,{annotationOptional:true});
   }
   if(this.closed)throw Error('bridge-stopping');
   checkpoint('sending',cid);messageAttempted=true;
   try{await this.rpc.call('SendUserCascadeMessage',{cascadeId:cid,cascadeConfig:nativeConfig,items:[...context.items,{text:input.text}],...(media.length?{media}:{})},40000);}catch{return result(id,'unknown','send-result-unknown',{cid});}
   return result(id,'confirmed','accepted-by-antigravity',{cid});
  }catch(e){if(createAttempted)return cid?result(id,'unknown','created-send-unconfirmed',{cid}):result(id,'unknown','create-result-unknown');
   // Neither StartCascade nor SendUserCascadeMessage was reached, so a timeout here leaves nothing in doubt.
   if(!messageAttempted&&/timeout|result-unknown/.test((e as Error).message))return result(id,'failed','pre-send-unavailable');
   throw e;
  }
  finally{
   // An unconfirmed send may already reference these artifacts.
   if(!messageAttempted&&stagedUris.size)await Promise.allSettled([...stagedUris].map(async uri=>this.rpc.call('DeleteMediaArtifact',{uri},1500)));
   this.locks.delete(key);
  }
 }
 close(){this.closed=true;clearTimeout(this.probeTimer);this.events.close();}
}

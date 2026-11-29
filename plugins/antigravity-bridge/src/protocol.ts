export const API_VERSION=1;
export const MAX_FRAME_BYTES=1048576;
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type CapabilityState='available'|'unavailable'|'unverified';
export type CapabilityName='chat.send'|'chat.createOutside'|'context.file'|'context.folder'|'context.mention'|'context.operation'|'context.browser'|'projects.list'|'projects.apply'|'projects.move'|'navigation.open'|'navigation.foreground'|'activity.read'|'question.answer'|'permission.answer'|'appearance.typeface'|'events';
export const DESKTOP_TYPEFACES=['system','inter','google-sans'] as const;
export type DesktopTypeface=typeof DESKTOP_TYPEFACES[number];
export type FileTransferSource='drop'|'paste';
export interface Capability {state:CapabilityState;transport:'official-cli'|'official-hook'|'native-rpc'|'visible-ui'|'config'|'none';code:string;fileExtensions?:string[];fileTransfers?:FileTransferSource[];}
export interface Capabilities {apiVersion:1;bridgeVersion:string;appVersion:string;connected:boolean;capabilities:Record<CapabilityName,Capability>;}
export interface Project {id:string;name:string;kind:'outside'|'project';workspaceUris:string[];canWrite?:boolean;canApply?:boolean;}
export interface PromptArgument {name:string;description?:string;required?:boolean;}
export interface ContextItem {id:string;kind:'file'|'folder'|'mention'|'operation'|'browser';label:string;disabled?:boolean;category?:'rules:'|'conversation:';promptArguments?:PromptArgument[];}
export interface CandidateQuery {kind:ContextItem['kind'];query:string;cid?:string;projectId?:string;}
export interface SendInput {cid?:string;text:string;contextIds?:string[];projectId?:string;}
export type Operation='capabilities'|'health'|'chat.create'|'chat.send'|'chat.inspect'|'chat.receipt'|'activity.inspect'|'question.answer'|'permission.answer'|'appearance.typeface'|'context.candidates'|'context.attach'|'context.release'|'context.configurePrompt'|'projects.list'|'projects.apply'|'navigation.open'|'navigation.foreground'|'events.subscribe'|'events.snapshot';
export interface BridgeRequest {apiVersion:1;id:string;op:Operation;params?:unknown;}
export interface BridgeResult<T=unknown> {apiVersion:1;id:string;status:'confirmed'|'failed'|'unknown';code:string;value?:T;}
export type OperationPhase='intent'|'creating'|'created'|'sending'|'finished';
export interface ChatReceipt {operationId:string;phase:OperationPhase;cid?:string;status:BridgeResult['status']|'pending';code:string;}
export interface ActivityEvent {version:1;id:string;cid:string;at:number;event:string;source:'hook'|'public-transcript'|'visible-ui';public?:string;tool?:string;title?:string;fullyIdle?:boolean;error?:boolean;publicReset?:boolean;turnStarted?:boolean;lateTerminal?:boolean;recovered?:boolean;}
export interface BridgeEvent {apiVersion:1;instanceId?:string;sequence:number;kind:'activity'|'foreground'|'health';at:number;value:unknown;}
export interface EventSnapshot {instanceId?:string;sequence:number;gap:boolean;events:BridgeEvent[];current?:ActivityEvent[];currentTruncated?:boolean;health:Health;}
export interface Health {sources:Record<string,{ok:boolean;at:number;code:string}>;}
export interface NoticeTarget {cid:string;title?:string;}
export interface QuestionView {cid:string;id:string;question:string;permissionTarget?:string;permissionRule?:string;options:Array<{id:string;text:string;title?:string}>;}
export interface NativeActivitySnapshot {cid:string;question?:QuestionView;source:'native-summary';observedAt:number;present:boolean;state:'working'|'waiting'|'idle'|'unknown'|'error';mode:'running'|'blocked'|'canceling'|'subagents'|'background'|'inactive'|'interrupted'|'unknown';status?:number;notFullyIdle?:boolean;hasRunningSubagents?:boolean;backgroundTaskCount?:number;killed?:boolean;interrupted?:boolean;terminationReason?:'error'|'canceled';modifiedAt?:number;title?:string;noticeTarget?:NoticeTarget;}
export const MUTATIONS=new Set<Operation>(['chat.create','chat.send','question.answer','permission.answer','navigation.open','navigation.foreground']);
export function isRequest(x:any):x is BridgeRequest{return !!x&&x.apiVersion===1&&typeof x.id==='string'&&UUID.test(x.id)&&['capabilities','health','chat.create','chat.send','chat.inspect','chat.receipt','activity.inspect','question.answer','permission.answer','appearance.typeface','context.candidates','context.attach','context.release','context.configurePrompt','projects.list','projects.apply','navigation.open','navigation.foreground','events.subscribe','events.snapshot'].includes(x.op);}
export function assertSend(x:any):asserts x is SendInput {
 if(!x||typeof x.text!=='string'||(!x.text.trim()&&!x.contextIds?.length)||x.text.length>16000||x.cid!==undefined&&!UUID.test(x.cid)||x.projectId!==undefined&&(typeof x.projectId!=='string'||!UUID.test(x.projectId))||x.contextIds!==undefined&&(!Array.isArray(x.contextIds)||x.contextIds.length>32||x.contextIds.some((v:any)=>typeof v!=='string'||!UUID.test(v))))throw Error('invalid-send');
}
export function result<T>(id:string,status:BridgeResult['status'],code:string,value?:T):BridgeResult<T>{return {apiVersion:1,id,status,code,...(value===undefined?{}:{value})};}

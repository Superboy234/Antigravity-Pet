import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {NEW_ATTACHMENT_FORMATS,VIDEO_ATTACHMENT_TYPES} from './media';
import {isMcpPromptCapability,systemSlashProof} from './native-candidates';
import {COMMAND_PERMISSION_PROOF,PERSISTENT_COMMAND_PERMISSION_PROOF} from './permissions';
export const BRIDGE_VERSION:string=require('../plugin.json').version;
export const DESKTOP_229_HASH='aeef43022376d8659f9c6aba6561bb5b33a80ce4cc96f89c02107db98d611b51';
export const DESKTOP_230_HASH='00153a89ea4d870d192b7beacae2c26057fa6d698ab8ee777017105c582e60ee';
export const DESKTOP_230_PROOF='validated-capabilities-2.30.0.json';
export const DESKTOP_231_HASH='03f3d09472c08a6225a6c2625d28839781c8e6596b8b6f57ff7ff5d575bdbbb4';
export const DESKTOP_231_PROOF='validated-capabilities-2.31.0.json';
export const DESKTOP_2312_HASH='94452cf0ce71bb4c21cfbdd51b31c0c6404e7aeb99539bdecce8954175b9dbaf';
export const DESKTOP_2312_PROOF='validated-capabilities-2.31.2.json';
export const DESKTOP_2321_HASH='5b493943e67e500638555315594d5b1acbc7a02e6dac3c786651921c1ee8519f';
export const DESKTOP_2321_PROOF='validated-capabilities-2.32.1.json';
export const DESKTOP_2340_HASH='8934adef0622c9271c92eea950a71848764a66f7b10023ccbd82e54b959adb0e';
// Community Simplified Chinese pack v2.34.0.1. It replaces only app.asar.
export const DESKTOP_2340_ZH_CN_HASH='087e4d8e189b519296d737bd7c953a536bacebbdd360b409f31fb7516849c9cb';
export const DESKTOP_2340_PROOF='validated-capabilities-2.34.0.json';
export const DESKTOP_2340_ZH_CN_PROOF='validated-capabilities-2.34.0-zh-cn.json';
export const DESKTOP_2351_HASH='9f0aad7274795d7fbde04931d96b348dcfc5f3d81d7373e6b70aeb09307442df';
export const DESKTOP_2351_PROOF='validated-capabilities-2.35.1.json';
// Identification only. These builds have no validated native capability profile.
export const DESKTOP_2352_HASH='e057115571cf5085406d20f2427a5afac272b712ec84332c7157da0113d4b2d0';
export const DESKTOP_2400_HASH='2b9919d7afadf9209fecbdff9ec967cd601a68fc562a14521ad866a99270e396';
const desktopScopedProfiles=[
 {appVersion:'2.31.0',appHash:DESKTOP_231_HASH,proofFile:DESKTOP_231_PROOF,qaScope:/^desktop231-recovery-qa-[a-f0-9]{32}$/},
 {appVersion:'2.31.2',appHash:DESKTOP_2312_HASH,proofFile:DESKTOP_2312_PROOF,qaScope:/^desktop2312-recovery-qa-[a-f0-9]{32}$/},
 {appVersion:'2.32.1',appHash:DESKTOP_2321_HASH,proofFile:DESKTOP_2321_PROOF,qaScope:/^desktop2321-recovery-qa-[a-f0-9]{32}$/},
 {appVersion:'2.34.0',appHash:DESKTOP_2340_HASH,proofFile:DESKTOP_2340_PROOF,qaScope:/^desktop2340-recovery-qa-[a-f0-9]{32}$/},
 {appVersion:'2.34.0',appHash:DESKTOP_2340_ZH_CN_HASH,proofFile:DESKTOP_2340_ZH_CN_PROOF,qaScope:/^desktop2340-recovery-qa-[a-f0-9]{32}$/},
 {appVersion:'2.35.1',appHash:DESKTOP_2351_HASH,proofFile:DESKTOP_2351_PROOF,qaScope:/^desktop2351-recovery-qa-[a-f0-9]{32}$/},
] as const;

export function desktopScopedProfileForFingerprint(appHash:string|undefined){
 return desktopScopedProfiles.find(profile=>profile.appHash===appHash);
}

export function desktopVersionForFingerprint(appHash:string|undefined):string|undefined{
 if(appHash===DESKTOP_229_HASH)return '2.29.0';
 if(appHash===DESKTOP_230_HASH)return '2.30.0';
 if(appHash===DESKTOP_2352_HASH)return '2.35.2';
 if(appHash===DESKTOP_2400_HASH)return '2.40.0';
 return desktopScopedProfileForFingerprint(appHash)?.appVersion;
}

export const DESKTOP_230_CONTEXT_SCOPES=['context.mention.conversation','context.mention.file','context.mention.folder','context.operation.skill'] as const;
export const DESKTOP_230_ATTACHMENTS=['context.file','context.folder'] as const;
export const DESKTOP_230_CAPABILITIES=['activity.read','chat.send','question.answer','chat.createOutside','projects.apply','context.mention','context.operation',...DESKTOP_230_CONTEXT_SCOPES,...DESKTOP_230_ATTACHMENTS] as const;
export const DESKTOP_231_IMAGES=['png','jpg'] as const;
export const DESKTOP_231_ATTACHMENTS={txt:'context.file.txt',folder:'context.folder'} as const;
export const DESKTOP_231_CAPABILITIES=['activity.read','chat.send','question.answer','chat.createOutside','context.file',...Object.values(DESKTOP_231_ATTACHMENTS),...DESKTOP_231_IMAGES.map(format=>`context.file.${format}` as const)] as const;
export const DESKTOP_231_MENTION_SCOPES=['context.mention.conversation','context.mention.rule','context.mention.file','context.mention.folder'] as const;
export const DESKTOP_231_OPERATION_SCOPES=['context.operation.skill','context.operation.workflow'] as const;
export const DESKTOP_231_MEDIA=[...NEW_ATTACHMENT_FORMATS].map(format=>'context.file.'+format);
export const DESKTOP_231_TRANSFERS=['context.file.drop','context.file.paste'] as const;
const SYSTEM_PREFIX='context.operation.system.';
const SHA256=/^[0-9a-f]{64}$/;

/** Required observations in an App-side candidate QA report. Runtime and
 * release tooling share these keys, including dynamic per-command identities. */
export function desktop231EvidenceChecks(key:string):readonly string[]|undefined{
 if(key===COMMAND_PERMISSION_PROOF)return ['nativePermission','sameStep','explicitChoice','onceOnly','staleRejected'];
 if(key===PERSISTENT_COMMAND_PERMISSION_PROOF)return ['nativeGlobalChoice','exactRule','permissionPolicyRespected','sameStep','explicitChoice','staleRejected'];
 if(key==='projects.apply')return ['trustedClick','localProject','workspaceMatches','sameCid','firstMessageExact','summaryRegistered','foregroundUnchanged'];
 if(key==='context.browser')return ['localExistingCid','policyAllowed','policyDeniedBlocked','chromeReady','chromeNotReadyBlocked','remoteBlocked','nativePayload','sameCid'];
 if(key==='appearance.typeface')return ['systemUi','inter','googleSans','optIn','missingUsesLocal','failureUsesLocal','disabledUsesLocal'];
 if((DESKTOP_231_MENTION_SCOPES as readonly string[]).includes(key))return ['nativePayload','sameCid','expectedReply','staleRejected','outsideScopeRejected'];
 if((DESKTOP_231_OPERATION_SCOPES as readonly string[]).includes(key))return ['nativePayload','sameCid','expectedReply','staleRejected'];
 if(isMcpPromptCapability(key))return ['nativePayload','sameCid','expectedReply','requiredArgumentsChecked','changedDefinitionRejected'];
 if(key.startsWith(SYSTEM_PREFIX)&&systemSlashProof(key.slice(SYSTEM_PREFIX.length))===key)return ['nativePayload','sameCid','nativeDefinitionRechecked','changedDestinationRejected'];
 if((DESKTOP_231_TRANSFERS as readonly string[]).includes(key))return ['trustedTransfer','nativePayload','sameCid','expectedReply','unsupportedRejected','draftRetained'];
 if(DESKTOP_231_MEDIA.includes(key)){
  const format=key.slice('context.file.'.length);
  return ['selectedViaPlus','nativePayload','sameCid','expectedReply','sizeLimitRejected','failedStageCleaned','unknownNotReplayed',
    ...(format==='pdf'||VIDEO_ATTACHMENT_TYPES.has(format)?['modelSupportChecked']:[]),
    ...(VIDEO_ATTACHMENT_TYPES.has(format)?['thumbnailObserved','shortVideoTranscodeChecked','runtimeVerified']:[])];
 }
}

export function desktop231VerifiedCapabilities(proof:{capabilities:unknown[];packageHash?:unknown;capabilityEvidence?:unknown}):string[]{
 const baseline=new Set<string>(DESKTOP_231_CAPABILITIES);
 const evidence=proof.capabilityEvidence;
 return proof.capabilities.filter((key):key is string=>typeof key==='string'&&(baseline.has(key)||
  !!desktop231EvidenceChecks(key)&&typeof proof.packageHash==='string'&&SHA256.test(proof.packageHash)&&
  !!evidence&&typeof evidence==='object'&&Object.hasOwn(evidence,key)&&
  typeof (evidence as Record<string,unknown>)[key]==='string'&&SHA256.test((evidence as Record<string,string>)[key])));
}

export function desktop231MentionAvailable(verified:ReadonlySet<string>){
 return DESKTOP_231_MENTION_SCOPES.some(key=>verified.has(key));
}
export function desktop231OperationAvailable(verified:ReadonlySet<string>){
 return [...verified].some(key=>key.startsWith('context.operation.')&&!!desktop231EvidenceChecks(key));
}
export async function installedFingerprint():Promise<string|undefined>{const file=path.join(os.homedir(),'AppData/Local/Programs/Antigravity/resources/app.asar');if(!fs.existsSync(file))return;return new Promise(resolve=>{const hash=createHash('sha256'),stream=fs.createReadStream(file);stream.on('data',chunk=>hash.update(chunk));stream.once('error',()=>resolve(undefined));stream.once('end',()=>resolve(hash.digest('hex')));});}

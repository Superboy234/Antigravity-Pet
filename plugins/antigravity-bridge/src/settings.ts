import {modelValues} from './model-values';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {RpcClient} from './context';
async function selectedPreferences(rpc:RpcClient,strict:boolean){
 if(!rpc.selectedPreferences)return {};
 for(let attempt=0;;attempt++)try{return await rpc.selectedPreferences()??{};}
 catch{if(!strict)return {};if(attempt)throw Error('selected-preferences-unavailable');}
}
/** Pick only model/policy preferences; do not copy prompts, custom tools,
 * credentials, MCP configs, sidecar environments or arbitrary native config.
 * A send is strict: other stores may hold a different model or a looser policy
 * than the app selection, so they only fill fields the live state leaves out. */
export async function cascadeConfig(rpc:RpcClient,projectId?:string,{strict=false}={}){
 const config:any={plannerConfig:{supportsLatexRendering:true},conversationHistoryConfig:{}};
 const [native,selected,response]:any[]=await Promise.all([
  rpc.call('GetUserSettings',{}).then(value=>value.userSettings??{}).catch(()=>({})),
  selectedPreferences(rpc,strict),projectId?rpc.call('ReadProject',{id:projectId}):undefined,
 ]);
 let local:any={};try{local=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.gemini/config/config.json'),'utf8').replace(/^\uFEFF/,'')).userSettings??{};}catch{}
 const plan=modelNumber(selected.model??native.lastSelectedCascadeModel);if(plan!==undefined)config.plannerConfig.planModel=plan;
 const policy=normalizePolicy(selected.policy??local.autoExecutionPolicy??native.cascadeAutoExecutionPolicy);
 if(typeof policy==='number'&&[1,2,3,4].includes(policy))config.plannerConfig.toolConfig={runCommand:{autoCommandConfig:{autoExecutionPolicy:policy}}};
 let review=normalizeReview(selected.review??local.artifactReviewMode??native.artifactReviewMode);
 if(projectId){
  if(response?.notFoundOnDisk===true||response?.project?.id!==projectId)throw Error('project-settings-unavailable');
  const mode=normalizeReview(response.project.settings?.artifactReviewMode);
  if(mode&&[1,2,3].includes(mode))review=mode;
 }
 if(typeof review==='number'&&[1,2,3].includes(review)){config.plannerConfig.toolConfig??={};config.plannerConfig.toolConfig.notifyUser={artifactReviewMode:review};}
 const credits=selected.useAiCredits??local.useAiCredits;if(typeof credits==='boolean')config.plannerConfig.useAiCredits=credits;
 return config;
}

const knownModelNumbers = new Set(Object.values(modelValues));
function modelNumber(value: unknown): number | undefined {
 const model = typeof value === 'string' ? modelValues[value] : value;
 if (typeof model === 'number' && model > 0 && knownModelNumbers.has(model)) return model;
}

export async function modelCatalog(rpc: RpcClient): Promise<any[] | undefined> {
 const response = await rpc.call('GetUserStatus', {}, 2500).catch(() => undefined);
 const configs = response?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
 return Array.isArray(configs) ? configs : undefined;
}

/** A recognized enum value can still be missing from this account's model catalogue. */
export async function companionCascadeConfig(rpc: RpcClient, projectId: string) {
 const config = await cascadeConfig(rpc, projectId, {strict: true});
 const selected = modelNumber(config.plannerConfig.planModel);
 if (selected === undefined) throw Error('companion-native-model-unavailable');
 const configs = await modelCatalog(rpc);
 if (!configs) throw Error('companion-native-model-catalog-unavailable');
 const matches = configs.filter(entry => modelNumber(entry?.modelOrAlias?.model) === selected);
 if (matches.length !== 1 || !(matches[0].disabled === undefined || matches[0].disabled === false)) {
  throw Error('companion-native-model-unavailable');
 }
 return config;
}

const policies:Record<string,number>={CASCADE_COMMANDS_AUTO_EXECUTION_OFF:1,CASCADE_COMMANDS_AUTO_EXECUTION_AUTO:2,CASCADE_COMMANDS_AUTO_EXECUTION_EAGER:3,CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX:4};
const reviews:Record<string,number>={ARTIFACT_REVIEW_MODE_ALWAYS:1,ARTIFACT_REVIEW_MODE_TURBO:2,ARTIFACT_REVIEW_MODE_AUTO:3};
function normalizePolicy(value:unknown){return typeof value==='string'?policies[value]:typeof value==='number'?value:undefined;}
function normalizeReview(value:unknown){return typeof value==='string'?reviews[value]:typeof value==='number'?value:undefined;}

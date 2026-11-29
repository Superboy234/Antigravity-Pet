import type {RpcClient} from './context';
import {Project,UUID} from './protocol';

export const OUTSIDE_PROJECT='outside-of-project';

function localFileUri(value:unknown):value is string{
 if(typeof value!=='string'||!value.startsWith('file:///'))return false;
 try{
  const uri=new URL(value);
  return uri.protocol==='file:'&&!uri.hostname&&!uri.search&&!uri.hash&&uri.pathname.startsWith('/');
 }catch{return false;}
}

export function localWorkspaceUris(value:unknown):string[]{
 return Array.isArray(value)?[...new Set(value.filter(localFileUri))]:[];
}

export function sameLocalWorkspaces(actual:readonly string[],expected:readonly string[]){
 const normalize=(value:string)=>{
  const pathname=decodeURIComponent(new URL(value).pathname).replace(/\/+$/,'');
  return process.platform==='win32'?pathname.toLowerCase():pathname;
 };
 try{
  const left=new Set(actual.map(normalize)),right=new Set(expected.map(normalize));
  return left.size===right.size&&[...left].every(uri=>right.has(uri));
 }catch{return false;}
}

function projectRow(native:any):Project|undefined{
 if(typeof native?.id!=='string'||native.id!==OUTSIDE_PROJECT&&!UUID.test(native.id)||native.archived===true)return;
 const id=native.id,kind=id===OUTSIDE_PROJECT?'outside':'project';
 const resources=native.projectResources?.resources??[];
 const resourceUris=Array.isArray(resources)?resources.map(item=>item?.folderUri??item?.gitFolder?.folderUri):[];
 const onlyLocalResources=Array.isArray(resources)&&resourceUris.every(localFileUri);
 const backend=native.backendType;
 // Desktop's ordinary folder picker omits backend; its remote picker sets it.
 const defaultLocal=(backend===undefined||backend===0||backend==='BACKEND_TYPE_UNSPECIFIED')&&resourceUris.length>0&&onlyLocalResources;
 const local=backend===1||backend==='BACKEND_TYPE_LOCAL'||defaultLocal;
 const workspaceUris=local?localWorkspaceUris(resourceUris):[];
 return {id,name:typeof native.name==='string'?native.name:id,kind,workspaceUris,
  canApply:kind==='project'&&local&&onlyLocalResources};
}

export async function listProjects(rpc:RpcClient,{requireComplete=false}={}):Promise<Project[]>{
 const listing=await rpc.call('ListProjects',{});
 const projectIds=listing?.projectIds??(requireComplete?undefined:[]);
 if(!Array.isArray(projectIds)||projectIds.some(id=>typeof id!=='string'||id!==OUTSIDE_PROJECT&&!UUID.test(id)))throw Error('invalid-project-response');
 if(!projectIds.length)return [];
 const requested=new Set<string>(projectIds);
 const {projects=[]}=await rpc.call('ReadProjects',{ids:projectIds});
 if(!Array.isArray(projects))throw Error('invalid-project-response');
 const returned=new Map<string,Project>();
 const seen=new Set<string>();
 for(const raw of projects){
  const row=projectRow(raw);
  if(requireComplete&&(!row&&raw?.archived!==true||!requested.has(raw?.id)||seen.has(raw?.id)))throw Error('invalid-project-response');
  if(row)returned.set(row.id,row);
  if(requireComplete)seen.add(raw.id);
 }
 if(requireComplete&&projectIds.some(id=>id!==OUTSIDE_PROJECT&&!seen.has(id)))throw Error('invalid-project-response');
 return [...requested].flatMap(id=>{const row=returned.get(id);return row?[row]:[];});
}

export async function localProject(rpc:RpcClient,id:unknown):Promise<Project>{
 if(typeof id!=='string'||!UUID.test(id))throw Error('invalid-project');
 const response=await rpc.call('ReadProject',{id});
 const row=projectRow(response?.project);
 if(response?.notFoundOnDisk===true||row?.id!==id)throw Error('project-not-found');
 if(!row.canApply)throw Error('project-route-unverified');
 return row;
}

export async function conversationRoute(rpc:RpcClient,cid:string,timeout?:number){
 const response=await rpc.call('GetConversationMetadata',{conversationId:cid},timeout);
 const metadata=response?.metadata;
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw Error('conversation-not-found');
 const id=metadata.projectId,numSteps=response.numSteps===undefined?0:response.numSteps;
 if(id!==undefined&&id!==''&&id!==OUTSIDE_PROJECT&&(typeof id!=='string'||!UUID.test(id)))throw Error('invalid-project-response');
 return {projectId:typeof id==='string'&&UUID.test(id)?id:undefined,workspaceUris:localWorkspaceUris(metadata.workspaceUris),
  invalidWorkspace:metadata.workspaceUris!==undefined&&(!Array.isArray(metadata.workspaceUris)||metadata.workspaceUris.some((uri:unknown)=>!localFileUri(uri))),
  hasWorkspace:Array.isArray(metadata.workspaceUris)&&metadata.workspaceUris.length>0,
  numSteps:Number.isSafeInteger(numSteps)&&numSteps>=0?numSteps:undefined,
  trajectoryId:typeof response.trajectoryId==='string'&&UUID.test(response.trajectoryId)?response.trajectoryId:undefined};
}

import type {RpcClient} from './context';
import {conversationRoute, localWorkspaceUris, OUTSIDE_PROJECT, sameLocalWorkspaces} from './projects';

export function startConversation(rpc: RpcClient, cid: string, model: number, projectId?: string) {
  return rpc.call('StartCascade', {
    cascadeId: cid, source: 21, workspaceUris: [], overrideWorkspaceUris: [], requestedModel: model,
    projectEnvConfig: {projectId: projectId ?? OUTSIDE_PROJECT, defaultProjectEnvironment: {}},
  }, 40000);
}

export async function verifyCreatedRoute(rpc: RpcClient, cid: string, nativeEnvUris: unknown, projectId?: string,
  expectedUris?: readonly string[]) {
  const route = await conversationRoute(rpc, cid).catch(() => undefined);
  if (!route || route.projectId !== projectId) return {code: 'created-project-unconfirmed'} as const;
  const envUris = localWorkspaceUris(nativeEnvUris);
  const workspaceUris = route.workspaceUris.length ? route.workspaceUris : envUris;
  const invalidEnv = nativeEnvUris !== undefined && (!Array.isArray(nativeEnvUris) ||
    nativeEnvUris.some(uri => typeof uri !== 'string' || !envUris.includes(uri)));
  if (route.invalidWorkspace || invalidEnv || expectedUris && (!sameLocalWorkspaces(workspaceUris, expectedUris) ||
      envUris.length > 0 && !sameLocalWorkspaces(envUris, expectedUris)) ||
      !projectId && (route.hasWorkspace || envUris.length > 0)) return {code: 'created-workspace-unconfirmed'} as const;
  return {workspaceUris};
}

export async function registerConversation(rpc: RpcClient, cid: string, text: string, workspaceUris: string[], projectId?: string,
  {annotationOptional = false} = {}) {
  const createdTime = new Date().toISOString();
  // The sidebar entry comes from the native summary. Merge recency into existing annotations.
  // Shorten by code point: the native endpoint gets JSON, where half of a surrogate pair is not valid text.
  await rpc.call('JetboxWriteSummary', {cascadeId: cid, summary: {
    summary: Array.from(text.replace(/\s+/g, ' ')).slice(0, 120).join('') || 'New conversation',
    workspaces: workspaceUris.map(uri => ({workspaceFolderAbsoluteUri: uri})),
    lastUserInputTime: createdTime, createdTime, cloud: false,
    trajectoryMetadata: {projectId: projectId ?? OUTSIDE_PROJECT, workspaceUris},
  }});
  const annotation = {cascadeIds: [cid], annotations: {lastUserViewTime: createdTime}, mergeAnnotations: true};
  // Companion recovery depends on this acknowledgement; for a plain chat it only sets the viewed time.
  if (annotationOptional) await rpc.call('UpdateConversationAnnotations', annotation, 2000).catch(() => undefined);
  else await rpc.call('UpdateConversationAnnotations', annotation);
}

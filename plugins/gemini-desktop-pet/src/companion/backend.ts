import {
  BackendError, isContainer, isConversation, isDescription, isEventPage, isHistory, isId, isReceipt, isRecord, isText,
  isWrittenPersona, isWrittenWorkspaceRule,
  type CompanionContainer, type CompanionConversation, type CompanionOperation, type CompanionReceipt,
  type WrittenPersona, type WrittenWorkspaceRule,
} from '../../pet/bridge-sdk/companion-contract';
import type {BridgeResult} from '../bridge';
import type {CompanionTransport, RejectedSubmission} from './core';

type Request = (op: CompanionOperation, params?: unknown, id?: string, timeout?: number) => Promise<BridgeResult<unknown>>;
// A failed envelope alone does not prove that a mutation never reached the backend.
const rejectedBeforeDispatch = new Set([
  'invalid-request-before-send', 'bridge-unavailable-before-send', 'isolated-test-not-connected',
  'bridge-stopping', 'client-busy', 'invalid-request', 'native-companion-unverified',
  'companion-invalid-input', 'companion-container-missing', 'companion-conversation-missing',
  'companion-conversation-limit', 'companion-turn-unresolved',
  'companion-persona-not-written', 'companion-memory-context-unavailable', 'companion-memory-rule-not-written', 'companion-automatic-turn-unavailable',
  'companion-persona-scope-mismatch', 'companion-persona-workspace-shared', 'companion-persona-workspace-unverified',
  'companion-native-model-unavailable', 'companion-native-model-catalog-unavailable',
  'companion-native-scope-mismatch', 'companion-native-binding-limit',
  'companion-native-receipt-unavailable', 'companion-native-receipt-conflict',
  // Once the Bridge has saved the operation it answers with a receipt, so these come from preparation.
  'companion-native-unavailable', 'companion-native-store-unavailable',
  'companion-persona-file-conflict', 'companion-persona-store-invalid',
  'companion-memory-rule-file-conflict', 'companion-memory-rule-store-invalid',
  'companion-native-receipt-identity-missing', 'companion-native-state-unavailable',
  'companion-native-history-gap', 'companion-native-history-changed', 'companion-native-history-unavailable',
]);
const isRejectedSubmission = (v: unknown): v is RejectedSubmission => isRecord(v) && Object.keys(v).length === 3 &&
  isId(v.operationId) && v.rejectedBeforeDispatch === true && isText(v.code, 100);
export function connectCompanion(request: Request): CompanionTransport {
  async function call<T>(op: CompanionOperation, validates: (v: unknown) => v is T, params?: unknown, id?: string): Promise<T> {
    const submitting = op === 'backend.v1.turns.submit';
    // Native preparation and the send itself make several calls of up to 10 seconds each.
    const response = await request(op, params, id, submitting ? 45000 : 3500);
    if (response.status !== 'confirmed') {
      throw new BackendError(response.code, response.status === 'unknown' || submitting && !rejectedBeforeDispatch.has(response.code));
    }
    if (!validates(response.value)) throw new BackendError('companion-response-invalid', submitting);
    return response.value;
  }
  return {
    describe: () => call('backend.v1.describe', isDescription),
    containers: () => call('backend.v1.containers.list', (v): v is CompanionContainer[] =>
      Array.isArray(v) && v.length <= 100 && v.every(isContainer)),
    list: () => call('backend.v1.conversations.list', (v): v is CompanionConversation[] =>
      Array.isArray(v) && v.length <= 1000 && v.every(isConversation)),
    history: (id, before) => call('backend.v1.conversations.get', isHistory, {id, before}),
    remove: id => call('backend.v1.conversations.remove', (v): v is undefined => v === undefined, {id}),
    receipt: id => call('backend.v1.operations.get', (v): v is CompanionReceipt | RejectedSubmission | undefined =>
      v === undefined || (isReceipt(v) || isRejectedSubmission(v)) && v.operationId === id, {id}),
    submit: (id, input) => call('backend.v1.turns.submit', (v): v is CompanionReceipt => isReceipt(v) && v.operationId === id, input, id),
    events: (after, epoch) => call('backend.v1.events.snapshot', isEventPage, {after, epoch}),
    applyPersona: (containerId, persona) => call('backend.v1.persona.apply', (value): value is WrittenPersona =>
      isWrittenPersona(value) && value.containerId === containerId && value.revision === persona.revision, {containerId, persona}),
    personaStatus: (containerId, persona) => call('backend.v1.persona.get', (value): value is WrittenPersona | undefined =>
      value === undefined || isWrittenPersona(value) && value.containerId === containerId && value.revision === persona.revision,
      {containerId, persona}),
    applyMemoryRule: (containerId, snapshot) => call('backend.v1.memory.apply', (value): value is WrittenWorkspaceRule =>
      isWrittenWorkspaceRule(value) && value.containerId === containerId && value.revision === snapshot.revision, {containerId, snapshot}),
    memoryRuleStatus: (containerId, snapshot) => call('backend.v1.memory.get', (value): value is WrittenWorkspaceRule | undefined =>
      value === undefined || isWrittenWorkspaceRule(value) && value.containerId === containerId && value.revision === snapshot.revision,
      {containerId, snapshot}),
  };
}

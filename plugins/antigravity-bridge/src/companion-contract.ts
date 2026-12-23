import {UUID} from './protocol';

export const COMPANION_VERSION = 1;
export const TEXT_LIMIT = 4000;
export const PAGE_SIZE = 12;

export class BackendError extends Error {
  constructor(readonly code: string, readonly indeterminate = false) { super(code); }
}

export const companionOps = [
  'backend.v1.describe', 'backend.v1.containers.list',
  'backend.v1.conversations.list', 'backend.v1.conversations.get', 'backend.v1.conversations.remove',
  'backend.v1.turns.submit', 'backend.v1.operations.get', 'backend.v1.events.snapshot',
  'backend.v1.persona.apply', 'backend.v1.persona.get',
  'backend.v1.memory.apply', 'backend.v1.memory.get',
] as const;
export type CompanionOperation = typeof companionOps[number];

type Guard<T> = (value: unknown) => value is T;
type Value<G> = G extends Guard<infer T> ? T : never;
type Fields = Record<string, Guard<unknown>>;
type FromFields<F extends Fields> = {
  [K in keyof F as undefined extends Value<F[K]> ? never : K]: Value<F[K]>;
} & {
  [K in keyof F as undefined extends Value<F[K]> ? K : never]?: Value<F[K]>;
};

export const isId: Guard<string> = (value): value is string => typeof value === 'string' && UUID.test(value);
export const isRecord: Guard<Record<string, unknown>> = (value): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isIndex: Guard<number> = (value): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const isText = (value: unknown, limit = TEXT_LIMIT): value is string =>
  typeof value === 'string' && value.length <= limit;
const text = (limit: number) => (value: unknown): value is string => isText(value, limit);
const boolean: Guard<boolean> = (value): value is boolean => typeof value === 'boolean';
const choice = <const T extends readonly (string | number)[]>(...values: T) =>
  (value: unknown): value is T[number] => (values as readonly unknown[]).includes(value);
const optional = <T>(validate: Guard<T>) => (value: unknown): value is T | undefined => value === undefined || validate(value);
const array = <T>(validate: Guard<T>, max: number) =>
  (value: unknown): value is T[] => Array.isArray(value) && value.length <= max && value.every(validate);
function object<F extends Fields>(fields: F, exact = false): Guard<FromFields<F>> {
  return (value): value is FromFields<F> => isRecord(value) &&
    (!exact || Object.keys(value).every(key => Object.hasOwn(fields, key))) &&
    Object.entries(fields).every(([key, validate]) => validate(value[key]));
}

export const isCompanionOperation = choice(...companionOps);
export const isTone = choice('warm', 'playful', 'quiet');
const isEmotion = choice('warm', 'happy', 'curious');
export const isUserTrigger = choice('text', 'touch', 'proactive');
export const companionPrompts = {
  touchHead: '摸了摸你的頭。',
  touchBody: '輕輕碰了你一下。',
  proactive: '請依照目前「碎碎念」角色指引，用它指定的稱呼與語氣主動關心一下近況。只用文字回覆，不使用工具。',
} as const;
const isTrigger = choice('text', 'touch', 'proactive', 'native');
const isKind = choice('mock', 'antigravity');
export type TurnTrigger = Value<typeof isTrigger>;
export type Emotion = Value<typeof isEmotion>;

const existingConversation = object({conversationId: isId}, true);
const newConversation = object({containerId: isId}, true);
export type CompanionTarget = Value<typeof existingConversation> | Value<typeof newConversation>;
const isTarget = (value: unknown): value is CompanionTarget => existingConversation(value) || newConversation(value);
const nonemptyText = (value: unknown): value is string => isText(value) && !!value.trim();

export const isPersona = object({tone: isTone, revision: isIndex, instructions: text(2000)}, true);
export const isPersonaApplication = object({containerId: isId, persona: isPersona}, true);
export const isWrittenWorkspaceRule = object({containerId: isId, revision: isIndex, state: choice('written')}, true);
export const isWrittenPersona = isWrittenWorkspaceRule;
const isMemoryRuleEntry = object({kind: choice('preference', 'user-statement'),
  text: (value): value is string => isText(value, 240) && !!value.trim()}, true);
export const isMemoryRuleSnapshot = object({revision: isIndex, entries: array(isMemoryRuleEntry, 16)}, true);
export const isMemoryRuleApplication = object({containerId: isId, snapshot: isMemoryRuleSnapshot}, true);
export type MemoryRuleSnapshot = Value<typeof isMemoryRuleSnapshot>;

export const isTurnInput = object({
  target: isTarget, text: nonemptyText, trigger: isUserTrigger,
  persona: isPersona,
  memories: array(text(240), 8),
  memoryRuleRevision: optional(isIndex),
}, true);
export type TurnInput = Value<typeof isTurnInput>;
export type PersonaTone = Value<typeof isTone>;
export type CompanionPersona = Value<typeof isPersona>;
export type WrittenWorkspaceRule = Value<typeof isWrittenWorkspaceRule>;
export type WrittenPersona = WrittenWorkspaceRule;

export const isContainer = object({id: isId, label: text(80), kind: isKind});
const isCapability = object({
  supported: boolean,
  verification: choice('offline', 'unverified', 'live-validated'),
  health: choice('ready', 'unavailable'),
});
export const isDescription = object({
  version: choice(COMPANION_VERSION),
  kind: isKind,
  code: text(100),
  capabilities: object({
    create: isCapability, send: isCapability, history: isCapability, receipt: isCapability,
    events: isCapability, sync: isCapability, persona: isCapability, remove: isCapability,
    memoryContext: optional(isCapability), memoryRule: optional(isCapability), automaticTurns: optional(isCapability), personaStatus: optional(isCapability),
  }),
});
const receipt = object({
  operationId: isId, conversationId: isId, turnId: isId, candidateNativeCid: optional(isId),
  phase: choice('intent', 'accepted', 'finished'),
  status: choice('pending', 'confirmed', 'unknown', 'failed'),
});
export const isReceipt = (value: unknown): value is Value<typeof receipt> =>
  receipt(value) && (value.status !== 'confirmed' || value.phase === 'finished');
/** Proof from this Bridge process that a submit ended before anything was stored or dispatched. */
export const isRejectedSubmission = object({
  operationId: isId, rejectedBeforeDispatch: (value: unknown): value is true => value === true, code: text(100),
}, true);
export type RejectedSubmission = Value<typeof isRejectedSubmission>;
export const isConversation = object({
  id: isId, containerId: isId, nativeCid: optional(isId),
  title: text(80), updatedAt: isIndex, pending: optional(isId), busy: optional(boolean),
  unavailable: optional(boolean),
});
export const isTurn = object({
  id: isId, sequence: isIndex, at: isIndex, text: isText, reply: isText, trigger: isTrigger,
  emotion: optional(isEmotion), personaRevision: optional(isIndex),
  /** When the user sent the text, while `at` is the time of the reply. Older versions neither send nor need it. */
  inputAt: optional(isIndex),
});
export const isHistory = object({conversation: isConversation, turns: array(isTurn, PAGE_SIZE)});
const eventPage = object({
  epoch: isId, cursor: isIndex, revision: isIndex,
  completed: array(object({conversationId: isId, turn: isTurn}), PAGE_SIZE),
});
export const isEventPage = (value: unknown): value is Value<typeof eventPage> =>
  eventPage(value) && value.cursor <= value.revision &&
  new Set(value.completed.map(item => item.turn.id)).size === value.completed.length &&
  value.completed.every(({turn}, index) => turn.sequence > (value.completed[index - 1]?.turn.sequence ?? 0) &&
    turn.sequence <= value.cursor) &&
  (value.cursor === value.revision || value.completed.at(-1)?.turn.sequence === value.cursor);

export type CompanionContainer = Value<typeof isContainer>;
export type CompanionDescription = Value<typeof isDescription>;
export type CompanionReceipt = Value<typeof isReceipt>;
export type CompanionConversation = Value<typeof isConversation>;
export type CompanionTurn = Value<typeof isTurn>;
export type CompanionHistory = Value<typeof isHistory>;
export type CompanionEventPage = Value<typeof isEventPage>;

export function companionCan(description: CompanionDescription | undefined, key: keyof CompanionDescription['capabilities']) {
  if (!description) return false;
  const capability = description.capabilities[key];
  return !!capability && capability.supported && capability.health === 'ready' &&
    capability.verification === (description.kind === 'mock' ? 'offline' : 'live-validated');
}

export interface CompanionBackend {
  describe(): Promise<CompanionDescription>;
  containers(): Promise<CompanionContainer[]>;
  list(): Promise<CompanionConversation[]>;
  history(id: string, before?: number): Promise<CompanionHistory>;
  remove(id: string): Promise<void>;
  receipt(id: string): Promise<CompanionReceipt | undefined>;
  submit(id: string, input: TurnInput): Promise<CompanionReceipt>;
  events(after: number, epoch?: string): Promise<CompanionEventPage>;
  applyPersona?(containerId: string, persona: CompanionPersona): Promise<WrittenPersona>;
  personaStatus?(containerId: string, persona: CompanionPersona): Promise<WrittenPersona | undefined>;
  applyMemoryRule?(containerId: string, snapshot: MemoryRuleSnapshot): Promise<WrittenWorkspaceRule>;
  memoryRuleStatus?(containerId: string, snapshot: MemoryRuleSnapshot): Promise<WrittenWorkspaceRule | undefined>;
}


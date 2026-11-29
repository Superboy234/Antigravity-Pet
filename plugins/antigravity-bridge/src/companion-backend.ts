import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {atomic} from './storage';
import {result} from './protocol';
import {
  COMPANION_VERSION, PAGE_SIZE, isConversation, isId, isIndex, isRecord, isReceipt, isTurn, isTurnInput, isText,
  type CompanionConversation, type CompanionDescription, type CompanionOperation, type CompanionReceipt,
  type CompanionTurn, type Emotion, type TurnInput,
} from './companion-contract';

const containerId = '45447659-99c9-42f7-b4b5-7d97cf39e28d';
type Conversation = CompanionConversation & {turns: CompanionTurn[]};
type Operation = CompanionReceipt & {digest: string};
interface State {
  version: 1;
  epoch: string;
  revision: number;
  conversations: Conversation[];
  operations: Operation[];
}
type Responder = (input: TurnInput) => Promise<{reply: string; emotion?: Emotion}>;

function load(file: string): State {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const fresh: State = {version: 1, epoch: randomUUID(), revision: 0, conversations: [], operations: []};
    atomic(file, fresh);
    return fresh;
  }
  const value = JSON.parse(raw) as State;
  if (value?.version !== 1 || !isId(value.epoch) || !isIndex(value.revision) ||
      !Array.isArray(value.conversations) || !Array.isArray(value.operations) ||
      !value.conversations.every(c => isConversation(c) && Array.isArray(c.turns) &&
        c.containerId === containerId && c.turns.every(t => isTurn(t) && t.sequence > 0 && t.sequence <= value.revision)) ||
      !value.operations.every(o => isReceipt(o) && typeof o.digest === 'string' && /^[a-f0-9]{64}$/.test(o.digest))) {
    throw Error('companion-store-invalid');
  }
  const operations = new Map(value.operations.map(row => [row.operationId, row]));
  const turns = value.conversations.flatMap(row => row.turns);
  if (operations.size !== value.operations.length ||
      new Set(value.conversations.map(row => row.id)).size !== value.conversations.length ||
      new Set(turns.map(row => row.id)).size !== turns.length ||
      new Set(turns.map(row => row.sequence)).size !== turns.length ||
      value.conversations.some(row => row.pending && operations.get(row.pending)?.conversationId !== row.id)) {
    throw Error('companion-store-invalid');
  }
  return value;
}

function conversationView({turns: _, ...attributes}: Conversation): CompanionConversation { return attributes; }
function receiptView({digest: _, ...attributes}: Operation): CompanionReceipt { return attributes; }

/** Local fixture responses exercise all interaction paths without model or account access. */
export async function mockReply(input: TurnInput): Promise<{reply: string; emotion: Emotion}> {
  if (input.trigger === 'touch') return {reply: '有感覺到。再陪我坐一會兒吧。', emotion: 'happy'};
  if (input.trigger === 'proactive') return {reply: '還好嗎？想找我說說話的時候，我就在這裡。', emotion: 'curious'};
  const prefix = {warm: '我在聽。', playful: '收到你的碎碎念！', quiet: '嗯，我在。'}[input.persona.tone];
  const memory = input.memories.length ? ` 我還記得：${input.memories[0]}` : '';
  return {reply: `${prefix}「${input.text.slice(0, 160)}」${memory}`, emotion: 'warm'};
}

export class MockCompanion {
  private state: State;
  private running = new Set<string>();
  constructor(private file: string, private respond: Responder = mockReply, private now = Date.now) {
    this.state = load(file);
  }
  private commit(next: State) {
    atomic(this.file, next);
    this.state = next;
  }
  private operation(id: string) { return this.state.operations.find(row => row.operationId === id); }
  private conversation(id: string) {
    const row = this.state.conversations.find(row => row.id === id);
    if (!row) throw Error('companion-conversation-missing');
    return row;
  }
  private receipt(id: string) {
    const row = this.operation(id);
    if (!row) return undefined;
    const value = receiptView(row);
    return row.status === 'pending' && !this.running.has(id) ? {...value, status: 'unknown' as const} : value;
  }
  private finish(attempt: Operation, input: TurnInput, reply?: Awaited<ReturnType<Responder>>) {
    const next = structuredClone(this.state);
    const entry = next.operations.find(row => row.operationId === attempt.operationId)!;
    const chat = next.conversations.find(row => row.id === attempt.conversationId)!;
    next.revision++;
    entry.status = reply ? 'confirmed' : 'unknown';
    if (reply) {
      entry.phase = 'finished';
      chat.pending = undefined;
      chat.updatedAt = this.now();
      chat.turns.push({
        id: entry.turnId, sequence: next.revision, trigger: input.trigger, text: input.text,
        reply: reply.reply, emotion: reply.emotion, personaRevision: input.persona.revision, at: chat.updatedAt,
      });
    }
    this.commit(next);
  }
  private submit(id: string, input: TurnInput) {
    const digest = createHash('sha256').update(JSON.stringify([
      input.target, input.text, input.trigger, input.persona.tone, input.persona.revision,
      input.persona.instructions, input.memories,
    ])).digest('hex');
    const previous = this.operation(id);
    if (previous) {
      if (previous.digest !== digest) throw Error('request-id-conflict');
      return this.receipt(id)!;
    }
    const next = structuredClone(this.state);
    let chat: Conversation;
    if ('conversationId' in input.target) {
      const existing = this.conversation(input.target.conversationId);
      chat = next.conversations.find(row => row.id === existing.id)!;
    } else {
      if (input.target.containerId !== containerId) throw Error('companion-container-missing');
      if (next.conversations.length >= 1000) throw Error('companion-conversation-limit');
      chat = {
        id: randomUUID(), containerId, title: input.text.trim().replace(/\s+/g, ' ').slice(0, 80),
        updatedAt: this.now(), turns: [],
      };
      next.conversations.push(chat);
    }
    if (chat.pending) throw Error('companion-turn-unresolved');
    const entry: Operation = {
      operationId: id, conversationId: chat.id, turnId: randomUUID(), phase: 'accepted', status: 'pending', digest,
    };
    chat.pending = id;
    next.operations.push(entry);
    next.revision++;
    this.commit(next);
    this.running.add(id);
    void this.complete(entry, input);
    return receiptView(entry);
  }
  private async complete(entry: Operation, input: TurnInput) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([
        this.respond(input),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('companion-timeout')), 8000).unref(); }),
      ]);
      if (!response || !isText(response.reply) || !response.reply.trim() ||
          (response.emotion !== undefined && !['warm', 'happy', 'curious'].includes(response.emotion))) {
        throw Error('companion-invalid-reply');
      }
      this.finish(entry, input, response);
    } catch {
      try { this.finish(entry, input); } catch { /* The persisted pending receipt reads as unknown. */ }
    } finally {
      clearTimeout(timer);
      this.running.delete(entry.operationId);
    }
  }
  handle(id: string, op: CompanionOperation, params: unknown): unknown {
    if (op === 'backend.v1.describe') return describe(true);
    if (op === 'backend.v1.containers.list') return [{id: containerId, label: '離線碎碎念', kind: 'mock'}];
    if (op === 'backend.v1.conversations.list') return this.state.conversations.map(conversationView)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (op === 'backend.v1.turns.submit') {
      if (!isTurnInput(params)) throw Error('companion-invalid-input');
      return this.submit(id, params);
    }
    if (!isRecord(params)) throw Error('companion-invalid-input');
    if (op === 'backend.v1.events.snapshot') {
      const {after, epoch} = params;
      if (!isIndex(after) || (epoch !== undefined && !isId(epoch))) throw Error('companion-invalid-input');
      const revision = this.state.revision;
      const base = epoch === this.state.epoch && after <= revision ? after : 0;
      const completed = this.state.conversations.flatMap(c => c.turns.filter(t => t.sequence > base)
        .map(turn => ({conversationId: c.id, turn}))).sort((a, b) => a.turn.sequence - b.turn.sequence);
      const page = completed.slice(0, PAGE_SIZE);
      return {epoch: this.state.epoch, revision, cursor: completed.length > PAGE_SIZE ? page.at(-1)!.turn.sequence : revision,
        completed: page};
    }
    if (!isId(params.id)) throw Error('companion-invalid-input');
    if (op === 'backend.v1.operations.get') return this.receipt(params.id);
    const chat = this.conversation(params.id);
    if (op === 'backend.v1.conversations.get') {
      const before = params.before;
      if (before !== undefined && !isIndex(before)) throw Error('companion-invalid-input');
      return {conversation: conversationView(chat), turns: chat.turns.filter(t => before === undefined || t.sequence < before).slice(-PAGE_SIZE)};
    }
    if (op === 'backend.v1.conversations.remove') {
      if (chat.pending) throw Error('companion-turn-pending');
      this.commit({...this.state, revision: this.state.revision + 1,
        conversations: this.state.conversations.filter(c => c.id !== chat.id)});
      return;
    }
    throw Error('companion-invalid-input');
  }
}

export function describe(ready: boolean, code = ready ? 'mock-ready' : 'native-companion-unverified'): CompanionDescription {
  const kind = ready || code === 'companion-store-invalid' ? 'mock' : 'antigravity';
  const available = {supported: kind === 'mock', verification: kind === 'mock' ? 'offline' : 'unverified',
    health: ready ? 'ready' : 'unavailable'} as const;
  return {
    version: COMPANION_VERSION, kind, code,
    capabilities: {
      create: available, send: available, history: available, receipt: available, events: available,
      persona: available, remove: available,
      sync: {supported: false, verification: 'unverified', health: 'unavailable'},
    },
  };
}

export class CompanionRouter {
  private backend?: MockCompanion;
  private unavailableCode?: string;
  constructor(file?: string) {
    if (file) {
      try { this.backend = new MockCompanion(file); }
      catch { this.unavailableCode = 'companion-store-invalid'; }
    }
  }
  handle(id: string, op: CompanionOperation, params: unknown) {
    if (op === 'backend.v1.describe' && !this.backend) return result(id, 'confirmed', 'ok', describe(false, this.unavailableCode));
    if (!this.backend) return result(id, 'failed', this.unavailableCode ?? 'native-companion-unverified');
    try { return result(id, 'confirmed', 'ok', this.backend.handle(id, op, params)); }
    catch (error) {
      const code = (error as Error).message;
      return result(id, 'failed', /^(companion-[a-z-]+|request-id-conflict)$/.test(code) ? code : 'companion-store-unavailable');
    }
  }
}

/** Both other Bridge and live App connection settings are excluded from the mock launch. */
export function mockFile(data: string, env = process.env) {
  if (env.AGY_BRIDGE_COMPANION_MOCK !== '1') return undefined;
  const scope = env.AGY_BRIDGE_PIPE_SCOPE ?? '';
  if (!/^companion-qa-[a-f0-9]{32}$/.test(scope) || !env.AGY_BRIDGE_DATA ||
      path.basename(data) !== 'bridge' || path.basename(path.dirname(data)) !== scope ||
      env.ANTIGRAVITY_LS_ADDRESS || env.AGY_BRIDGE_RPC_URL || env.AGY_BRIDGE_VALIDATE === '1') {
    throw Error('companion-isolation-required');
  }
  return path.join(data, 'companion', 'backend.json');
}

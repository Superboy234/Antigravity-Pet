import {isId, isIndex, isMemoryRuleSnapshot, isRecord, isText,
  type CompanionEventPage, type MemoryRuleSnapshot} from '../../pet/bridge-sdk/companion-contract';
import type {Repository} from './storage';

export interface Memory {
  id: string;
  text: string;
  kind: 'preference' | 'user-statement';
  source: {conversationId: string; turnId: string};
  revision: number;
}
export interface MemoryState {
  version: 1;
  revision?: number;
  ruleSync?: {containerId: string; enabled: boolean; revoking?: true};
  epoch?: string;
  cursor: number;
  entries: Memory[];
  processed: string[];
  forgotten: string[];
  suppressed: string[];
  /** When a suppressed text was last forgotten or replaced. A hash without a time stays suppressed for good. */
  suppressedAt?: Record<string, number>;
}
const RULE_ENTRIES = 16;
const isDigest = (key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);
export const initialMemory = (): MemoryState => ({version: 1, cursor: 0, entries: [], processed: [], forgotten: [], suppressed: []});
function isMemoryText(text: unknown): text is string {
  return isText(text, 240) && !!text.trim();
}
function isMemory(v: unknown): v is Memory {
  return isRecord(v) && isId(v.id) && isMemoryText(v.text) &&
    (v.kind === 'preference' || v.kind === 'user-statement') && isIndex(v.revision) &&
    isRecord(v.source) && isId(v.source.conversationId) && isId(v.source.turnId);
}
export function isMemoryState(v: unknown): v is MemoryState {
  return isRecord(v) && v.version === 1 && (v.revision === undefined || isIndex(v.revision)) &&
    (v.ruleSync === undefined || isRecord(v.ruleSync) && isId(v.ruleSync.containerId) && typeof v.ruleSync.enabled === 'boolean' &&
      (v.ruleSync.revoking === undefined || v.ruleSync.revoking === true)) &&
    (v.epoch === undefined || isId(v.epoch)) && isIndex(v.cursor) &&
    Array.isArray(v.entries) && v.entries.every(isMemory) && new Set(v.entries.map(m => m.id)).size === v.entries.length &&
    Array.isArray(v.processed) && v.processed.every(isId) && Array.isArray(v.forgotten) && v.forgotten.every(isId) &&
    Array.isArray(v.suppressed) && v.suppressed.every(isDigest) &&
    (v.suppressedAt === undefined || isRecord(v.suppressedAt) && Object.entries(v.suppressedAt).every(([key, at]) => isDigest(key) && isIndex(at)));
}

/** Retains explicit first-person preferences and requests to remember. */
function candidate(text: string) {
  const statement = text.trim().match(/^(?:請)?記住[：:]\s*([^\n]{1,200})$/u);
  if (statement) return {text: statement[1].trim(), kind: 'user-statement' as const};
  const preference = text.trim().match(/^我(?:很|最)?(?:喜歡|不喜歡|偏好)[^！？?\n。]{1,200}[。.]?$/u);
  if (preference && !/[嗎吗呢吧][。.…\s]*$/u.test(preference[0])) {
    return {text: preference[0].replace(/[。.]$/u, ''), kind: 'preference' as const};
  }
  return undefined;
}

export interface MemoryIndex {
  lookup(query: string, entries: readonly Readonly<Memory>[]): readonly Readonly<Pick<Memory, 'id' | 'revision'>>[];
}

const normalized = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const preferencePrefix = /^我(?:很|最)?(?:不喜歡|喜歡|偏好)\s*/u;

/** Restores backup-only memories against the current source and deletion history. */
export function restoreMemorySnapshot(current: MemoryState, backup: MemoryState, digest: (text: string) => string): MemoryState {
  const forgotten = new Set([...current.forgotten, ...backup.forgotten]);
  const suppressed = new Set([...current.suppressed, ...backup.suppressed]);
  const suppressedAt = {...current.suppressedAt};
  for (const [key, at] of Object.entries(backup.suppressedAt ?? {})) {
    if (key in suppressedAt) suppressedAt[key] = Math.max(suppressedAt[key], at);
    else if (!current.suppressed.includes(key)) suppressedAt[key] = at;
  }
  // An entry in the backup is newer than the backup's own suppression of its text. Only a later one in the current file removes it.
  const removed = (key: string) => current.suppressed.includes(key) &&
    !((current.suppressedAt?.[key] ?? Infinity) <= (backup.suppressedAt?.[key] ?? -1));
  const entries = current.entries.filter(entry => !forgotten.has(entry.source.turnId));
  const ids = new Set(current.entries.map(entry => entry.id));
  const sources = new Set(current.entries.map(entry => entry.source.turnId));
  const texts = new Set(entries.map(entry => normalized(entry.text)));
  for (const entry of backup.entries) {
    const source = entry.source.turnId;
    const text = normalized(entry.text);
    if (ids.has(entry.id) || sources.has(source) || texts.has(text) || forgotten.has(source) || removed(digest(text))) continue;
    entries.push(entry);
    ids.add(entry.id);
    sources.add(source);
    texts.add(text);
  }
  return {...current, revision:Math.max(current.revision ?? 0, backup.revision ?? 0) + 1,
    entries: structuredClone(entries), forgotten: [...forgotten], suppressed: [...suppressed],
    ...(Object.keys(suppressedAt).length ? {suppressedAt} : {}),
    processed: [...new Set([...current.processed, ...backup.processed])]};
}

function searchTerms(text: string) {
  const terms = new Set<string>();
  const segments = text.match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) ?? [];
  for (const segment of segments) {
    const characters = Array.from(segment);
    if (!/^\p{Script=Han}/u.test(segment) || characters.length === 1) {
      terms.add(segment);
      continue;
    }
    for (let index = 1; index < characters.length; index++) {
      terms.add(characters[index - 1] + characters[index]);
    }
  }
  return terms;
}

const localIndex: MemoryIndex = {
  lookup(query, entries) {
    const words = searchTerms(normalized(query));
    return entries.slice().reverse().map(entry => {
      const subject = normalized(entry.text).replace(preferencePrefix, '');
      const score = [...searchTerms(subject)].filter(word => words.has(word)).length;
      return {entry, score};
    }).filter(match => match.score > 0).sort((a, b) => b.score - a.score).slice(0, 8).map(x => x.entry);
  },
};

export class MemoryService {
  constructor(private store: Repository<MemoryState>, private digest: (text: string) => string, private index = localIndex,
    private clock: () => number = Date.now) {}
  get state() { return this.store.get(); }
  assertCurrent() {
    this.store.assertCurrent();
  }
  // The rule contract holds a bounded list, so the newest memories take precedence.
  ruleEntries() { return this.state.entries.slice(-RULE_ENTRIES); }
  ruleSnapshot(): MemoryRuleSnapshot {
    this.assertCurrent();
    const entries = this.state.ruleSync?.enabled === false ? [] : this.ruleEntries().map(({kind, text}) => ({kind, text}));
    const snapshot = {revision:this.state.revision ?? 0, entries};
    if (!isMemoryRuleSnapshot(snapshot)) throw Error('companion-memory-rule-too-large');
    return snapshot;
  }
  /** The clock keeps a recreated store ahead of the revision that the Bridge wrote for the lost one. */
  enableRuleSync(containerId: string) {
    const {ruleSync, revision = 0} = this.state;
    if (ruleSync && ruleSync.containerId !== containerId) throw Error('請先撤回原工作區的記憶');
    if (ruleSync?.enabled) return;
    this.store.put({...this.state, revision:Math.max(revision+1, this.clock()), ruleSync:{containerId, enabled:true}});
  }
  withdrawRuleSync() {
    const {ruleSync, revision = 0} = this.state;
    if (!ruleSync?.enabled) return;
    this.store.put({...this.state, revision:Math.max(revision+1, this.clock()), ruleSync:{...ruleSync, enabled:false}});
  }
  confirmRuleSync(containerId: string, revision: number) {
    const {ruleSync} = this.state;
    if (!ruleSync || ruleSync.containerId !== containerId || this.state.revision !== revision || ruleSync.enabled && !ruleSync.revoking) return;
    const next = {...this.state};
    if (ruleSync.enabled) next.ruleSync = {containerId, enabled:true};
    else delete next.ruleSync;
    this.store.put(next);
  }
  recall(query: string) {
    this.assertCurrent();
    const entries = this.state.entries;
    if (!entries.length) return [];
    const matches = this.index.lookup(query, structuredClone(entries));
    this.assertCurrent();
    const active = new Map(this.state.entries.map(entry => [entry.id, entry]));
    const recalled = new Map<string, string>();
    for (const match of matches) {
      const entry = active.get(match.id);
      if (!entry || entry.revision !== match.revision || recalled.has(entry.id)) continue;
      recalled.set(entry.id, entry.text);
      if (recalled.size === 8) break;
    }
    return [...recalled.values()];
  }
  consume(page: CompanionEventPage, enabled: boolean, resumeAfter?: number) {
    const prior = this.state;
    if (page.epoch === prior.epoch && page.cursor <= prior.cursor) return;
    const next = structuredClone(prior);
    next.epoch = page.epoch;
    next.cursor = page.cursor;
    const processed = new Set(next.processed);
    for (const {conversationId, turn} of page.completed) {
      if (processed.has(turn.id) || turn.trigger !== 'native' && turn.trigger !== 'text') continue;
      processed.add(turn.id);
      if (!enabled || resumeAfter !== undefined && turn.at <= resumeAfter) continue;
      const learned = candidate(turn.text);
      if (!learned || !isMemoryText(learned.text) || next.forgotten.includes(turn.id) || next.entries.some(entry =>
        entry.id === turn.id || normalized(entry.text) === normalized(learned.text)) ||
        this.isSuppressed(next, learned.text, turn.inputAt ?? turn.at)) continue;
      next.entries.push({...learned, id: turn.id, revision: 1, source: {conversationId, turnId: turn.id}});
    }
    next.processed = [...processed];
    if (next.entries.length !== prior.entries.length) next.revision = (prior.revision ?? 0) + 1;
    this.store.put(next);
  }
  /** Turn ids change with the epoch, so only the time tells a replayed turn from a new request for the same text. */
  private isSuppressed(state: MemoryState, text: string, at: number) {
    const key = this.digest(normalized(text));
    return state.suppressed.includes(key) && at <= (state.suppressedAt?.[key] ?? Infinity);
  }
  private suppress(state: MemoryState, text: string, now: number) {
    const key = this.digest(normalized(text));
    if (!state.suppressed.includes(key)) state.suppressed.push(key);
    state.suppressedAt = {...state.suppressedAt, [key]: Math.max(state.suppressedAt?.[key] ?? 0, now)};
  }
  edit(id: string, text: string, now = this.clock()) {
    const next = structuredClone(this.state);
    const entry = next.entries.find(row => row.id === id);
    if (!entry || !isMemoryText(text)) throw Error('請輸入有效的記憶內容');
    if (normalized(text) !== normalized(entry.text)) this.suppress(next, entry.text, now);
    if (text.trim() !== entry.text && next.ruleSync?.enabled) next.ruleSync.revoking = true;
    entry.text = text.trim();
    entry.revision++;
    next.revision = (next.revision ?? 0) + 1;
    this.store.put(next);
  }
  forget(id: string, now = this.clock()) {
    const next = structuredClone(this.state);
    const entry = next.entries.find(row => row.id === id);
    if (!entry) return;
    const text = normalized(entry.text);
    next.entries = next.entries.filter(row => {
      if (normalized(row.text) !== text) return true;
      next.forgotten.push(row.source.turnId);
      return false;
    });
    this.suppress(next, text, now);
    if (next.ruleSync?.enabled) next.ruleSync.revoking = true;
    next.revision = (next.revision ?? 0) + 1;
    this.store.put(next);
  }
}

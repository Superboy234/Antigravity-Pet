import {
  BackendError, companionCan, companionPrompts, isEventPage, isId, isIndex, isRecord, isText, isTone, PAGE_SIZE,
  type CompanionBackend, type CompanionContainer, type CompanionConversation, type CompanionDescription,
  type CompanionReceipt, type CompanionTurn, type PersonaTone, type TurnInput, type WrittenPersona, type WrittenWorkspaceRule,
} from '../../pet/bridge-sdk/companion-contract';
import type {MemoryService} from './memory';
import type {Repository} from './storage';

export interface CompanionSettings {
  enabled: boolean;
  proactive: boolean;
  autoMemory: boolean;
  tone: PersonaTone;
  instructions: string;
  revision: number;
  interval: number;
  dailyLimit: number;
  quietFrom: number;
  quietTo: number;
}
interface Pending {id: string; revision: number; trigger: TurnInput['trigger']; unknown: boolean; turnId?: string}
interface TurnRequest {target: TurnInput['target']; text: string; trigger: TurnInput['trigger']; persona: TurnInput['persona']; draftRevision: number}
interface Slot {id: string; conversationId?: string; draft: string; revision: number; pending?: Pending; replyFailed?: true}
export interface CompanionState {
  version: 1;
  settings: CompanionSettings;
  memoryResumeAfter?: number;
  slots: Slot[];
  selected?: string;
  schedule: {day: string; count: number; last: number};
}
const defaults: CompanionSettings = {
  enabled: false, proactive: false, autoMemory: true, tone: 'warm', instructions: '', revision: 1,
  interval: 30, dailyLimit: 6, quietFrom: 23 * 60, quietTo: 9 * 60,
};
export const initialCompanion = (): CompanionState => ({
  version: 1, settings: {...defaults}, slots: [], schedule: {day: '', count: 0, last: 0},
});
const DRAFT_DELAY = 1000;
// The Bridge keeps returning 'accepted' when it cannot recover an operation.
const ACCEPTED_LIMIT = 10 * 60000;
function between(v: unknown, min: number, max: number): v is number { return isIndex(v) && v >= min && v <= max; }
function anyConversationBusy(conversations: readonly CompanionConversation[]) {
  return conversations.some(row => row.pending || row.busy);
}
function validSettings(v: unknown): v is CompanionSettings {
  return isRecord(v) && typeof v.enabled === 'boolean' && typeof v.proactive === 'boolean' &&
    typeof v.autoMemory === 'boolean' && isTone(v.tone) && isText(v.instructions, 2000) && isIndex(v.revision) &&
    between(v.interval, 30, 1440) && between(v.dailyLimit, 1, 6) && between(v.quietFrom, 0, 1439) && between(v.quietTo, 0, 1439);
}
function validSlot(v: unknown): v is Slot {
  return isRecord(v) && isId(v.id) && (v.conversationId === undefined || isId(v.conversationId)) &&
    isText(v.draft) && isIndex(v.revision) && (v.replyFailed === undefined || v.replyFailed === true) &&
    (v.pending === undefined || isRecord(v.pending) &&
      isId(v.pending.id) && isIndex(v.pending.revision) && typeof v.pending.unknown === 'boolean' &&
      (v.pending.turnId === undefined || isId(v.pending.turnId) && v.conversationId !== undefined) &&
      (v.pending.trigger === 'text' || v.pending.trigger === 'touch' || v.pending.trigger === 'proactive'));
}
export function isCompanionState(v: unknown): v is CompanionState {
  return isRecord(v) && v.version === 1 && validSettings(v.settings) &&
    (v.memoryResumeAfter === undefined || isIndex(v.memoryResumeAfter)) &&
    Array.isArray(v.slots) && v.slots.every(validSlot) && new Set(v.slots.map(s => s.id)).size === v.slots.length &&
    new Set(v.slots.flatMap(s => s.conversationId ? [s.conversationId] : [])).size === v.slots.filter(s => s.conversationId).length &&
    (v.selected === undefined || v.slots.some(s => s.id === v.selected)) && isRecord(v.schedule) &&
    isText(v.schedule.day, 10) && isIndex(v.schedule.count) && isIndex(v.schedule.last);
}

/** Proof that the Bridge refused a submit before it saved or dispatched anything. */
export interface RejectedSubmission {operationId: string; rejectedBeforeDispatch: true; code: string}
export type CompanionTransport = Omit<CompanionBackend, 'receipt'> & {
  receipt(id: string): Promise<CompanionReceipt | RejectedSubmission | undefined>;
};
export interface IdleContext {visible: boolean; blocked: boolean; editing: boolean}
export interface CompanionView {
  settings: CompanionSettings;
  backend?: CompanionDescription;
  personaWritten?: WrittenPersona;
  memoryRule?: {enabled: boolean; canEnable: boolean; status: 'off' | 'pending' | 'written' | 'withdrawal-pending'; error?: string;
    synced?: number};
  error?: string;
  selected?: string;
  draft: string;
  pending?: 'sending' | 'unknown';
  replyFailed?: true;
  sendRejection?: string;
  conversationBusy: boolean;
  canSend: boolean;
  /** Set when the user has to act before any chat can send. */
  sendBlocked?: 'persona-not-written';
  canRemove: boolean;
  unavailable?: true;
  conversations: Array<{slot: string; title: string}>;
  turns: CompanionTurn[];
  hasOlder: boolean;
  memories: MemoryService['state']['entries'];
}

export class CompanionCore {
  private lastInteraction: number;
  private lastTouch = -Infinity;
  private proactiveSuspended = false;
  private backend?: CompanionDescription;
  private personaWritten?: WrittenPersona;
  private personaPending?: Promise<WrittenPersona>;
  private personaWrites = 0;
  private memoryRuleWritten?: WrittenWorkspaceRule;
  private memoryRuleError?: string;
  private containers: CompanionContainer[] = [];
  private conversations: CompanionConversation[] = [];
  private conversationsCurrent = false;
  private missing = new Set<string>();
  private failedCreations = new Set<string>();
  private loadedTurns: CompanionTurn[] = [];
  private loadedSlot?: string;
  private historyRequest = 0;
  private historySync = false;
  private loading?: Promise<void>;
  private queue = Promise.resolve();
  private queued = 0;
  private waiting = new Set<string>();
  private accepted = new Map<string, number>();
  private sending = new Set<string>();
  private liveOperations = new Set<string>();
  private liveReplies = new Set<string>();
  private sendRejections = new Map<string, string>();
  private removing = new Set<string>();
  private disposed = false;
  private caughtUp = false;
  private more = false;
  private error?: string;
  private errorStale = false;
  private published?: string;
  private unsaved?: CompanionState;
  private draftTimer?: NodeJS.Timeout;

  constructor(private store: Repository<CompanionState>, private memory: MemoryService,
    private transport: CompanionTransport, private clock: () => number, private id: () => string,
    private notify: () => void, private reaction: (turn: CompanionTurn) => void) {
    this.lastInteraction = clock();
  }
  private get state() { return this.unsaved ?? this.store.get(); }
  get settings() { return this.state.settings; }
  get hasPendingOperation() { return this.waiting.size > 0 || this.state.slots.some(row => row.pending !== undefined); }
  get hasPendingMemoryRule() { return !!this.memory.state.ruleSync && !this.memoryRuleCurrent(); }
  private memoryRuleContainer() {
    if (this.backend?.kind === 'antigravity' && companionCan(this.backend, 'memoryRule') &&
        this.transport.memoryRuleStatus && this.transport.applyMemoryRule && this.containers.length === 1 &&
        this.containers[0].kind === 'antigravity') return this.containers[0];
  }
  private memoryRuleCurrent() {
    const {ruleSync, revision = 0} = this.memory.state;
    return !!ruleSync?.enabled && ruleSync.containerId === this.memoryRuleContainer()?.id &&
      this.memoryRuleWritten?.containerId === ruleSync.containerId && this.memoryRuleWritten.revision === revision;
  }
  private memoryRuleView(): CompanionView['memoryRule'] {
    const {ruleSync} = this.memory.state;
    const container = this.memoryRuleContainer();
    const canEnable = !!container && (!ruleSync || ruleSync.containerId === container.id);
    if (!ruleSync && !canEnable) return;
    let status: NonNullable<CompanionView['memoryRule']>['status'] = 'off';
    if (ruleSync) status = this.memoryRuleCurrent() ? 'written' :
      ruleSync.enabled && !ruleSync.revoking ? 'pending' : 'withdrawal-pending';
    return {enabled:ruleSync?.enabled === true, canEnable, status, error:this.memoryRuleError,
      ...(ruleSync?.enabled ? {synced:this.memory.ruleEntries().length} : {})};
  }
  private selected() { return this.state.slots.find(slot => slot.id === this.state.selected); }
  private conversationBusy(slot: Slot) {
    const conversation = this.conversations.find(row => row.id === slot.conversationId);
    return !!(conversation?.pending || conversation?.busy);
  }
  private canSendAutomatic() {
    return this.backend?.kind === 'mock' || companionCan(this.backend, 'automaticTurns');
  }
  private nativePersona() {
    return this.backend?.kind === 'antigravity' && this.backend.capabilities.persona.supported;
  }
  private canSend(slot: Slot) {
    return !this.removing.has(slot.id) && (!this.nativePersona() || this.personaWritten?.revision === this.settings.revision) &&
      (this.backend?.kind !== 'antigravity' || !this.hasPendingMemoryRule) &&
      companionCan(this.backend, 'send') && companionCan(this.backend, 'receipt') && (slot.conversationId ?
      this.conversationsCurrent && this.conversations.some(row => row.id === slot.conversationId && !row.unavailable) :
      companionCan(this.backend, 'create') && this.containers.length > 0);
  }
  private markUnsynced() {
    this.conversationsCurrent = false;
    this.caughtUp = false;
  }
  // Only a list requested after the slot was bound can show that its native chat is gone.
  private orphaned(slot: Slot) {
    return this.backend?.kind === 'antigravity' && this.conversationsCurrent &&
      slot.conversationId !== undefined && this.missing.has(slot.conversationId);
  }
  private canRemove(slot: Slot) {
    return !slot.pending && !this.waiting.has(slot.id) && !this.removing.has(slot.id) &&
      (!slot.conversationId || companionCan(this.backend, 'remove') || this.orphaned(slot));
  }
  private changed() {
    this.published = JSON.stringify(this.project());
    this.notify();
  }
  // A running sync publishes its final state once.
  private publish() {
    if (!this.loading && JSON.stringify(this.project()) !== this.published) this.changed();
  }
  private update(change: (draft: CompanionState) => void) {
    const next = structuredClone(this.state);
    change(next);
    this.commit(next);
  }
  private commit(next: CompanionState) {
    this.store.put(next);
    this.unsaved = undefined;
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
  }
  private scheduleDraft() {
    this.draftTimer ??= setTimeout(() => this.saveDraft(), DRAFT_DELAY).unref();
  }
  saveDraft() {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    if (!this.unsaved) return;
    try { this.commit(this.unsaved); }
    catch (error) {
      if (this.disposed) return;
      this.scheduleDraft();
      this.report(error);
    }
  }
  // The native adapter admits one operation at a time. Direct work takes turns and holds back new polls.
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    this.queued++;
    const run = this.queue.then(async () => {
      try {
        while (this.loading) await Promise.allSettled([this.loading]);
        return await work();
      } finally { this.queued--; }
    });
    this.queue = run.then(() => {}, () => {});
    return run;
  }
  private slot(id: string) {
    const slot = this.state.slots.find(row => row.id === id);
    if (!slot) throw Error('找不到對話');
    return slot;
  }
  private pendingView(slot: Slot): CompanionView['pending'] {
    const {pending} = slot;
    if (!pending) return this.waiting.has(slot.id) ? 'sending' : undefined;
    if (!pending.unknown && this.sending.has(pending.id)) return 'sending';
    if (!companionCan(this.backend, 'receipt')) return 'unknown';
    const accepted = this.accepted.get(pending.id);
    return !pending.unknown || accepted !== undefined && this.clock() - accepted < ACCEPTED_LIMIT ? 'sending' : 'unknown';
  }
  view(): CompanionView {
    const view = this.project();
    this.published = JSON.stringify(view);
    return view;
  }
  private project(): CompanionView {
    const slot = this.selected();
    const pending = slot && this.pendingView(slot);
    return {
      settings: this.settings, backend: this.backend, error: this.error, selected: slot?.id, draft: slot?.draft ?? '',
      personaWritten: this.personaWritten?.revision === this.settings.revision ? this.personaWritten : undefined,
      memoryRule: this.memoryRuleView(),
      pending,
      replyFailed: slot?.replyFailed,
      sendRejection: slot && this.sendRejections.get(slot.id),
      conversationBusy: !!slot && !pending && this.conversationBusy(slot),
      canSend: !!slot && this.canSend(slot) && !pending && !this.conversationBusy(slot),
      // Same conditions as applyPersona(), so the user can always follow the hint.
      sendBlocked: this.nativePersona() && companionCan(this.backend, 'persona') && this.containers.length === 1 &&
        this.personaWritten?.revision !== this.settings.revision ? 'persona-not-written' : undefined,
      canRemove: !!slot && this.canRemove(slot),
      ...(slot && this.orphaned(slot) ? {unavailable: true} : {}),
      conversations: this.state.slots.slice().reverse().map(row => ({
        slot: row.id, title: this.conversations.find(c => c.id === row.conversationId)?.title ??
          (this.orphaned(row) ? '已儲存對話（已無法使用）' : row.conversationId ? '已儲存對話' : '新對話'),
      })),
      turns: this.loadedSlot === slot?.id ? this.loadedTurns : [], hasOlder: this.loadedSlot === slot?.id && this.more,
      memories: this.memory.state.entries,
    };
  }
  configure(raw: unknown) {
    if (!isRecord(raw)) throw Error('無效的陪伴設定');
    const changes = Object.fromEntries(Object.entries(raw).filter(([key]) => Object.hasOwn(defaults, key) && key !== 'revision'));
    const next = {...this.settings, ...changes};
    if (!validSettings(next)) throw Error('請檢查陪伴設定');
    if (next.tone !== this.settings.tone || next.instructions !== this.settings.instructions) next.revision++;
    const resumedAt = next.autoMemory && !this.settings.autoMemory ? this.clock() : undefined;
    this.update(state => {
      state.settings = next;
      if (resumedAt !== undefined) state.memoryResumeAfter = resumedAt;
    });
    this.interact();
    this.changed();
  }
  async applyPersona() {
    if (this.backend?.kind !== 'antigravity' || !companionCan(this.backend, 'persona') || !this.transport.applyPersona ||
        this.containers.length !== 1) throw Error('原生角色規則尚不可用');
    const {tone, instructions} = this.settings;
    let {revision} = this.settings;
    const containerId = this.containers[0].id;
    if (this.personaPending) throw Error('正在寫入角色規則');
    this.personaWrites++;
    const pending = this.exclusive(async () => {
      if (this.disposed || this.containers.length !== 1 || this.containers[0].id !== containerId ||
          this.settings.revision !== revision || !companionCan(this.backend, 'persona')) {
        throw Error('角色設定或工作區已變更，請重新確認');
      }
      let written: WrittenPersona;
      try { written = await this.transport.applyPersona!(containerId, {tone, instructions, revision}); }
      catch (error) {
        if (!(error instanceof BackendError) || error.code !== 'companion-persona-version-conflict' ||
            this.disposed || this.settings.revision !== revision) throw error;
        // Recreated settings count from 1 again while the Bridge still has a higher revision. The user asked for this write.
        revision = Math.max(revision + 1, this.clock());
        this.update(state => { state.settings.revision = revision; });
        written = await this.transport.applyPersona!(containerId, {tone, instructions, revision});
      }
      if (!this.disposed && this.containers[0]?.id === containerId && this.settings.revision === revision &&
          companionCan(this.backend, 'persona')) this.personaWritten = written;
      return written;
    });
    this.personaPending = pending;
    try {
      await pending;
    } finally {
      this.personaPending = undefined;
      this.changed();
    }
  }
  async configureMemoryRule(enabled: boolean) {
    if (enabled) {
      const container = this.memoryRuleContainer();
      if (!container) throw Error('原生記憶同步尚不可用');
      this.memory.enableRuleSync(container.id);
    } else this.memory.withdrawRuleSync();
    this.memoryRuleError = undefined;
    this.changed();
    await this.refresh();
  }
  private async syncMemoryRule() {
    const {ruleSync} = this.memory.state;
    if (!ruleSync || this.memoryRuleContainer()?.id !== ruleSync.containerId) {
      this.memoryRuleWritten = undefined;
      return;
    }
    const {containerId, enabled} = ruleSync;
    const isCurrent = (revision: number) => !this.disposed && this.memory.state.ruleSync === ruleSync &&
      this.memory.state.revision === revision;
    try {
      const snapshot = this.memory.ruleSnapshot();
      const previous = await this.transport.memoryRuleStatus!(containerId, snapshot);
      if (!isCurrent(snapshot.revision)) return;
      const written = previous ?? await this.transport.applyMemoryRule!(containerId, snapshot);
      if (!isCurrent(snapshot.revision)) return;
      if (written.containerId !== containerId || written.revision !== snapshot.revision) throw new BackendError('companion-response-invalid');
      this.memory.assertCurrent();
      this.memory.confirmRuleSync(containerId, snapshot.revision);
      this.memoryRuleError = undefined;
      this.memoryRuleWritten = enabled ? written : undefined;
    } catch (error) {
      if (this.disposed || this.memory.state.ruleSync !== ruleSync) return;
      this.memoryRuleWritten = undefined;
      this.memoryRuleError = error instanceof BackendError || error instanceof Error && error.message === 'companion-memory-rule-too-large'
        ? error.message : undefined;
    }
  }
  private async syncPersona() {
    const container = this.containers.length === 1 ? this.containers[0] : undefined;
    if (!container || this.backend?.kind !== 'antigravity' || !companionCan(this.backend, 'persona')) {
      this.personaWritten = undefined;
      return;
    }
    if (this.personaWritten?.containerId !== container.id) this.personaWritten = undefined;
    const status = this.backend.capabilities.personaStatus;
    if (!status || this.personaPending) return;
    if (!companionCan(this.backend, 'personaStatus') || !this.transport.personaStatus) {
      this.personaWritten = undefined;
      return;
    }
    const {tone, instructions, revision} = this.settings;
    const writes = this.personaWrites;
    try {
      const written = await this.transport.personaStatus(container.id, {tone, instructions, revision});
      if (!this.disposed && this.settings.revision === revision && writes === this.personaWrites) this.personaWritten = written;
    } catch (error) {
      if (!this.disposed && this.settings.revision === revision && writes === this.personaWrites) {
        this.personaWritten = undefined;
        this.report(error);
      }
    }
  }
  interact() { this.lastInteraction = this.clock(); }
  newChat() {
    const id = this.id();
    this.update(state => {
      state.slots.push({id, draft: '', revision: 0});
      state.selected = id;
    });
    this.interact();
    this.changed();
    return id;
  }
  async select(id: string) {
    this.slot(id);
    this.update(state => { state.selected = id; });
    this.interact();
    this.changed();
    await this.loadHistory();
  }
  draft(id: string, text: string) {
    if (!isText(text)) throw Error('輸入文字過長');
    if (this.slot(id).draft === text) return;
    this.store.assertCurrent();
    const {state} = this;
    this.unsaved = {...state, slots: state.slots.map(row => row.id === id ? {...row, draft: text, revision: row.revision + 1} : row)};
    this.scheduleDraft();
    this.interact();
    if (this.sendRejections.delete(id)) this.changed();
  }
  async loadHistory(older = false) {
    const selected = this.selected();
    const read = () => this.readHistory(older);
    // An older page always takes its turn, because a newest page read by a poll would cancel it.
    const loaded = selected?.conversationId && (older || this.backend?.kind === 'antigravity') ?
      await this.exclusive(async () => this.disposed || this.selected()?.id !== selected.id || read()) : await read();
    if (!older && !loaded) this.historySync = true;
  }
  private async readHistory(older: boolean): Promise<boolean> {
    const slot = this.selected();
    const request = ++this.historyRequest;
    if (!slot?.conversationId) {
      this.loadedSlot = slot?.id;
      this.loadedTurns = [];
      this.more = false;
      this.publish();
      return true;
    }
    if (this.orphaned(slot)) {
      if (this.loadedSlot !== slot.id) this.loadedTurns = [];
      this.loadedSlot = slot.id;
      this.more = false;
      this.publish();
      return true;
    }
    if (!companionCan(this.backend, 'history')) return false;
    const before = older && this.loadedSlot === slot.id ? this.loadedTurns[0]?.sequence : undefined;
    try {
      const view = await this.transport.history(slot.conversationId, before);
      if (this.disposed || request !== this.historyRequest || this.selected()?.id !== slot.id) return false;
      if (view.conversation.id !== slot.conversationId || new Set(view.turns.map(turn => turn.id)).size !== view.turns.length ||
          view.turns.some((turn, index) => (before !== undefined && turn.sequence >= before) ||
            (index > 0 && view.turns[index - 1].sequence >= turn.sequence))) {
        throw new BackendError('companion-history-invalid');
      }
      const loaded = this.loadedSlot === slot.id ? this.loadedTurns : [];
      const loadedIds = new Set(loaded.map(turn => turn.id));
      // An unanchored page may have skipped turns during an outage. Page back
      // from the new tail so the older-page cursor can reach every missed turn.
      const existing = before !== undefined || view.turns.some(turn => loadedIds.has(turn.id)) ? loaded : [];
      const merged = new Map([...existing, ...view.turns].map(turn => [turn.id, turn]));
      this.loadedSlot = slot.id;
      this.loadedTurns = [...merged.values()].sort((a, b) => a.sequence - b.sequence);
      if (before !== undefined || !existing.length) this.more = view.turns.length === PAGE_SIZE;
      this.publish();
      return true;
    } catch (error) {
      if (!this.disposed && request === this.historyRequest && this.selected()?.id === slot.id) {
        // The Bridge already isolates a chat it lists as unavailable, so the other chats stay in sync.
        const isolated = this.conversations.some(row => row.id === slot.conversationId && row.unavailable);
        if (this.backend?.kind === 'antigravity' && !isolated) this.markUnsynced();
        this.report(error);
      }
      return false;
    }
  }
  private applyReceipt(id: string, receipt: CompanionReceipt | undefined, unknown: boolean,
    restoreSchedule?: CompanionState['schedule']) {
    const row = this.state.slots.find(slot => slot.id === id);
    const pending = row?.pending;
    if (!row || !pending) return;
    const mismatch = receipt !== undefined && (receipt.operationId !== pending.id ||
      row.conversationId !== undefined && row.conversationId !== receipt.conversationId ||
      pending.turnId !== undefined && pending.turnId !== receipt.turnId ||
      this.state.slots.some(slot => slot.id !== id && slot.conversationId === receipt.conversationId));
    const result = mismatch ? undefined : receipt;
    const unresolved = unknown || mismatch || pending.unknown && result?.status === 'pending';
    const finished = result?.status === 'confirmed' || result?.status === 'failed' || !result && !unresolved;
    // Native receipts stay 'unknown' until the reply is projected, even after the send was accepted.
    if (result?.status !== 'unknown' || result.phase !== 'accepted') this.accepted.delete(pending.id);
    else if (!this.accepted.has(pending.id)) this.accepted.set(pending.id, this.clock());
    if (!finished && pending.unknown === unresolved &&
        (!result || row.conversationId === result.conversationId && pending.turnId === result.turnId)) return;
    this.update(state => {
      const slot = state.slots.find(candidate => candidate.id === id)!;
      if (result) slot.conversationId = result.conversationId;
      if (finished) {
        if (result?.status === 'failed' && pending.trigger === 'text') slot.replyFailed = true;
        if (result?.status === 'confirmed' && pending.trigger === 'text' && slot.revision === pending.revision) {
          slot.draft = '';
          slot.revision++;
        }
        slot.pending = undefined;
        if (restoreSchedule) state.schedule = restoreSchedule;
      } else {
        slot.pending!.unknown = unresolved;
        if (result) slot.pending!.turnId = result.turnId;
      }
    });
    if (result?.status === 'failed' && result.candidateNativeCid) this.failedCreations.add(result.conversationId);
    if (finished) {
      if (this.liveOperations.delete(pending.id) && result?.status === 'confirmed') this.liveReplies.add(result.turnId);
      this.interact();
    }
    if (pending.trigger === 'text' && result?.status === 'confirmed' && this.selected()?.id === id) {
      this.historySync = true;
    }
  }
  private report(error: unknown) {
    this.error = error instanceof BackendError ? error.code : 'companion-storage-unavailable';
    this.errorStale = false;
    this.publish();
  }
  refresh() {
    if (this.disposed) return Promise.resolve();
    if (this.loading) return this.loading;
    // Avoid starting another Bridge read while its single writer applies a rule.
    if (this.personaPending) return this.personaPending.then(() => undefined, () => undefined);
    // sendTurn refreshes after submission.
    if (this.queued) return Promise.resolve();
    return this.loading = this.sync().finally(() => {
      this.loading = undefined;
      if (!this.disposed) this.publish();
    });
  }
  private async sync() {
    try {
      this.backend = await this.transport.describe();
    } catch (error) {
      this.backend = undefined;
      this.personaWritten = undefined;
      this.memoryRuleWritten = undefined;
      this.containers = [];
      this.markUnsynced();
      if (!this.disposed) this.report(error);
      return;
    }
    if (this.disposed) return;
    this.errorStale = true;
    if (companionCan(this.backend, 'create') || this.backend?.kind === 'antigravity' &&
        (companionCan(this.backend, 'persona') || companionCan(this.backend, 'memoryRule'))) {
      try { this.containers = await this.transport.containers(); }
      catch (error) { this.containers = []; if (!this.disposed) this.report(error); }
    } else this.containers = [];
    if (this.disposed) return;
    await this.syncPersona();
    if (this.disposed) return;
    if (companionCan(this.backend, 'history')) {
      try { await this.syncConversations(); }
      catch (error) { this.markUnsynced(); if (!this.disposed) this.report(error); }
    } else this.conversationsCurrent = false;
    if (companionCan(this.backend, 'receipt')) await this.syncReceipts();
    if (this.disposed) return;
    if (this.conversationsCurrent) {
      try { this.adoptConversations(); }
      catch (error) { this.report(error); }
    }
    const native = this.backend?.kind === 'antigravity';
    if (companionCan(this.backend, 'events') && (!native || companionCan(this.backend, 'sync') && this.conversationsCurrent)) {
      try { await this.syncEvents(); }
      catch (error) {
        if (native) this.markUnsynced();
        else this.caughtUp = false;
        if (!this.disposed) this.report(error);
      }
    } else this.caughtUp = false;
    if (this.disposed) return;
    await this.syncMemoryRule();
    if (this.disposed) return;
    if (this.historySync) this.historySync = !await this.readHistory(false);
    if (this.errorStale) this.error = undefined;
  }
  private async syncConversations() {
    if (this.disposed) return;
    const bound = this.state.slots.flatMap(row => row.conversationId ? [row.conversationId] : []);
    const conversations = await this.transport.list();
    if (this.disposed) return;
    if (anyConversationBusy(this.conversations) && !anyConversationBusy(conversations)) this.interact();
    this.historySync ||= JSON.stringify(this.conversations) !== JSON.stringify(conversations);
    this.conversations = conversations;
    const listed = new Set(conversations.map(row => row.id));
    this.missing = new Set(bound.filter(id => !listed.has(id)));
    this.releaseFailedCreations(bound);
    this.conversationsCurrent = true;
  }
  // Reading a receipt can still bind its chat, so only a list requested afterwards shows that a failed creation left none.
  private releaseFailedCreations(bound: string[]) {
    const settled = bound.filter(id => this.failedCreations.has(id));
    const abandoned = new Set(settled.filter(id => this.missing.has(id)));
    if (abandoned.size) this.update(state => {
      for (const slot of state.slots) if (slot.conversationId && abandoned.has(slot.conversationId)) delete slot.conversationId;
    });
    for (const id of settled) this.failedCreations.delete(id);
  }
  private async syncReceipts() {
    for (const slot of this.state.slots) {
      if (this.disposed) return;
      const pending = slot.pending;
      if (!pending || this.sending.has(pending.id)) continue;
      try {
        const receipt = await this.transport.receipt(pending.id);
        if (this.disposed) return;
        const row = this.state.slots.find(row => row.id === slot.id);
        if (row?.pending?.id !== pending.id) continue;
        if (receipt && 'rejectedBeforeDispatch' in receipt) {
          // An earlier receipt contradicts the rejection, so that operation stays unresolved.
          const released = receipt.operationId === pending.id && row.pending.turnId === undefined;
          this.applyReceipt(slot.id, undefined, !released);
          if (released && pending.trigger === 'text' && row.revision === pending.revision) this.sendRejections.set(slot.id, receipt.code);
        } else this.applyReceipt(slot.id, receipt, !receipt || receipt.status === 'unknown');
      } catch (error) {
        if (this.disposed) return;
        if (this.state.slots.find(row => row.id === slot.id)?.pending?.id === pending.id) {
          this.applyReceipt(slot.id, undefined, true);
        }
        this.report(error);
      }
    }
  }
  private adoptConversations() {
    const known = new Set(this.state.slots.map(row => row.conversationId));
    const missing = this.conversations.filter(c => !known.has(c.id));
    if (missing.length && !this.state.slots.some(row => row.pending && !row.conversationId)) this.update(state => {
      for (const c of missing) state.slots.unshift({id: this.id(), conversationId: c.id, draft: '', revision: 0});
    });
  }
  private async syncEvents() {
    if (this.disposed) return;
    const {cursor, epoch} = this.memory.state;
    const page = await this.transport.events(cursor, epoch);
    if (this.disposed) return;
    if (!isEventPage(page) || page.epoch === epoch &&
        (page.cursor < cursor || (page.completed[0]?.turn.sequence ?? Infinity) <= cursor)) {
      throw new BackendError('companion-event-gap');
    }
    const native = this.backend?.kind === 'antigravity';
    if (native) {
      // Native revisions count projected turns. The mock also advances for edits and deletions.
      const base = page.epoch === epoch ? cursor : 0;
      if (page.cursor !== base + page.completed.length ||
          page.completed.some(({turn}, index) => turn.sequence !== base + index + 1)) {
        throw new BackendError('companion-event-gap');
      }
      const bound = new Set(this.conversations.filter(row => row.nativeCid).map(row => row.id));
      if (page.completed.some(row => !bound.has(row.conversationId))) throw new BackendError('companion-event-unbound');
    }
    const {ruleSync} = this.memory.state;
    const learnsFromScope = !ruleSync || native && page.completed.every(({conversationId}) =>
      this.conversations.some(row => row.id === conversationId && row.containerId === ruleSync.containerId));
    this.memory.consume(page, this.settings.autoMemory && learnsFromScope, this.state.memoryResumeAfter);
    const wasCaughtUp = this.caughtUp && page.epoch === epoch;
    this.caughtUp = page.cursor === page.revision;
    if (this.caughtUp && !wasCaughtUp) this.interact();
    const now = this.clock();
    for (const {turn} of page.completed) {
      if ((turn.trigger === 'text' || turn.trigger === 'native') && turn.at <= now) {
        this.lastInteraction = Math.max(this.lastInteraction, turn.at);
      }
    }
    const active = this.selected()?.conversationId;
    const latest = page.completed.slice().reverse().find(item => {
      const age = now - item.turn.at;
      // A fresh reply to an operation started in this process can arrive after a history gap.
      return (wasCaughtUp || this.liveReplies.has(item.turn.id)) && item.conversationId === active && age >= 0 && age < 10000;
    });
    for (const {turn} of page.completed) this.liveReplies.delete(turn.id);
    if (this.caughtUp) this.liveReplies.clear();
    if (latest) this.reaction(latest.turn);
    this.historySync ||= page.completed.length > 0;
  }
  send(id: string) { return this.sendTurn(id, 'text'); }
  private turnTarget(slot: Slot): TurnInput['target'] {
    const target = slot.conversationId ? {conversationId: slot.conversationId} : this.containers[0] && {containerId: this.containers[0].id};
    if (!target || !this.canSend(slot)) throw Error('目前無法傳送，草稿已保留');
    if (this.conversationBusy(slot)) throw Error('對話正在處理上一筆訊息');
    return target;
  }
  private async sendTurn(id: string, trigger: TurnInput['trigger'], automaticText?: string,
    schedule?: CompanionState['schedule']) {
    if (this.disposed) return;
    const row = this.slot(id);
    const text = (trigger === 'text' ? row.draft : automaticText ?? '').trim();
    if (!text || row.pending || this.waiting.has(id)) return;
    if (trigger !== 'text' && (!row.conversationId || !this.canSendAutomatic())) return;
    const target = this.turnTarget(row);
    const {tone, revision} = this.settings;
    // Native instructions only take effect through the workspace rule. Without one, the Bridge refuses them.
    const instructions = this.nativePersona() || this.backend?.kind !== 'antigravity' ? this.settings.instructions : '';
    const turn: TurnRequest = {target, text, trigger, persona: {tone, instructions, revision}, draftRevision: row.revision};
    if (this.backend?.kind === 'antigravity') await this.dispatchInTurn(id, turn, schedule);
    else await this.dispatch(id, turn, schedule);
    await this.refresh();
  }
  private async dispatchInTurn(id: string, turn: TurnRequest, schedule?: CompanionState['schedule']) {
    const automatic = turn.trigger !== 'text';
    const overlaps = !!this.loading || !!this.personaPending || this.queued > 0;
    this.waiting.add(id);
    try {
      const sent = this.exclusive(async () => {
        if (this.disposed) return;
        const code = this.sendBlocked(id, turn);
        this.waiting.delete(id);
        if (!code) return this.dispatch(id, turn, schedule);
        if (automatic) return;
        this.sendRejections.set(id, code);
        this.changed();
      });
      if (overlaps && !automatic) this.changed();
      await sent;
    } finally {
      this.waiting.delete(id);
      if (!this.disposed) this.publish();
    }
  }
  // Nothing has been dispatched yet, so a state that changed while waiting cancels the send.
  private sendBlocked(id: string, {target, trigger, persona, draftRevision}: TurnRequest) {
    const row = this.state.slots.find(slot => slot.id === id);
    if (!row) return 'companion-conversation-missing';
    if (row.pending || this.conversationBusy(row) || trigger !== 'text' && row.revision !== draftRevision) return 'companion-turn-unresolved';
    if (this.settings.revision !== persona.revision) return 'companion-persona-not-written';
    if (this.hasPendingMemoryRule) return 'companion-memory-rule-not-written';
    if ('containerId' in target ? !!row.conversationId || this.containers[0]?.id !== target.containerId :
      row.conversationId !== target.conversationId) return 'companion-native-scope-mismatch';
    if (!this.canSend(row) || trigger !== 'text' && !this.canSendAutomatic()) return 'companion-native-state-unavailable';
  }
  private async dispatch(id: string, {target, text, trigger, persona, draftRevision}: TurnRequest, schedule?: CompanionState['schedule']) {
    const operationId = this.id();
    let memories: string[] = [];
    const memoryRuleRevision = this.memoryRuleCurrent() ? this.memoryRuleWritten?.revision : undefined;
    if (this.backend?.kind === 'antigravity' && (memoryRuleRevision !== undefined || !companionCan(this.backend, 'memoryContext'))) {
      this.memory.assertCurrent();
    } else {
      memories = this.memory.recall(text);
    }
    const input: TurnInput = {target, text, trigger, persona, memories,
      ...(memoryRuleRevision === undefined ? {} : {memoryRuleRevision})};
    const previousSchedule = this.state.schedule;
    this.update(state => {
      const slot = state.slots.find(slot => slot.id === id)!;
      if (trigger === 'text') delete slot.replyFailed;
      slot.pending = {id: operationId, trigger, revision: draftRevision, unknown: false};
      if (schedule) state.schedule = schedule;
    });
    this.error = undefined;
    if (trigger === 'text') this.sendRejections.delete(id);
    this.sending.add(operationId);
    this.liveOperations.add(operationId);
    if (trigger === 'text') this.interact();
    this.changed();
    try {
      const receipt = await this.transport.submit(operationId, input);
      if (!this.disposed) this.applyReceipt(id, receipt, receipt.status === 'unknown');
    } catch (error) {
      if (!this.disposed) {
        const unknown = !(error instanceof BackendError) || error.indeterminate;
        const restoreSchedule = schedule && !unknown ? previousSchedule : undefined;
        this.applyReceipt(id, undefined, unknown, restoreSchedule);
        if (this.backend?.kind === 'antigravity' && error instanceof BackendError && error.code.startsWith('companion-native-history-')) {
          this.markUnsynced();
        }
        if (!unknown && trigger === 'text') {
          if (this.slot(id).revision === draftRevision) this.sendRejections.set(id, error.code);
        } else this.report(error);
      }
    } finally {
      this.sending.delete(operationId);
      if (!this.disposed) this.changed();
    }
  }
  async remove(id: string) {
    if (this.disposed || this.removing.has(id)) return;
    const slot = this.slot(id);
    if (slot.pending) throw Error('請先確認原操作結果');
    if (!this.canRemove(slot)) throw Error('目前無法刪除這段對話');
    this.store.assertCurrent();
    const localOnly = !companionCan(this.backend, 'remove');
    this.removing.add(id);
    try {
      this.changed();
      if (slot.conversationId && !localOnly) await this.transport.remove(slot.conversationId);
      else if (slot.conversationId) {
        const listed = await this.exclusive(() => this.syncConversations()).then(() => true, () => false);
        if (!listed) this.markUnsynced();
        if (!this.disposed && !this.orphaned(slot)) throw Error('目前無法刪除這段對話');
      }
      if (this.disposed) return;
      // Let earlier list reads settle while the slot is still bound.
      await this.loading?.catch(() => {});
      if (this.disposed) return;
      this.update(state => {
        state.slots = state.slots.filter(row => row.id !== id);
        if (state.selected === id) state.selected = state.slots.at(-1)?.id;
      });
      this.sendRejections.delete(id);
      this.conversations = this.conversations.filter(row => row.id !== slot.conversationId);
    } finally {
      this.removing.delete(id);
      if (!this.disposed) this.changed();
    }
    await this.refresh();
    await this.loadHistory();
  }
  async editMemory(id: string, text: string) {
    this.memory.edit(id, text, this.clock());
    this.changed();
    if (this.memory.state.ruleSync) await this.refresh();
  }
  async forgetMemory(id: string) {
    this.memory.forget(id, this.clock());
    this.changed();
    if (this.memory.state.ruleSync) await this.refresh();
  }
  private automaticTarget(context: IdleContext) {
    const slot = this.selected();
    if (!slot?.conversationId || slot.draft || !this.caughtUp || !this.settings.enabled ||
        !context.visible || context.blocked || context.editing || this.hasPendingOperation ||
        !this.canSendAutomatic() || !this.canSend(slot) || this.conversationBusy(slot)) return;
    return slot;
  }
  async touch(part: string, context: () => IdleContext) {
    this.interact();
    const slot = this.automaticTarget(context());
    const now = this.clock();
    this.lastTouch = Math.min(this.lastTouch, now);
    if (!slot || now - this.lastTouch < 60000) return;
    if (this.backend?.kind === 'antigravity' && (this.loading || this.queued)) {
      const personaRevision = this.settings.revision;
      while (this.loading || this.queued) await Promise.allSettled([this.loading, this.queue]);
      const current = this.automaticTarget(context());
      const resumed = this.clock();
      // A touch can survive a short poll, but must not dispatch after its context changes.
      if (this.disposed || resumed - now > 1000 || resumed - this.lastTouch < 60000 ||
          current?.id !== slot.id || current.revision !== slot.revision || this.settings.revision !== personaRevision) return;
    }
    this.proactiveSuspended = false;
    this.lastTouch = this.clock();
    await this.sendTurn(slot.id, 'touch', part === 'head' ? companionPrompts.touchHead : companionPrompts.touchBody);
  }
  async tick(context: IdleContext) {
    const {proactive, interval, dailyLimit, quietFrom, quietTo} = this.settings;
    if (!proactive) return;
    const slot = this.automaticTarget(context);
    if (!slot || anyConversationBusy(this.conversations)) {
      this.proactiveSuspended = true;
      return;
    }
    if (this.proactiveSuspended) {
      this.proactiveSuspended = false;
      this.interact();
    }
    const now = this.clock(), time = new Date(now), minutes = time.getHours() * 60 + time.getMinutes();
    const quiet = quietFrom < quietTo ? minutes >= quietFrom && minutes < quietTo :
      quietFrom > quietTo && (minutes >= quietFrom || minutes < quietTo);
    // After the wall clock is set back, wait from now instead of until it catches up.
    this.lastInteraction = Math.min(this.lastInteraction, now);
    if (this.state.schedule.last > now) this.update(state => { state.schedule.last = now; });
    const day = [time.getFullYear(), time.getMonth() + 1, time.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const previous = this.state.schedule;
    const count = previous.day === day ? previous.count : 0;
    if (this.queued || quiet || count >= dailyLimit || now - Math.max(previous.last, this.lastInteraction) < interval * 60000) return;
    await this.sendTurn(slot.id, 'proactive', companionPrompts.proactive, {day, count: count + 1, last: now});
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.saveDraft();
  }
}

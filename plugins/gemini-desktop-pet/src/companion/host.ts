import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {isId, isRecord, isText, type CompanionTurn} from '../../pet/bridge-sdk/companion-contract';
import {request} from '../bridge';
import {CompanionCore, initialCompanion, isCompanionState, type IdleContext} from './core';
import {connectCompanion} from './backend';
import {initialMemory, isMemoryState, MemoryService} from './memory';
import {fileRepository} from './storage';

export const companionWindowOps = [
  'companion-snapshot', 'companion-configure', 'companion-new', 'companion-select', 'companion-draft',
  'companion-send', 'companion-more', 'companion-remove', 'companion-sync', 'companion-memory-edit',
  'companion-memory-forget', 'companion-memory-rule', 'companion-editing', 'companion-persona-apply',
] as const;

export class CompanionHost {
  private core?: CompanionCore;
  private timer?: NodeJS.Timeout;
  private editing = false;
  constructor(data: string, private options: {
    changed: () => void;
    reaction: (turn: CompanionTurn) => void;
    idle: () => Omit<IdleContext, 'editing'>;
    visible: () => boolean;
    report: () => void;
  }) {
    try {
      const dir = path.join(data, 'companion');
      let stopped = false;
      const stopOnConflict = () => {
        // Saving the draft on dispose can find the same conflict again.
        if (stopped) return;
        stopped = true;
        this.dispose();
        this.core = undefined;
        options.report();
        options.changed();
      };
      const store = fileRepository(path.join(dir, 'settings-and-drafts.json'), initialCompanion, isCompanionState, stopOnConflict);
      const memory = new MemoryService(fileRepository(path.join(dir, 'memory.json'), initialMemory, isMemoryState, stopOnConflict),
        text => createHash('sha256').update(text).digest('hex'));
      this.core = new CompanionCore(store, memory, connectCompanion(request), Date.now, randomUUID, options.changed, options.reaction);
      let skipped = 0;
      this.timer = setInterval(() => {
        const active = options.visible() || this.core?.hasPendingOperation || this.core?.hasPendingMemoryRule;
        if (!this.enabled && !active) return;
        // A hidden or locked pet shows no replies and starts no turns, so it only needs a slow poll.
        if (!active && !options.idle().visible && ++skipped < 8) return;
        skipped = 0;
        void this.poll().catch(options.report);
      }, 2000).unref();
    } catch { options.report(); }
  }
  get enabled() { return this.core?.settings.enabled === true; }
  view() { return this.core?.view(); }
  private context() { return {...this.options.idle(), editing: this.editing}; }
  private async poll() {
    await this.core?.refresh();
    await this.core?.tick(this.context());
  }
  async start() {
    await this.core?.refresh();
    await this.core?.loadHistory();
  }
  interact() { this.core?.interact(); }
  touch(part: string) { void this.core?.touch(part, () => this.context()).catch(this.options.report); }
  closeView() { this.editing = false; this.interact(); this.core?.saveDraft(); }
  dispose() { clearInterval(this.timer); this.core?.dispose(); }
  async invoke(op: string, raw: unknown) {
    const core = this.core;
    if (op === 'companion-snapshot') return this.view();
    if (!core) throw Error('陪伴資料無法讀取，原始資料已保留');
    if (op === 'companion-configure') return core.configure(raw);
    if (op === 'companion-memory-rule') {
      if (typeof raw !== 'boolean') throw Error('請選擇是否同步記憶');
      return core.configureMemoryRule(raw);
    }
    if (op === 'companion-persona-apply') return core.applyPersona();
    if (op === 'companion-sync') return this.start();
    if (op === 'companion-new') return core.newChat();
    if (op === 'companion-more') return core.loadHistory(true);
    if (op === 'companion-editing') {
      this.editing = raw === true;
      core.interact();
      return;
    }
    if (!isRecord(raw) || !isId(raw.id)) throw Error('無效的項目');
    const {id, text} = raw;
    switch (op) {
      case 'companion-select': return core.select(id);
      case 'companion-draft':
        if (!isText(text)) throw Error('輸入文字過長');
        return core.draft(id, text);
      case 'companion-send':
        if (!isText(text)) throw Error('輸入文字過長');
        core.draft(id, text);
        return core.send(id);
      case 'companion-remove': return core.remove(id);
      case 'companion-memory-edit':
        if (!isText(text, 240)) throw Error('記憶內容過長');
        return core.editMemory(id, text);
      case 'companion-memory-forget': return core.forgetMemory(id);
      default: throw Error('不支援的陪伴操作');
    }
  }
}

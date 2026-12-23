import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {CompanionView as Snapshot, CompanionSettings} from './companion/core';
import {companionCan} from '../pet/bridge-sdk/companion-contract';

const invoke = (operation: string, value?: unknown) => window.pet.invoke('companion-' + operation, value);
const time = (value: number) => [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, '0')).join(':');
const minutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
type Run = (operation: string, value?: unknown) => Promise<boolean>;

const glyphPaths = {
  chat: 'M20.5 11.5c0 4.6-4 8-8.6 8a10 10 0 0 1-4-.8L3 20l1.4-4.6A7 7 0 0 1 3 11.5c0-4.5 4-8 9-8s8.5 3.5 8.5 8ZM8 10h8m-8 4h5',
  sliders: 'M3 7h3m5 0h10M3 17h10m5 0h3M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0Zm7 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0Z',
  spark: 'M10 3Q10 12 2 13q8 0 8 9 1-9 9-9-8-1-9-10ZM19 2v6m-3-3h6',
  send: 'M12 20V4M5 11l7-7 7 7',
  sync: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  check: 'm5 12 4.5 4.5L19 7',
} as const;

function CompanionGlyph({name, size = 15}: {name: keyof typeof glyphPaths; size?: number}) {
  return <svg className="icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75">
    <path d={glyphPaths[name]}/>
  </svg>;
}

const personaWorkspaceText: Record<string, string> = {
  'companion-persona-scope-mismatch': '碎碎念專案的工作區與角色規則的綁定不符。',
  'companion-persona-workspace-shared': '另一個 Antigravity 專案也掛載了角色規則所在的資料夾或其子資料夾。',
  'companion-persona-workspace-unverified': '暫時無法確認碎碎念工作區的使用範圍。',
};

const sendRejectionText: Record<string, string> = {
  ...personaWorkspaceText,
  'companion-memory-rule-not-written': 'Antigravity 的記憶規則正在等待同步。',
  'companion-turn-unresolved': '這段對話的上一筆操作尚未確認。',
  'companion-native-model-unavailable': '傳送時選用的模型無法使用。請在 Antigravity 選擇可用模型。',
  'companion-native-model-catalog-unavailable': '暫時無法核對 Antigravity 的可用模型。',
  'companion-native-scope-mismatch': 'Antigravity 的專案或工作區與這段對話的綁定不符。',
  'companion-native-binding-limit': '這個專案已達桌寵綁定的對話上限。可從歷史接續已綁定的對話。',
  'companion-persona-not-written': '角色指引尚未同步到 Antigravity。可到「陪伴設定」同步。',
  'companion-conversation-missing': '找不到這段對話，訊息未送出。',
  'companion-client-disconnected': '送出前連線中斷，訊息未送出。',
  'companion-native-unavailable': '暫時無法連上 Antigravity，訊息未送出。',
  'companion-native-store-unavailable': '暫時無法讀取 Antigravity 的對話資料，訊息未送出。',
  'companion-native-state-unavailable': '暫時無法確認這段對話的狀態，訊息未送出。',
};

// While the native rule does not match the stored memories, sending waits for it.
function memoryRuleBlock(rule: Snapshot['memoryRule']) {
  if (rule?.status !== 'pending' && rule?.status !== 'withdrawal-pending') return;
  if (rule.error === 'companion-memory-rule-too-large') return '記憶超過 Antigravity 的規則上限，暫時無法傳送。可到「記憶」關閉同步。';
  if (rule.error) return '記憶規則同步失敗，暫時無法傳送，稍後會再試。';
  return rule.status === 'pending' ? '正在同步記憶規則，完成後才能傳送。' : '正在撤回舊的記憶規則，完成後才能傳送。';
}

const DRAFT_IDLE_MS = 300, DRAFT_MAX_MS = 1000;
type Sent = {text: string; accepted: boolean};

// The host saves drafts without broadcasting them, so the text typed in this window outranks data.draft.
export class DraftBook {
  private live = new Map<string, string>();
  private sent = new Map<string, Sent>();
  private waiting?: {id: string; since: number};
  private timer?: ReturnType<typeof setTimeout>;
  private composing = false;
  constructor(private save: (id: string, text: string) => void) {}
  open(id: string, saved: string, pending: boolean) {
    if (pending && !this.sent.has(id)) this.sent.set(id, {text: saved, accepted: true});
    this.settle(id, saved, pending);
    return this.live.get(id) ?? saved;
  }
  edit(id: string, text: string) {
    if (this.waiting && this.waiting.id !== id) this.flush();
    this.live.set(id, text);
    this.waiting ??= {id, since: Date.now()};
    this.arm();
  }
  compose(active: boolean) {
    this.composing = active;
    this.arm();
  }
  flush() {
    const id = this.waiting?.id;
    this.cancel();
    if (id !== undefined) this.save(id, this.live.get(id)!);
  }
  // A late draft write could restore the submitted text after its receipt cleared it.
  submit(id: string, text: string) {
    if (this.waiting?.id === id) this.cancel();
    const sent: Sent = {text, accepted: false};
    this.live.set(id, text);
    this.sent.set(id, sent);
    return (ok: boolean) => {
      if (ok) sent.accepted = true;
      else if (!sent.accepted && this.sent.get(id) === sent) this.sent.delete(id);
    };
  }
  settle(id: string, saved: string, pending: boolean) {
    const sent = this.sent.get(id);
    if (!sent) return;
    if (pending) {sent.accepted = true; return;}
    if (!sent.accepted) return;
    this.sent.delete(id);
    if (saved || (this.live.get(id) ?? sent.text) !== sent.text) return;
    this.live.delete(id);
    if (this.waiting?.id === id) this.cancel();
    return sent.text;
  }
  retain(ids: readonly string[]) {
    if (this.waiting && !ids.includes(this.waiting.id)) this.cancel();
    for (const entries of [this.live, this.sent]) for (const id of entries.keys()) if (!ids.includes(id)) entries.delete(id);
  }
  private arm() {
    clearTimeout(this.timer);
    if (!this.waiting || this.composing) return;
    this.timer = setTimeout(() => this.flush(), Math.max(0, Math.min(DRAFT_IDLE_MS, this.waiting.since + DRAFT_MAX_MS - Date.now())));
  }
  private cancel() {
    clearTimeout(this.timer);
    this.waiting = undefined;
  }
}

function Composer({data, run, sendKey, drafts}: {data: Snapshot; run: Run; sendKey: 'enter' | 'ctrl-enter'; drafts: DraftBook}) {
  // Switching chats or tabs can remount this field before the original receipt arrives.
  const [draft, setDraft] = useState(() => drafts.open(data.selected!, data.draft, !!data.pending));
  const composing = useRef(false);
  const [sending, setSending] = useState(false);
  const id = data.selected!;
  const enabled = data.canSend;
  useEffect(() => {
    const confirmed = drafts.settle(id, data.draft, !!data.pending);
    if (confirmed !== undefined) setDraft(current => current === confirmed ? '' : current);
  }, [data.pending, data.draft, sending]);
  useEffect(() => {
    const flush = () => drafts.flush();
    const hidden = () => {if (document.hidden) flush();};
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      drafts.compose(false);
      flush();
    };
  }, [drafts]);
  const send = async () => {
    if (!enabled || !draft.trim() || sending || composing.current) return;
    const settled = drafts.submit(id, draft);
    setSending(true);
    settled(await run('send', {id, text: draft}));
    setSending(false);
  };
  return <form className="companion-composer glass" onSubmit={event => {event.preventDefault(); void send();}}>
    <textarea id="companion-message" value={draft} maxLength={4000} rows={2} aria-label="訊息"
      placeholder={enabled?'想聊點什麼？':'可以先寫下草稿…'}
      onCompositionStart={() => {composing.current = true; drafts.compose(true);}}
      onCompositionEnd={() => {composing.current = false; drafts.compose(false);}}
      onBlur={() => drafts.flush()}
      onChange={event => {setDraft(event.target.value); drafts.edit(id, event.target.value);}}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.altKey || event.keyCode===229 ||
            composing.current || event.nativeEvent.isComposing || event.ctrlKey !== (sendKey === 'ctrl-enter')) return;
        event.preventDefault();
        if (!event.repeat) void send();
      }}/>
    <small>{sendKey==='enter'?'Enter':'Ctrl + Enter'} 傳送 · Shift + Enter 換行</small>
    <button type="submit" className="companion-primary" disabled={!enabled || !draft.trim() || sending}>{sending?'傳送中…':'傳送'}</button>
  </form>;
}

function Preferences({data, run, native, unsaved, setUnsaved}: {data: Snapshot; run: Run; native: boolean;
  unsaved?: string; setUnsaved: (value: string) => void}) {
  const {settings} = data;
  const instructions = unsaved ?? settings.instructions;
  const [syncingPersona, setSyncingPersona] = useState(false);
  const [personaFeedback, setPersonaFeedback] = useState('');

  const set = (change: Partial<CompanionSettings>) => void run('configure', change);
  const canApplyPersona = native && companionCan(data.backend, 'persona');
  const instructionsDirty = instructions !== settings.instructions;
  const canSaveOrSync = canApplyPersona ? (instructionsDirty || !data.personaWritten) : instructionsDirty;
  const saveAndSyncPersona = async () => {
    if (syncingPersona || !canSaveOrSync) return;
    setSyncingPersona(true);
    setPersonaFeedback('');
    try {
      let saved = true;
      if (instructionsDirty) {
        saved = await run('configure', {instructions});
      }
      if (!saved) return;
      if (canApplyPersona) {
        const applied = await run('persona-apply');
        if (applied) setPersonaFeedback('已儲存並同步角色指引至原生工作區規則。');
      } else {
        setPersonaFeedback('角色指引已儲存在本機。');
      }
    } finally {
      setSyncingPersona(false);
    }
  };
  const personaStatusText = syncingPersona
    ? (canApplyPersona ? '正在儲存並同步角色指引至原生工作區規則…' : '正在儲存角色指引…')
    : native
      ? (data.personaWritten && !instructionsDirty
        ? '已寫入工作區規則，原生生效待確認。'
        : canApplyPersona
          ? (instructionsDirty
            ? '角色指引已變更，儲存時將一併寫入原生工作區規則。'
            : '角色指引儲存在本機，點擊即可同步寫入原生工作區規則。')
          : (personaFeedback || '角色指引儲存在本機。目前的原生連線不支援寫入工作區規則，傳送訊息時不會套用。'))
      : (personaFeedback || '離線試用使用固定回覆，角色指引會儲存在本機。');
  return <div className="companion-options">
    <label><input type="checkbox" checked={settings.enabled} onChange={e => set({enabled: e.target.checked})}/> 陪伴互動</label>
    <label>個性<select aria-label="個性" value={settings.tone} onChange={e => set({tone: e.target.value as CompanionSettings['tone']})}>
      <option value="warm">溫柔</option><option value="playful">活潑</option><option value="quiet">安靜</option>
    </select></label>
    <form className="persona-form" onSubmit={e => {e.preventDefault(); void saveAndSyncPersona();}}>
      <label htmlFor="companion-instructions">角色指引</label>
      <textarea id="companion-instructions" maxLength={2000} rows={4} value={instructions}
        onChange={e => {setUnsaved(e.target.value); if (personaFeedback) setPersonaFeedback('');}}/>
      <div className="companion-sync-row">
        <button type="submit" className="companion-primary" disabled={syncingPersona || !canSaveOrSync}>
          <CompanionGlyph name={canApplyPersona ? 'sync' : 'check'} size={14}/>
          {syncingPersona
            ? (canApplyPersona ? '儲存並同步中…' : '儲存中…')
            : (canApplyPersona ? '儲存並同步角色指引' : '儲存角色指引')}
        </button>
      </div>
      <p className="companion-sync-status">{personaStatusText}</p>
    </form>
    <label><input type="checkbox" checked={settings.proactive} onChange={e => set({proactive: e.target.checked})}/> 主動搭話</label>
    <label>搭話間隔<select aria-label="搭話間隔" value={settings.interval} onChange={e => set({interval: Number(e.target.value)})}>
      {[30, 45, 60, 120, 240].map(n => <option key={n} value={n}>{n} 分鐘</option>)}
    </select></label>
    <label>每日上限<select aria-label="每日上限" value={settings.dailyLimit} onChange={e => set({dailyLimit: Number(e.target.value)})}>
      {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 次</option>)}
    </select></label>
    <label>安靜時段開始<input aria-label="安靜時段開始" type="time" value={time(settings.quietFrom)} onChange={e => e.target.value && set({quietFrom: minutes(e.target.value)})}/></label>
    <label>安靜時段結束<input aria-label="安靜時段結束" type="time" value={time(settings.quietTo)} onChange={e => e.target.value && set({quietTo: minutes(e.target.value)})}/></label>
  </div>;
}

function Memories({data, run, edits}: {data: Snapshot; run: Run; edits: Map<string, string>}) {
  const [marked, setMarked] = useState<string>();
  const rule = data.memoryRule;
  return <div className="companion-options">
    <label><input type="checkbox" checked={data.settings.autoMemory} onChange={e => void run('configure', {autoMemory: e.target.checked})}/> 自動記憶</label>
    {rule && <>
      <label><input type="checkbox" checked={rule.enabled} disabled={!rule.enabled && !rule.canEnable}
        onChange={event => void run('memory-rule', event.target.checked)}/> 同步記憶至 Antigravity 專案</label>
      {rule.status === 'written' && <p role="status">已寫入 Antigravity 工作區規則。</p>}
      {rule.status === 'pending' && <p role="status">記憶已儲存在桌寵，目前等待 Antigravity 規則同步。</p>}
      {rule.status === 'withdrawal-pending' && <p role="status">{rule.enabled ?
        'Antigravity 工作區規則等待撤回舊記憶。' : '已關閉同步，原工作區規則等待撤回。'}</p>}
      {rule.error === 'companion-memory-rule-too-large' && <p role="status">記憶超過原生規則上限。可關閉同步來撤回規則。</p>}
      {rule.error && rule.error !== 'companion-memory-rule-too-large' && <p role="status">上次同步記憶規則失敗，稍後會再試。</p>}
      {rule.enabled && rule.synced !== undefined && rule.synced < data.memories.length &&
        <p>只有最新的 {rule.synced} 筆記憶會同步到 Antigravity，目前共 {data.memories.length} 筆。</p>}
    </>}
    {!data.memories.length && <p>還沒有記憶。你可以說「我喜歡下雨天」或「記住：週末想多休息」。</p>}
    {data.memories.map(memory => <form key={memory.id + ':' + memory.revision} onSubmit={event => {
      event.preventDefault();
      const text = new FormData(event.currentTarget).get('memory');
      void run('memory-edit', {id: memory.id, text});
    }}>
      <label>{memory.kind === 'preference' ? '偏好' : '使用者陳述'}
        <input aria-label="記憶內容" name="memory" maxLength={240} required
          defaultValue={edits.get(memory.id + ':' + memory.revision) ?? memory.text}
          onChange={event => {edits.set(memory.id + ':' + memory.revision, event.target.value);}}/>
      </label>
      <button type="submit">儲存</button>
      <button type="button" aria-describedby={marked === memory.id && data.backend?.kind === 'antigravity' ? `memory-origin-${memory.id}` : undefined} onClick={() => {
        if (marked === memory.id) {void run('memory-forget', {id: memory.id}); setMarked(undefined);}
        else setMarked(memory.id);
      }}>{marked === memory.id ? '確認忘記' : '忘記'}</button>
      {marked === memory.id && data.backend?.kind === 'antigravity' &&
        <p id={`memory-origin-${memory.id}`}>Antigravity 可以引用原對話中的舊訊息。</p>}
    </form>)}
  </div>;
}

export function CompanionView({data, sendKey, avatarDataUri}: {data?: Snapshot; sendKey: 'enter' | 'ctrl-enter'; avatarDataUri?: string}) {
  const [page, setPage] = useState<'chat' | 'preferences' | 'memory'>('chat');
  const [error, setError] = useState('');
  const [remove, setRemove] = useState<string>();
  const [avatarFallback, setAvatarFallback] = useState(false);
  const run = useCallback<Run>(async (operation, value) => {
    try {
      await invoke(operation, value);
      if (operation !== 'editing') setError('');
      return true;
    } catch (error) {
      const message = (error as Error).message.replace(/^Error invoking remote method 'pet:invoke': Error: /, '');
      setError(personaWorkspaceText[message] ?? message);
      return false;
    }
  }, []);
  const [drafts] = useState(() => new DraftBook((id, text) => void run('draft', {id, text})));
  // Runs before a removed chat's composer flushes, whose slot no longer exists.
  useLayoutEffect(() => {
    if (data) drafts.retain(data.conversations.map(chat => chat.slot));
  }, [data?.conversations, drafts]);
  const reportEditing = useCallback((target: EventTarget | null) => {
    const editable = target instanceof HTMLTextAreaElement ||
      target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'time');
    void run('editing', document.hasFocus() && editable);
  }, [run]);
  const available = !!data;
  useEffect(() => {
    if (!available) return;
    // React focus events can be absent when Windows reactivates the same focused field.
    const restored = () => reportEditing(document.activeElement);
    window.addEventListener('focus', restored);
    return () => window.removeEventListener('focus', restored);
  }, [available, reportEditing]);
  useEffect(() => {
    // Replacing an editor when switching tabs or chats can remove focus without a blur event.
    if (available) reportEditing(document.activeElement);
  }, [available, page, data?.selected, reportEditing]);
  // Each tab unmounts its fields, so text that is not saved yet is kept here.
  const memoryEdits = useRef(new Map<string, string>());
  const [unsavedInstructions, setUnsavedInstructions] = useState<string>();
  const savedInstructions = data?.settings.instructions;
  useEffect(() => {
    setUnsavedInstructions(current => current === savedInstructions ? undefined : current);
  }, [savedInstructions, unsavedInstructions]);
  const history = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const first = useRef<{node: HTMLElement; top: number} | undefined>(undefined);
  const [showLatest,setShowLatest] = useState(false);
  const lastTurn=data?.turns.at(-1);
  const latest=()=>{
    const pane=history.current;
    if(pane)pane.scrollTop=pane.scrollHeight;
    pinned.current=true;
    setShowLatest(false);
  };
  useLayoutEffect(()=>{
    setRemove(undefined);
    latest();
  },[page,data?.selected]);
  useLayoutEffect(()=>{
    // Queued page loads can prepend several times, so the anchor is renewed after each one.
    const pane=history.current,anchor=first.current,node=pane?.querySelector('article');
    if(pane&&anchor&&pane.contains(anchor.node))pane.scrollTop+=anchor.node.offsetTop-anchor.top;
    first.current=node?{node,top:node.offsetTop}:undefined;
  },[page,available,data?.turns[0]?.id,data?.hasOlder]);
  useEffect(()=>{
    const pane=history.current;
    if(!pane)return;
    const observer=new ResizeObserver(()=>{if(pinned.current)latest();});
    observer.observe(pane);
    return ()=>observer.disconnect();
  },[page,available]);
  useLayoutEffect(()=>{
    if(pinned.current)latest();
    else setShowLatest(true);
  },[lastTurn?.id,lastTurn?.reply]);
  if (!data) return <div className="companion-window panel-glass-root"><h1>碎碎念</h1><p role="status">陪伴資料無法讀取，原始資料已保留。</p></div>;
  const offline = data.backend?.kind === 'mock';
  const send = data.backend?.capabilities.send;
  const ready = send?.supported && send.verification === 'live-validated' && send.health === 'ready';
  const status = offline ? (send?.health === 'ready' ? '離線試用' : '離線後端暫時無法使用') :
    ready ? 'Antigravity 已連線' : send?.verification === 'live-validated' ? 'Antigravity 傳送暫停' : '原生整合尚未開放';
  const ruleBlock = ready && data.selected && !data.unavailable ? memoryRuleBlock(data.memoryRule) : undefined;
  const historyGap = !offline && ['companion-native-history-gap', 'companion-native-history-changed', 'companion-native-history-unavailable',
    'companion-native-receipt-unavailable', 'companion-native-receipt-conflict', 'companion-event-gap', 'companion-event-unbound'].includes(data.error ?? '');
  const avatarSrc = !avatarFallback
    ? '../assets/app-avatar.png'
    : (typeof avatarDataUri === 'string' && avatarDataUri ? avatarDataUri : '../assets/app-avatar-64.png');
  return <div className="companion-window panel-glass-root" data-page={page} onFocus={e => reportEditing(e.target)}
    onBlur={e => reportEditing(e.relatedTarget)}>
    <header>
      <div className="companion-header-brand">
        <span className="app-avatar-ring app-avatar-ring-sm">
          <img
            className="app-avatar"
            src={avatarSrc}
            alt="Gemini 桌寵大頭貼"
            width={34}
            height={34}
            onError={() => { if (!avatarFallback) setAvatarFallback(true); }}
          />
        </span>
        <h1>碎碎念</h1>
      </div>
      <p role="status" data-ready={!!ready}>{status}</p>
    </header>
    <nav aria-label="碎碎念功能" className="companion-tabs glass">
      <button aria-pressed={page === 'chat'} onClick={() => setPage('chat')}><CompanionGlyph name="chat" size={15}/>對話</button>
      <button aria-pressed={page === 'preferences'} onClick={() => setPage('preferences')}><CompanionGlyph name="sliders" size={15}/>陪伴設定</button>
      <button aria-pressed={page === 'memory'} onClick={() => setPage('memory')}><CompanionGlyph name="spark" size={15}/>記憶</button>
    </nav>
    {error && <p role="alert" className="companion-error">{error}</p>}
    {data.error && !error && <p role="status">{personaWorkspaceText[data.error] ??
      (historyGap ? '原生對話尚未完整同步。' : '連線或資料讀取遇到問題。')}
      <button onClick={() => void run('sync')}>重新核對</button></p>}
    {page === 'preferences' && <Preferences data={data} run={run} native={!offline}
      unsaved={unsavedInstructions} setUnsaved={setUnsavedInstructions}/>}
    {page === 'memory' && <Memories data={data} run={run} edits={memoryEdits.current}/>}
    {page === 'chat' && <>
      <div className="companion-bar">
        <select aria-label="歷史對話" value={data.selected ?? ''} onChange={e => void run('select', {id: e.target.value})}>
          <option value="" disabled>選擇對話</option>
          {data.conversations.map(chat => <option key={chat.slot} value={chat.slot}>{chat.title}</option>)}
        </select>
        <button onClick={() => void run('new')}>＋新對話</button>
        {data.selected && <button className="remove-chat" disabled={!data.canRemove} onClick={() => {
          if (remove === data.selected) {void run('remove', {id: data.selected}); setRemove(undefined);}
          else setRemove(data.selected);
        }}>{remove === data.selected ? '確認刪除' : '刪除'}</button>}
      </div>
      <div className="companion-history" ref={history} style={{overflowAnchor:'none'}} aria-label="對話內容" onScroll={e=>{
        const pane=e.currentTarget;
        pinned.current=pane.scrollHeight-pane.scrollTop-pane.clientHeight<24;
        if(pinned.current)setShowLatest(false);
      }}>
        {data.hasOlder && <button onClick={() => void run('more')}>載入較早訊息</button>}
        {data.turns.map(turn => <article key={turn.id}>
          {turn.trigger === 'text' || turn.trigger === 'native' ? <p className="companion-user">{turn.text}</p> : <small>{turn.trigger === 'touch' ? '觸摸互動' : '主動搭話'}</small>}
          <p className="companion-reply">{turn.reply}</p>
        </article>)}
        {!data.turns.length&&<div className="empty-history">
          {data.unavailable?<><strong>這段對話已無法使用</strong><p>Antigravity 已找不到這段對話，可以從清單刪除。</p></>:<><strong>{data.selected?'想說什麼都可以':'今天過得如何？'}</strong>
          <p>{data.selected?'在下方寫下第一句話。':'開啟新對話，或從清單接續。'}</p></>}
        </div>}
      </div>
      {showLatest&&<button className="jump-latest" onClick={latest}>回到最新訊息 ↓</button>}
      {data.unavailable && data.turns.length > 0 && <p role="status">Antigravity 已找不到這段對話，可以從清單刪除。</p>}
      {ruleBlock && !data.pending && data.sendRejection !== 'companion-memory-rule-not-written' && <p role="status">{ruleBlock}</p>}
      {data.pending === 'sending' && <p role="status">等待回覆…</p>}
      {data.pending === 'unknown' && <p role="status">上次傳送結果待確認，草稿已保留。 <button onClick={() => void run('sync')}>查詢原操作</button></p>}
      {!data.pending && data.sendRejection && <p role="status">{data.conversationBusy && data.sendRejection === 'companion-turn-unresolved' ? '' :
        sendRejectionText[data.sendRejection] ?? '訊息未送出。'}草稿已保留。</p>}
      {!data.pending && data.replyFailed && <p role="status">上一筆訊息未能完成。{data.draft && '草稿已保留。'}</p>}
      {data.conversationBusy && <p role="status">這段對話正在等待回覆，可以先編輯草稿。</p>}
      {data.selected && !data.unavailable && !data.pending && !data.error && data.sendBlocked === 'persona-not-written' &&
        data.sendRejection !== 'companion-persona-not-written' &&
        <p role="status">角色設定尚未同步至 Antigravity，暫時無法傳送。請到「陪伴設定」按「儲存並同步角色指引」。</p>}
      {data.selected && <Composer key={data.selected} data={data} run={run} sendKey={sendKey} drafts={drafts}/>}
    </>}
  </div>;
}

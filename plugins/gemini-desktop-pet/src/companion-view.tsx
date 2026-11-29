import React, {useCallback, useEffect, useRef, useState} from 'react';
import type {CompanionView as Snapshot, CompanionSettings} from './companion/core';
import {companionCan} from '../pet/bridge-sdk/companion-contract';

const invoke = (operation: string, value?: unknown) => window.pet.invoke('companion-' + operation, value);
const time = (value: number) => [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, '0')).join(':');
const minutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
type Run = (operation: string, value?: unknown) => Promise<void>;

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
};

function Composer({data, run, sendKey}: {data: Snapshot; run: Run; sendKey: 'enter' | 'ctrl-enter'}) {
  const [draft, setDraft] = useState(data.draft);
  // Switching chats or tabs can remount this field before the original receipt arrives.
  const sent = useRef<string | undefined>(data.pending ? data.draft : undefined);
  const composing = useRef(false);
  const [sending, setSending] = useState(false);
  const id = data.selected!;
  const enabled = data.canSend;
  useEffect(() => {
    if (!data.pending && !data.draft && sent.current !== undefined) {
      const previous = sent.current;
      sent.current = undefined;
      setDraft(current => current === previous ? '' : current);
    }
  }, [data.pending, data.draft]);
  const send = async () => {
    if (!enabled || !draft.trim() || sending || composing.current) return;
    sent.current = draft;
    setSending(true);
    await run('send', {id, text: draft});
    setSending(false);
  };
  return <form className="companion-composer" onSubmit={event => {event.preventDefault(); void send();}}>
    <label htmlFor="companion-message">訊息</label>
    <textarea id="companion-message" value={draft} maxLength={4000} rows={3}
      onCompositionStart={() => {composing.current = true;}}
      onCompositionEnd={() => {composing.current = false;}}
      onChange={event => {setDraft(event.target.value); void run('draft', {id, text: event.target.value});}}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing ||
            sendKey === 'ctrl-enter' && !event.ctrlKey) return;
        event.preventDefault();
        void send();
      }}/>
    <button type="submit" className="companion-primary" disabled={!enabled || !draft.trim() || sending}>傳送</button>
  </form>;
}

function Preferences({data, run, native}: {data: Snapshot; run: Run; native: boolean}) {
  const {settings} = data;
  const [instructions, setInstructions] = useState(settings.instructions);
  const [writing, setWriting] = useState(false);
  const set = (change: Partial<CompanionSettings>) => void run('configure', change);
  return <div className="companion-options">
    <label><input type="checkbox" checked={settings.enabled} onChange={e => set({enabled: e.target.checked})}/> 陪伴互動</label>
    <label>個性<select aria-label="個性" value={settings.tone} onChange={e => set({tone: e.target.value as CompanionSettings['tone']})}>
      <option value="warm">溫柔</option><option value="playful">活潑</option><option value="quiet">安靜</option>
    </select></label>
    <form onSubmit={e => {e.preventDefault(); set({instructions});}}>
      <label htmlFor="companion-instructions">角色指引</label>
      <textarea id="companion-instructions" maxLength={2000} rows={4} value={instructions} onChange={e => setInstructions(e.target.value)}/>
      <button type="submit" disabled={instructions === settings.instructions}>儲存角色指引</button>
      {native ? <p>{data.personaWritten ? '已寫入工作區規則，原生生效待確認。' : '角色指引儲存在本機。'}</p> :
        <p>離線試用使用固定回覆，角色指引會儲存在本機。</p>}
    </form>
    {native && companionCan(data.backend, 'persona') && <button type="button"
      disabled={writing || instructions !== settings.instructions || !!data.personaWritten} onClick={async () => {
        setWriting(true);
        try {await run('persona-apply');} finally {setWriting(false);}
      }}>寫入原生工作區規則</button>}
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

function Memories({data, run}: {data: Snapshot; run: Run}) {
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
    </>}
    {!data.memories.length && <p>還沒有記憶。你可以說「我喜歡下雨天」或「記住：週末想多休息」。</p>}
    {data.memories.map(memory => <form key={memory.id + ':' + memory.revision} onSubmit={event => {
      event.preventDefault();
      const text = new FormData(event.currentTarget).get('memory');
      void run('memory-edit', {id: memory.id, text});
    }}>
      <label>{memory.kind === 'preference' ? '偏好' : '使用者陳述'}
        <input aria-label="記憶內容" name="memory" maxLength={240} defaultValue={memory.text} required/>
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

export function CompanionView({data, sendKey}: {data?: Snapshot; sendKey: 'enter' | 'ctrl-enter'}) {
  const [page, setPage] = useState<'chat' | 'preferences' | 'memory'>('chat');
  const [error, setError] = useState('');
  const [remove, setRemove] = useState<string>();
  const run = useCallback<Run>(async (operation, value) => {
    try {
      await invoke(operation, value);
      if (operation !== 'editing') setError('');
    } catch (error) {
      const message = (error as Error).message.replace(/^Error invoking remote method 'pet:invoke': Error: /, '');
      setError(personaWorkspaceText[message] ?? message);
    }
  }, []);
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
  const tail = useRef<HTMLDivElement>(null);
  useEffect(() => {tail.current?.scrollIntoView({block: 'end'});}, [data?.selected, data?.turns.at(-1)?.id]);
  if (!data) return <div className="companion-window"><h1>碎碎念</h1><p role="status">陪伴資料無法讀取，原始資料已保留。</p></div>;
  const offline = data.backend?.kind === 'mock';
  const send = data.backend?.capabilities.send;
  const ready = send?.supported && send.verification === 'live-validated' && send.health === 'ready';
  const status = offline ? (send?.health === 'ready' ? '離線試用' : '離線後端暫時無法使用') :
    ready ? 'Antigravity 已連線' : send?.verification === 'live-validated' ? 'Antigravity 傳送暫停' : '原生整合尚未開放';
  const historyGap = !offline && ['companion-native-history-gap', 'companion-native-history-changed', 'companion-native-history-unavailable',
    'companion-native-receipt-unavailable', 'companion-native-receipt-conflict', 'companion-event-gap', 'companion-event-unbound'].includes(data.error ?? '');
  return <div className="companion-window" onFocus={e => reportEditing(e.target)}
    onBlur={e => reportEditing(e.relatedTarget)}>
    <header><h1>碎碎念</h1><p role="status">{status}</p></header>
    <nav aria-label="碎碎念功能" className="companion-tabs">
      <button aria-pressed={page === 'chat'} onClick={() => setPage('chat')}>對話</button>
      <button aria-pressed={page === 'preferences'} onClick={() => setPage('preferences')}>陪伴設定</button>
      <button aria-pressed={page === 'memory'} onClick={() => setPage('memory')}>記憶</button>
    </nav>
    {error && <p role="alert" className="companion-error">{error}</p>}
    {data.error && !error && <p role="status">{personaWorkspaceText[data.error] ??
      (historyGap ? '原生對話尚未完整同步。' : '連線或資料讀取遇到問題。')}
      <button onClick={() => void run('sync')}>重新核對</button></p>}
    {page === 'preferences' && <Preferences data={data} run={run} native={!offline}/>}
    {page === 'memory' && <Memories data={data} run={run}/>}
    {page === 'chat' && <>
      <div className="companion-bar">
        <select aria-label="歷史對話" value={data.selected ?? ''} onChange={e => void run('select', {id: e.target.value})}>
          <option value="" disabled>選擇對話</option>
          {data.conversations.map(chat => <option key={chat.slot} value={chat.slot}>{chat.title}</option>)}
        </select>
        <button onClick={() => void run('new')}>＋新對話</button>
        {data.selected && <button disabled={!data.canRemove} onClick={() => {
          if (remove === data.selected) {void run('remove', {id: data.selected}); setRemove(undefined);}
          else setRemove(data.selected);
        }}>{remove === data.selected ? '確認刪除' : '刪除'}</button>}
      </div>
      <div className="companion-history" aria-label="對話內容">
        {data.hasOlder && <button onClick={() => void run('more')}>載入較早訊息</button>}
        {data.turns.map(turn => <article key={turn.id}>
          {turn.trigger === 'text' || turn.trigger === 'native' ? <p className="companion-user">{turn.text}</p> : <small>{turn.trigger === 'touch' ? '觸摸互動' : '主動搭話'}</small>}
          <p className="companion-reply">{turn.reply}</p>
        </article>)}
        {!data.selected && <p>開始一段新對話，或從清單接續。</p>}
        <div ref={tail}/>
      </div>
      {data.pending === 'sending' && <p role="status">等待回覆…</p>}
      {data.pending === 'unknown' && <p role="status">上次傳送結果待確認，草稿已保留。 <button onClick={() => void run('sync')}>查詢原操作</button></p>}
      {!data.pending && data.sendRejection && <p role="status">{data.conversationBusy && data.sendRejection === 'companion-turn-unresolved' ? '' :
        sendRejectionText[data.sendRejection] ?? '訊息未送出。'}草稿已保留。</p>}
      {!data.pending && data.replyFailed && <p role="status">上一筆訊息未能完成。{data.draft && '草稿已保留。'}</p>}
      {data.conversationBusy && <p role="status">這段對話正在等待回覆，可以先編輯草稿。</p>}
      {data.selected && <Composer key={data.selected} data={data} run={run} sendKey={sendKey}/>}
    </>}
  </div>;
}

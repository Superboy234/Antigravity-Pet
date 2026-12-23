import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import {createTestDirectory} from './scratch';
import * as bridge from '../bridge';
import {BackendError, type CompanionBackend, type CompanionConversation, type CompanionDescription, type CompanionEventPage,
  type CompanionReceipt, type CompanionTurn, type TurnInput} from '../../pet/bridge-sdk/companion-contract';
import {connectCompanion} from '../companion/backend';
import {CompanionCore, initialCompanion, isCompanionState, type CompanionState, type CompanionTransport} from '../companion/core';
import {CompanionHost} from '../companion/host';
import {initialMemory, isMemoryState, MemoryService, restoreMemorySnapshot, type MemoryState} from '../companion/memory';
import {fileRepository, type Repository} from '../companion/storage';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const containerId = randomUUID();
const epoch = randomUUID();
const live = {supported: true, health: 'ready', verification: 'live-validated'} as const;
const closed = {supported: false, health: 'unavailable', verification: 'unverified'} as const;

function repository<T>(value: T) {
  const result = {puts: 0, get: () => value, assertCurrent: () => {}, put: (next: T) => {result.puts++; value = next;}};
  return result;
}
function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => {open = resolve;});
  return {open, opened};
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

// Like the native adapter, this backend rejects any call that overlaps another one.
function native(overrides: Partial<CompanionBackend> = {}, capabilities: Partial<CompanionDescription['capabilities']> = {}) {
  const conversation: CompanionConversation = {id: randomUUID(), nativeCid: randomUUID(), containerId, title: 'QA', updatedAt: 0};
  const state = {conversations: [conversation], turns: [] as CompanionTurn[], submitted: [] as TurnInput[], histories: 0,
    hold: undefined as Promise<void> | undefined, working: false};
  const serial = <A extends unknown[], R>(work: (...args: A) => Promise<R>) => async (...args: A) => {
    if (state.working) throw new BackendError('client-busy');
    state.working = true;
    try { return await work(...args); } finally { state.working = false; }
  };
  const base: CompanionBackend = {
    describe: async () => ({version: 1, kind: 'antigravity', code: 'fixture', capabilities: {create: live, send: live, history: live,
      receipt: live, events: live, sync: live, persona: closed, remove: closed, ...capabilities}}),
    containers: async () => [{id: containerId, kind: 'antigravity', label: 'QA'}],
    list: async () => {await state.hold; return state.conversations;},
    history: async (id, before) => {
      state.histories++;
      const found = state.conversations.find(row => row.id === id);
      if (!found) throw new BackendError('companion-conversation-missing');
      return {conversation: found, turns: state.turns.filter(turn => before === undefined || turn.sequence < before).slice(-12)};
    },
    remove: async () => assert.fail('native chats are never removed remotely'),
    receipt: async () => undefined,
    events: async () => ({epoch, cursor: 0, revision: 0, completed: []}),
    submit: async (operationId, input) => {
      state.submitted.push(input);
      return {operationId, conversationId: conversation.id, turnId: randomUUID(), phase: 'finished', status: 'confirmed'};
    },
    ...overrides,
  };
  const transport: CompanionBackend = {...base, containers: serial(base.containers), list: serial(base.list),
    history: serial(base.history), events: serial(base.events), submit: serial(base.submit)};
  return {state, conversation, transport};
}
function open(transport: CompanionTransport, options: {clock?: () => number; store?: Repository<CompanionState>; memory?: Repository<MemoryState>} = {}) {
  const clock = options.clock ?? Date.now;
  const store = options.store ?? repository(initialCompanion());
  const memory = new MemoryService(options.memory ?? repository(initialMemory()), digest, undefined, clock);
  const signals = {changed: 0};
  const core = new CompanionCore(store, memory, transport, clock, randomUUID, () => {signals.changed++;}, () => {});
  return {core, store, memory, signals};
}
const learned = (sequence: number, text: string, at = sequence) => ({conversationId: randomUUID(),
  turn: {id: randomUUID(), sequence, at, trigger: 'native' as const, text, reply: '好'}});
const page = (completed: CompanionEventPage['completed'], cursor = completed.length, id = epoch): CompanionEventPage =>
  ({epoch: id, cursor, revision: cursor, completed});

test('idle polls and repeated identical failures do not signal a change', async () => {
  let failure: string | undefined;
  const fake = native();
  const describe = fake.transport.describe;
  const {core, signals} = open({...fake.transport, describe: async () => {
    if (failure) throw new BackendError(failure);
    return describe();
  }});
  const polls = async (count: number) => {
    signals.changed = 0;
    for (let i = 0; i < count; i++) await core.refresh();
    return signals.changed;
  };
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  assert.equal(await polls(10), 0);
  fake.state.conversations = [{...fake.conversation, busy: true}];
  assert.equal(await polls(3), 1);
  fake.state.conversations = [{...fake.conversation, updatedAt: 1}];
  fake.state.turns = [learned(1, 'QA').turn];
  assert.ok(await polls(3) >= 1);
  assert.equal(core.view().turns.length, 1);
  failure = 'bridge-disconnected';
  assert.equal(await polls(5), 1);
  assert.equal(core.view().error, failure);
  failure = undefined;
  assert.ok(await polls(3) >= 1);
  assert.equal(core.view().error, undefined);
});

test('a state read in the middle of a poll is corrected, and a lasting error never flickers', async () => {
  let failing = true;
  const fake = native();
  const list = fake.transport.list;
  const {core, signals} = open({...fake.transport, list: async () => {
    if (failing) {await fake.state.hold; throw new BackendError('companion-native-history-gap');}
    return list();
  }});
  await core.refresh();
  const hold = gate();
  fake.state.hold = hold.opened;
  signals.changed = 0;
  const poll = core.refresh();
  await settle();
  assert.equal(core.view().error, 'companion-native-history-gap');
  hold.open();
  await poll;
  assert.equal(signals.changed, 0);
  failing = false;
  await core.refresh();
  assert.equal(signals.changed, 1);
  assert.equal(core.view().error, undefined);
});

test('a native send during a poll waits, then submits the text captured at the click exactly once', async () => {
  const fake = native();
  const {core, store} = open(fake.transport);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, '第一版');
  const hold = gate();
  fake.state.hold = hold.opened;
  const poll = core.refresh();
  await settle();
  const sending = core.send(slot);
  const repeated = core.send(slot);
  assert.equal(core.view().pending, 'sending');
  assert.equal(core.view().canSend, false);
  core.draft(slot, '等待中改寫');
  assert.equal(fake.state.submitted.length, 0);
  assert.equal(store.get().slots[0].pending, undefined);
  hold.open();
  await Promise.all([poll, sending, repeated]);
  assert.deepEqual(fake.state.submitted.map(input => input.text), ['第一版']);
  assert.equal(core.view().sendRejection, undefined);
  assert.equal(core.view().draft, '等待中改寫');
  assert.equal(core.view().pending, undefined);
});

test('a native send cancelled by a change during the wait is reported without dispatching', async () => {
  for (const change of ['busy', 'persona', 'container', 'offline'] as const) {
    const fake = native();
    let containers = [{id: containerId, kind: 'antigravity' as const, label: 'QA'}];
    const {core} = open({...fake.transport, containers: async () => containers});
    await core.refresh();
    const slot = change === 'container' ? core.newChat() : core.view().conversations[0].slot;
    await core.select(slot);
    core.draft(slot, '保留');
    const hold = gate();
    fake.state.hold = hold.opened;
    if (change === 'container') containers = [{...containers[0], id: randomUUID()}];
    // The new container is only seen by a poll that starts after the click.
    const poll = change === 'container' ? undefined : core.refresh();
    await settle();
    if (change === 'container') {
      const history = core.refresh();
      const sending = core.send(slot);
      hold.open();
      await Promise.all([history, sending]);
    } else {
      const sending = core.send(slot);
      if (change === 'busy') fake.state.conversations = [{...fake.conversation, busy: true}];
      if (change === 'persona') core.configure({tone: 'quiet'});
      if (change === 'offline') fake.state.hold = Promise.reject(new BackendError('bridge-disconnected'));
      if (change === 'offline') fake.state.conversations = [];
      hold.open();
      await Promise.all([poll, sending]);
    }
    assert.equal(fake.state.submitted.length, 0, change);
    assert.ok(core.view().sendRejection, change);
    assert.equal(core.view().draft, '保留', change);
    assert.equal(core.view().pending, undefined, change);
  }
});

test('older history and chat selection wait for a native poll instead of colliding with it', async () => {
  const fake = native();
  fake.state.turns = Array.from({length: 20}, (_, i) => learned(i + 1, 'QA').turn);
  const {core} = open(fake.transport);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  assert.equal(core.view().hasOlder, true);
  const hold = gate();
  fake.state.hold = hold.opened;
  const poll = core.refresh();
  await settle();
  const reads = [core.loadHistory(true), core.select(slot)];
  hold.open();
  await Promise.all([poll, ...reads]);
  assert.equal(core.view().error, undefined);
  assert.equal(core.view().canSend, true);
  assert.equal(core.view().turns.length, 20);
});

test('an accepted native send shows as sending until its lookup fails or the limit passes', async () => {
  let now = 1000;
  let phase: CompanionReceipt['phase'] = 'accepted';
  let lost = false;
  let receipt!: CompanionReceipt;
  const fake = native();
  const {core, store} = open({...fake.transport,
    submit: async (operationId, input) => {
      fake.state.submitted.push(input);
      return receipt = {operationId, conversationId: fake.conversation.id, turnId: randomUUID(), phase: 'accepted', status: 'unknown'};
    },
    receipt: async () => {
      if (lost) throw new BackendError('request-timeout', true);
      return {...receipt, phase};
    },
  }, {clock: () => now});
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, '等回覆');
  await core.send(slot);
  assert.equal(core.view().pending, 'sending');
  assert.equal(core.view().canSend, false);
  assert.equal(store.get().slots[0].pending?.unknown, true);
  await core.send(slot);
  phase = 'intent';
  await core.refresh();
  assert.equal(core.view().pending, 'unknown');
  phase = 'accepted';
  await core.refresh();
  assert.equal(core.view().pending, 'sending');
  lost = true;
  await core.refresh();
  assert.equal(core.view().pending, 'unknown');
  lost = false;
  await core.refresh();
  assert.equal(core.view().pending, 'sending');
  now += 10 * 60000;
  await core.refresh();
  assert.equal(core.view().pending, 'unknown');
  assert.equal(fake.state.submitted.length, 1);
});

test('typing is buffered in memory and saved by the timer, a state change or shutdown', async (t: TestContext) => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const store = repository(initialCompanion());
  const {core} = open(native().transport, {store});
  const slot = core.newChat();
  const type = (prefix: string) => {
    store.puts = 0;
    for (let i = 1; i <= 50; i++) core.draft(slot, prefix + i);
    assert.equal(store.puts, 0);
    assert.equal(core.view().draft, prefix + '50');
  };
  const saved = () => store.get().slots.find(row => row.id === slot)?.draft;
  type('計時');
  t.mock.timers.tick(1000);
  assert.equal(store.puts, 1);
  assert.equal(saved(), '計時50');
  type('切換');
  core.newChat();
  assert.equal(store.puts, 1);
  assert.equal(saved(), '切換50');
  await core.select(slot);
  type('設定');
  core.configure({tone: 'quiet'});
  assert.equal(saved(), '設定50');
  assert.equal(store.get().settings.tone, 'quiet');
  type('關閉');
  core.dispose();
  assert.equal(saved(), '關閉50');
  t.mock.timers.tick(5000);
  assert.equal(store.puts, 1);
});

test('a failed draft save keeps the text, reports it and tries again', (t: TestContext) => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const base = repository(initialCompanion());
  let failing = false;
  const {core} = open(native().transport, {store: {...base, put: next => {if (failing) throw Error('EPERM'); base.put(next);}}});
  const slot = core.newChat();
  failing = true;
  core.draft(slot, '別弄丟');
  t.mock.timers.tick(1000);
  assert.equal(core.view().error, 'companion-storage-unavailable');
  assert.equal(core.view().draft, '別弄丟');
  failing = false;
  t.mock.timers.tick(1000);
  assert.equal(base.get().slots[0].draft, '別弄丟');
});

test('a draft waiting to be saved never overwrites a file changed on disk', () => {
  const file = path.join(createTestDirectory(), 'settings.json');
  const {core} = open(native().transport, {store: fileRepository(file, initialCompanion, isCompanionState)});
  const slot = core.newChat();
  core.draft(slot, '尚未存檔');
  const newer = '{"version":2}';
  fs.writeFileSync(file, newer);
  core.dispose();
  assert.equal(fs.readFileSync(file, 'utf8'), newer);
});

test('only submissions get the long timeout, and preparation failures release the draft', async () => {
  const timeouts = new Map<string, number | undefined>();
  let code = '';
  let status: 'failed' | 'unknown' = 'failed';
  const remote = connectCompanion(async (op, _params, id, timeout) => {
    timeouts.set(op, timeout);
    return op === 'backend.v1.turns.submit' ? {apiVersion: 1, id: id!, status, code} :
      {apiVersion: 1, id: randomUUID(), status: 'confirmed', code: 'ok'};
  });
  const send = async () => {
    const fake = native();
    const {core} = open({...fake.transport, submit: remote.submit, receipt: remote.receipt});
    await core.refresh();
    const slot = core.view().conversations[0].slot;
    await core.select(slot);
    core.draft(slot, '保留');
    await core.send(slot);
    assert.equal(core.view().draft, '保留');
    return core.view();
  };
  for (code of ['companion-native-unavailable', 'companion-native-store-unavailable', 'companion-persona-file-conflict',
    'companion-persona-store-invalid', 'companion-memory-rule-file-conflict', 'companion-memory-rule-store-invalid']) {
    const view = await send();
    assert.equal(view.pending, undefined, code);
    assert.equal(view.sendRejection, code);
    assert.equal(view.canSend, true, code);
  }
  status = 'unknown';
  assert.equal((await send()).pending, 'unknown');
  status = 'failed';
  code = 'some-new-bridge-code';
  assert.equal((await send()).pending, 'unknown');
  assert.equal(timeouts.get('backend.v1.turns.submit'), 45000);
  assert.equal(timeouts.get('backend.v1.operations.get'), 3500);
});

test('a seventeenth memory syncs the newest sixteen and keeps native sending available', async () => {
  let written = -1;
  const snapshots: string[][] = [];
  const fake = native({
    memoryRuleStatus: async (_, {revision}) => revision === written ? {containerId, revision, state: 'written'} : undefined,
    applyMemoryRule: async (_, {revision, entries}) => {
      written = revision;
      snapshots.push(entries.map(entry => entry.text));
      return {containerId, revision, state: 'written'};
    },
  }, {memoryRule: live, events: closed});
  const {core, memory} = open(fake.transport);
  const texts = Array.from({length: 17}, (_, i) => '我喜歡' + String.fromCodePoint(0x4e00 + i));
  memory.consume(page(texts.map((text, i) => learned(i + 1, text))), true);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  await core.configureMemoryRule(true);
  assert.deepEqual(snapshots.at(-1), texts.slice(1));
  assert.equal(core.view().memoryRule?.status, 'written');
  assert.equal(core.view().memoryRule?.synced, 16);
  assert.equal(core.view().canSend, true);
  await core.forgetMemory(memory.state.entries[5].id);
  assert.deepEqual(snapshots.at(-1), texts.filter((_, i) => i !== 5));
  assert.equal(core.view().canSend, true);
});

test('a later explicit request relearns a forgotten or corrected memory while replays stay blocked', () => {
  const file = path.join(createTestDirectory(), 'memory.json');
  let now = 100;
  const load = () => new MemoryService(fileRepository(file, initialMemory, isMemoryState), digest, undefined, () => now);
  let memory = load();
  const texts = () => memory.state.entries.map(entry => entry.text);
  const consume = (text: string, at: number) => memory.consume(page([learned(1, text, at)], 1, randomUUID()), true);
  consume('我喜歡咖啡', 50);
  memory.forget(memory.state.entries[0].id);
  consume('記住：我喜歡咖啡', 100);
  consume('我喜歡咖啡', 200);
  assert.deepEqual(texts(), []);
  memory = load();
  consume('記住：我喜歡咖啡', 200);
  assert.deepEqual(texts(), ['我喜歡咖啡']);
  now = 300;
  memory.edit(memory.state.entries[0].id, '我喜歡紅茶');
  consume('記住：我喜歡咖啡', 250);
  assert.deepEqual(texts(), ['我喜歡紅茶']);
  consume('記住：我喜歡咖啡', 301);
  assert.deepEqual(texts(), ['我喜歡紅茶', '我喜歡咖啡']);
});

test('deletion times survive a restore, and a snapshot without them keeps blocking', () => {
  const key = digest('我喜歡咖啡');
  const older: MemoryState = {...initialMemory(), suppressed: [key], suppressedAt: {[key]: 100}};
  const newer: MemoryState = {...older, suppressedAt: {[key]: 300}};
  assert.deepEqual(restoreMemorySnapshot(older, newer, digest).suppressedAt, {[key]: 300});
  assert.deepEqual(restoreMemorySnapshot(newer, older, digest).suppressedAt, {[key]: 300});
  const legacy: MemoryState = {...initialMemory(), suppressed: [key]};
  assert.ok(isMemoryState(legacy));
  assert.ok(!('suppressedAt' in restoreMemorySnapshot(legacy, legacy, digest)));
  assert.ok(!isMemoryState({...legacy, suppressedAt: {[key]: -1}}));
  assert.ok(!isMemoryState({...legacy, suppressedAt: {'我喜歡咖啡': 1}}));
  const memory = new MemoryService(repository(legacy), digest, undefined, () => 1);
  memory.consume(page([learned(1, '記住：我喜歡咖啡', 1000)]), true);
  assert.equal(memory.state.entries.length, 0);
});

test('a native chat missing from a current list can be removed locally', async () => {
  const fake = native();
  const {core, store} = open(fake.transport);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  assert.equal(core.view().canRemove, false);
  await assert.rejects(core.remove(slot), /無法刪除/);
  fake.state.conversations = [];
  fake.state.histories = 0;
  await core.refresh();
  await core.refresh();
  await core.loadHistory();
  assert.equal(fake.state.histories, 0);
  assert.equal(core.view().error, undefined);
  assert.equal(core.view().unavailable, true);
  assert.equal(core.view().canSend, false);
  assert.equal(core.view().canRemove, true);

  // A failed list proves nothing, and neither does a chat that came back.
  fake.state.hold = Promise.reject(new BackendError('bridge-disconnected'));
  await core.refresh();
  assert.equal(core.view().canRemove, false);
  fake.state.hold = undefined;
  await core.refresh();
  assert.equal(core.view().canRemove, true);
  fake.state.conversations = [fake.conversation];
  await assert.rejects(core.remove(slot), /無法刪除/);
  assert.equal(store.get().slots.length, 1);

  fake.state.conversations = [];
  await core.refresh();
  await core.remove(slot);
  assert.deepEqual(store.get().slots, []);
});

test('a chat created after the last list, or with an unresolved send, is not treated as missing', async () => {
  const fake = native();
  const created = {...fake.conversation, id: randomUUID(), nativeCid: randomUUID()};
  fake.state.conversations = [];
  const hold = gate();
  const {core} = open({...fake.transport,
    submit: async operationId => ({operationId, conversationId: created.id, turnId: randomUUID(), phase: 'accepted', status: 'unknown'}),
    receipt: async operationId => ({operationId, conversationId: created.id, turnId: randomUUID(), phase: 'intent', status: 'unknown'}),
  });
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '首訊');
  fake.state.hold = hold.opened;
  const sending = core.send(slot);
  await settle();
  assert.equal(core.view().unavailable, undefined);
  hold.open();
  await sending;
  await core.refresh();
  assert.equal(core.view().unavailable, true);
  assert.equal(core.view().canRemove, false);
});

test('a submit whose response was lost is released only by a proven rejection', async () => {
  let answer: (id: string) => unknown = () => undefined;
  const submitted: string[] = [];
  const remote = connectCompanion(async (op, params, id = randomUUID()) => {
    if (op === 'backend.v1.turns.submit') {
      submitted.push(id);
      return {apiVersion: 1, id, status: 'unknown', code: 'request-timeout'};
    }
    return {apiVersion: 1, id, status: 'confirmed', code: 'ok', value: answer((params as {id: string}).id)};
  });
  const fake = native();
  const {core, store} = open({...fake.transport, submit: remote.submit, receipt: remote.receipt});
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, '保留');
  await core.send(slot);
  assert.equal(core.view().pending, 'unknown');
  const rejection = (operationId: string) => ({operationId, rejectedBeforeDispatch: true, code: 'companion-client-disconnected'});
  for (const invalid of [() => rejection(randomUUID()), (id: string) => ({...rejection(id), rejectedBeforeDispatch: false}),
    (id: string) => ({...rejection(id), phase: 'accepted'})]) {
    answer = invalid;
    await core.refresh();
    assert.equal(core.view().pending, 'unknown');
    assert.equal(core.view().error, 'companion-response-invalid');
  }
  answer = rejection;
  await core.refresh();
  assert.equal(core.view().error, undefined);
  assert.equal(core.view().pending, undefined);
  assert.equal(core.view().draft, '保留');
  assert.equal(core.view().sendRejection, 'companion-client-disconnected');
  assert.equal(core.view().canSend, true);
  assert.equal(submitted.length, 1);

  // A stored receipt outranks a later claim that nothing was saved.
  answer = () => undefined;
  await core.send(slot);
  answer = operationId => ({operationId, conversationId: fake.conversation.id, turnId: randomUUID(), phase: 'intent', status: 'unknown'});
  await core.refresh();
  answer = rejection;
  await core.refresh();
  assert.equal(core.view().pending, 'unknown');
  assert.ok(store.get().slots[0].pending);
  assert.equal(submitted.length, 2);
});

test('a restore keeps a relearned memory unless the current file deleted it later', () => {
  const key = digest('我喜歡咖啡');
  const {turn, conversationId} = learned(1, '記住：我喜歡咖啡', 200);
  const backup: MemoryState = {...initialMemory(), suppressed: [key], suppressedAt: {[key]: 100}, processed: [turn.id],
    entries: [{id: turn.id, text: '我喜歡咖啡', kind: 'user-statement', revision: 1, source: {conversationId, turnId: turn.id}}]};
  const restored = (current: Partial<MemoryState>) => restoreMemorySnapshot({...initialMemory(), ...current}, backup, digest).entries.length;
  assert.equal(restored({}), 1);
  assert.equal(restored({suppressed: [key], suppressedAt: {[key]: 100}}), 1);
  assert.equal(restored({suppressed: [key], suppressedAt: {[key]: 50}}), 1);
  assert.equal(restored({suppressed: [key], suppressedAt: {[key]: 300}}), 0);
  assert.equal(restored({suppressed: [key]}), 0);
  assert.equal(restored({forgotten: [turn.id]}), 0);
});

test('a local removal waits for native work and then checks a fresh list', async () => {
  for (const outcome of ['listed', 'failed', 'missing'] as const) {
    const fake = native();
    const other: CompanionConversation = {...fake.conversation, id: randomUUID(), nativeCid: randomUUID()};
    fake.state.conversations = [fake.conversation, other];
    const hold = gate();
    let held = false;
    const history = fake.transport.history;
    const {core, store} = open({...fake.transport, history: async (id, before) => {if (held) await hold.opened; return history(id, before);}});
    await core.refresh();
    const slots = store.get().slots;
    const slot = slots.find(row => row.conversationId === fake.conversation.id)!.id;
    await core.select(slot);
    core.draft(slot, '別弄丟');
    fake.state.conversations = [other];
    await core.refresh();
    held = true;
    const reading = core.select(slots.find(row => row.conversationId === other.id)!.id);
    await settle();
    if (outcome === 'listed') fake.state.conversations = [fake.conversation, other];
    if (outcome === 'failed') {
      fake.state.hold = Promise.reject(new BackendError('bridge-disconnected'));
      fake.state.hold.catch(() => {});
    }
    const removal = core.remove(slot).then(() => true, () => false);
    await settle();
    assert.ok(store.get().slots.some(row => row.id === slot));
    hold.open();
    await reading;
    assert.equal(await removal, outcome === 'missing', outcome);
    assert.equal(store.get().slots.find(row => row.id === slot)?.draft, outcome === 'missing' ? undefined : '別弄丟', outcome);
  }
});

test('writing the persona takes its turn behind native reads and ahead of later sends', async () => {
  const hold = gate();
  let held = false;
  const order: string[] = [];
  const fake = native({
    history: async () => {
      if (held) {order.push('history'); await hold.opened;}
      return {conversation: fake.conversation, turns: []};
    },
    submit: async operationId => {
      order.push('submit');
      return {operationId, conversationId: fake.conversation.id, turnId: randomUUID(), phase: 'finished', status: 'confirmed'};
    },
  }, {persona: live});
  const {core} = open({...fake.transport, applyPersona: async (_, {revision}) => {
    if (fake.state.working) throw new BackendError('client-busy');
    fake.state.working = true;
    order.push('persona');
    await settle();
    fake.state.working = false;
    return {containerId, revision, state: 'written'};
  }});
  await core.refresh();
  await core.applyPersona();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, 'QA');
  order.length = 0;
  held = true;
  const reading = core.select(slot);
  await settle();
  const writing = core.applyPersona();
  const sending = core.send(slot);
  await settle();
  assert.deepEqual(order, ['history']);
  held = false;
  hold.open();
  await Promise.all([reading, writing, sending]);
  assert.deepEqual(order, ['history', 'persona', 'submit']);
  assert.equal(core.view().error, undefined);
  assert.equal(core.view().sendRejection, undefined);

  held = true;
  const stale = core.applyPersona();
  core.configure({tone: 'quiet'});
  await assert.rejects(stale, /已變更/);
});

test('a hidden pet polls slowly and returns to the fast cadence when it is shown', async (t: TestContext) => {
  const data = createTestDirectory();
  const store = initialCompanion();
  store.settings.enabled = true;
  fs.mkdirSync(path.join(data, 'companion'));
  fs.writeFileSync(path.join(data, 'companion/settings-and-drafts.json'), JSON.stringify(store));
  t.mock.timers.enable({apis: ['setInterval']});
  const original = bridge.request;
  let polls = 0;
  (bridge as {request: unknown}).request = async (_op: string, _params: unknown, id = randomUUID()) => {
    polls++;
    return {apiVersion: 1, id, status: 'failed', code: 'bridge-unavailable'};
  };
  t.after(() => {(bridge as {request: unknown}).request = original;});
  let shown = false, panel = false;
  const host = new CompanionHost(data, {changed: () => {}, reaction: () => {}, report: () => {},
    idle: () => ({visible: shown, blocked: false}), visible: () => panel});
  t.after(() => host.dispose());
  const run = async (ticks: number) => {
    polls = 0;
    for (let i = 0; i < ticks; i++) {t.mock.timers.tick(2000); await settle();}
    return polls;
  };
  assert.equal(await run(16), 2);
  shown = true;
  assert.equal(await run(5), 5);
  shown = false;
  panel = true;
  assert.equal(await run(5), 5);
});

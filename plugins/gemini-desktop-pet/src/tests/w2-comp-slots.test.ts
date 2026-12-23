import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {BackendError, type CompanionConversation, type CompanionReceipt, type TurnInput} from '../../pet/bridge-sdk/companion-contract';
import {CompanionCore, initialCompanion, type CompanionTransport} from '../companion/core';
import {initialMemory, MemoryService} from '../companion/memory';

const containerId = randomUUID();
const live = {supported: true, health: 'ready', verification: 'live-validated'} as const;
const closed = {supported: false, health: 'unavailable', verification: 'unverified'} as const;
function repository<T>(value: T) {
  return {get: () => value, assertCurrent: () => {}, put: (next: T) => {value = next;}};
}
const chat = (title: string): CompanionConversation => ({id: randomUUID(), nativeCid: randomUUID(), containerId, title, updatedAt: 0});

function open(conversations: CompanionConversation[]) {
  const state = {conversations, submitted: [] as Array<{id: string; input: TurnInput}>, receipt: undefined as CompanionReceipt | undefined};
  const transport: CompanionTransport = {
    describe: async () => ({version: 1, kind: 'antigravity', code: 'fixture', capabilities: {create: live, send: live, history: live,
      receipt: live, events: live, sync: live, persona: closed, remove: closed}}),
    containers: async () => [{id: containerId, kind: 'antigravity', label: 'QA'}],
    list: async () => state.conversations,
    history: async id => {
      const conversation = state.conversations.find(row => row.id === id)!;
      if (conversation.unavailable) throw new BackendError('companion-native-history-gap');
      return {conversation, turns: []};
    },
    remove: async () => assert.fail('native chats are never removed remotely'),
    receipt: async () => state.receipt,
    events: async () => ({epoch: containerId, cursor: 0, revision: 0, completed: []}),
    submit: async (id, input) => {
      state.submitted.push({id, input});
      throw new BackendError('request-timeout', true);
    },
  };
  const store = repository(initialCompanion());
  const core = new CompanionCore(store, new MemoryService(repository(initialMemory()), text => text, undefined, Date.now), transport,
    Date.now, randomUUID, () => {}, () => {});
  const slotOf = (id: string) => store.get().slots.find(slot => slot.conversationId === id)!.id;
  return {state, store, core, slotOf};
}

test('a chat listed as unavailable refuses sends without pausing the other chats', async () => {
  const good = chat('正常'), bad = {...chat('無法讀取'), unavailable: true};
  const {state, core, slotOf} = open([good, bad]);
  await core.refresh();
  await core.select(slotOf(bad.id));
  core.draft(slotOf(bad.id), '保留');
  for (let poll = 0; poll < 2; poll++) {
    assert.equal(core.view().canSend, false);
    assert.equal(core.view().draft, '保留');
    assert.equal(core.view().error, 'companion-native-history-gap');
    await core.refresh();
  }
  await assert.rejects(core.send(slotOf(bad.id)), /目前無法傳送/);
  assert.equal(state.submitted.length, 0);
  // The failed read just before must not have cost this chat its synchronized state.
  await core.loadHistory();
  const reading = core.select(slotOf(good.id));
  assert.equal(core.view().canSend, true);
  await reading;
  state.conversations = [good, {...bad, unavailable: undefined}];
  await core.select(slotOf(bad.id));
  await core.refresh();
  assert.equal(core.view().canSend, true);
  assert.equal(core.view().error, undefined);
});

test('a failed creation the Bridge does not list frees its draft for a new chat', async () => {
  // Reading the receipt of a mapped creation is what makes the Bridge list its chat.
  for (const [name, listed, created] of [['missing', false, true], ['mapped', true, true], ['existing chat', false, false]] as const) {
    const {state, store, core} = open([]);
    await core.refresh();
    const slot = core.newChat();
    core.draft(slot, '首訊');
    await core.send(slot);
    assert.equal(core.view().pending, 'unknown', name);
    const conversation = chat('首訊');
    const receipt = {operationId: state.submitted[0].id, conversationId: conversation.id, turnId: randomUUID(),
      ...(created ? {candidateNativeCid: conversation.nativeCid} : {})};
    state.receipt = {...receipt, phase: 'intent', status: 'unknown'};
    await core.refresh();
    assert.equal(store.get().slots[0].conversationId, conversation.id, name);
    assert.equal(core.view().pending, 'unknown', name);
    state.receipt = {...receipt, phase: 'finished', status: 'failed'};
    await core.refresh();
    assert.equal(store.get().slots[0].conversationId, conversation.id, name);
    if (listed) state.conversations = [conversation];
    await core.refresh();
    assert.equal(core.view().pending, undefined, name);
    assert.equal(core.view().draft, '首訊', name);
    assert.equal(core.view().replyFailed, true, name);
    assert.equal(store.get().slots.length, 1, name);
    const freed = !listed && created;
    assert.equal(store.get().slots[0].conversationId, freed ? undefined : conversation.id, name);
    assert.equal(core.view().canSend, freed || listed, name);
    assert.equal(state.submitted.length, 1, name);
    if (!freed) continue;
    await core.send(slot);
    assert.equal(state.submitted.length, 2);
    assert.notEqual(state.submitted[1].id, state.submitted[0].id);
    assert.deepEqual(state.submitted[1].input.target, {containerId});
  }
});

test('missing, unknown and failed answers never pass for a proven rejection', async () => {
  const conversation = chat('正常');
  const {state, core, slotOf} = open([conversation]);
  await core.refresh();
  const slot = slotOf(conversation.id);
  await core.select(slot);
  core.draft(slot, '保留');
  await core.send(slot);
  const receipt = {operationId: state.submitted[0].id, conversationId: conversation.id, turnId: randomUUID()};
  for (const answer of [undefined, {...receipt, phase: 'intent', status: 'unknown'}] as const) {
    state.receipt = answer;
    await core.refresh();
    assert.equal(core.view().pending, 'unknown');
    assert.equal(core.view().canSend, false);
  }
  state.receipt = {...receipt, phase: 'finished', status: 'failed'};
  await core.refresh();
  assert.equal(core.view().pending, undefined);
  assert.equal(core.view().draft, '保留');
  assert.equal(core.view().replyFailed, true);
  assert.equal(core.view().sendRejection, undefined);
  assert.equal(state.submitted.length, 1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {createTestDirectory} from './scratch';
import {BackendError, companionPrompts, PAGE_SIZE, type CompanionDescription, type CompanionEventPage,
  type CompanionHistory, type CompanionReceipt, type CompanionTurn, type MemoryRuleSnapshot, type TurnInput} from '../../pet/bridge-sdk/companion-contract';
import {connectCompanion} from '../companion/backend';
import {CompanionCore, initialCompanion, isCompanionState, type CompanionTransport} from '../companion/core';
import {initialMemory, isMemoryState, MemoryService, restoreMemorySnapshot} from '../companion/memory';
import {hitPart, validHitRegions} from '../companion/presentation';
import {fileRepository, type Repository} from '../companion/storage';

function repository<T>(value: T): Repository<T> {
  return {get: () => value, put: next => {value = next;}, assertCurrent: () => {}};
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const containerId = randomUUID();
const epoch = randomUUID();
const ready = {visible: true, editing: false, blocked: false};

function backend(overrides: Partial<CompanionTransport> = {}): CompanionTransport {
  const available = {supported: true, health: 'ready', verification: 'offline'} as const;
  return {
    describe: async () => ({
      version: 1, kind: 'mock', code: 'mock-ready',
      capabilities: {create: available, send: available, history: available, receipt: available, events: available,
        persona: available, remove: available, sync: {supported: false, health: 'unavailable', verification: 'unverified'}},
    }),
    containers: async () => [{id: containerId, kind: 'mock', label: '測試'}],
    list: async () => [],
    events: async () => ({epoch, cursor: 0, revision: 0, completed: []}),
    submit: async () => {throw Error('Unexpected submit');},
    receipt: async () => undefined,
    remove: async () => {},
    history: async id => ({conversation: {id, containerId, title: '測試', updatedAt: 0}, turns: []}),
    ...overrides,
  };
}
function fixture(transport: CompanionTransport, clock = () => Date.now(), store = repository(initialCompanion())) {
  const memory = new MemoryService(repository(initialMemory()), digest);
  return {store, memory, core: new CompanionCore(store, memory, transport, clock, randomUUID, () => {}, () => {})};
}

test('capability outages keep the original receipt, usable history, and the next draft independent', async () => {
  const conversation = {id: randomUUID(), containerId, title: 'QA', updatedAt: 0};
  const turn: CompanionTurn = {id: randomUUID(), sequence: 1, at: 0, trigger: 'text', text: 'QA 輸入', reply: 'QA 回覆'};
  let receipt: CompanionReceipt | undefined;
  let historyDown = false;
  const checked: string[] = [];
  const description = await backend().describe();
  const unavailable = {supported: true, health: 'unavailable', verification: 'offline'} as const;
  const transport = backend({
    describe: async () => description,
    list: async () => {
      if (historyDown) throw new BackendError('history-unavailable');
      return [conversation];
    },
    history: async () => ({conversation, turns: [turn]}),
    submit: async id => {
      receipt = {operationId: id, conversationId: conversation.id, turnId: turn.id, phase: 'accepted', status: 'pending'};
      return receipt;
    },
    receipt: async id => {checked.push(id); return receipt;},
  });
  const {core} = fixture(transport);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, 'QA 輸入');
  await core.send(slot);
  core.draft(slot, '下一筆草稿');
  assert.ok(receipt);
  const original = receipt.operationId;
  receipt = {...receipt, phase: 'finished', status: 'confirmed'};
  description.capabilities.send = unavailable;
  historyDown = true;
  checked.length = 0;
  await core.refresh();
  assert.deepEqual(checked, [original]);
  assert.deepEqual(core.view().turns, [turn]);
  assert.equal(core.view().pending, undefined);
  assert.equal(core.view().draft, '下一筆草稿');
  assert.equal(core.view().canSend, false);
  assert.equal(core.view().error, 'history-unavailable');
});

test('ready but unverified native send leaves both new and existing drafts editable without submitting', async () => {
  const conversation = {id: randomUUID(), containerId, title: 'QA', updatedAt: 0};
  const local = await backend().describe();
  const readyVerified = {supported: true, health: 'ready', verification: 'live-validated'} as const;
  const description: CompanionDescription = {...local, kind: 'antigravity', capabilities: {
    ...local.capabilities, create: readyVerified, receipt: readyVerified, history: readyVerified,
    send: {...readyVerified, verification: 'unverified'},
  }};
  const {core} = fixture(backend({
    describe: async () => description,
    list: async () => [conversation],
    submit: async () => assert.fail('unverified send'),
  }));
  await core.refresh();
  for (const id of [core.view().conversations[0].slot, core.newChat()]) {
    await core.select(id);
    core.draft(id, '本機草稿');
    await assert.rejects(core.send(id), /草稿已保留/);
    assert.equal(core.view().canSend, false);
    assert.equal(core.view().draft, '本機草稿');
  }
});

test('writing a native persona does not acknowledge a newer local version saved during the request', async () => {
  const local = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const description: CompanionDescription = {...local, kind:'antigravity', capabilities:{...local.capabilities,
    persona:live, create:live, send:live, receipt:live}};
  const written: number[] = [];
  let complete!: () => void;
  const {core} = fixture(backend({
    describe:async () => description,
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    applyPersona:async (id, persona) => {
      assert.equal(id, containerId);
      written.push(persona.revision);
      await new Promise<void>(resolve => {complete = resolve;});
      return {containerId, revision:persona.revision, state:'written'};
    },
  }));
  await core.refresh();
  core.newChat();
  assert.equal(core.view().canSend, false);
  const pending = core.applyPersona();
  await new Promise(resolve => setImmediate(resolve));
  core.configure({tone:'playful', instructions:'新版角色指引'});
  complete();
  await pending;
  assert.equal(core.view().personaWritten, undefined);
  assert.equal(core.view().canSend, false);
  const current = core.applyPersona();
  await new Promise(resolve => setImmediate(resolve));
  complete();
  await current;
  assert.deepEqual(written, [1,2]);
  assert.deepEqual(core.view().personaWritten, {containerId, revision:2, state:'written'});
  assert.equal(core.view().canSend, true);
});

test('native persona status restores sending after restart and drops confirmation after a rule edit', async () => {
  const local = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const description: CompanionDescription = {...local, kind:'antigravity', capabilities:{...local.capabilities,
    persona:live, personaStatus:live, create:live, send:live, receipt:live}};
  const written = {containerId, revision:1, state:'written'} as const;
  let ruleMatches = false;
  let applyCalls = 0;
  let statusCalls = 0;
  let delayStatus = false;
  let releaseStatus!: () => void;
  let startedStatus!: () => void;
  const readStarted = new Promise<void>(resolve => {startedStatus = resolve;});
  const transport = backend({
    describe:async () => description,
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    applyPersona:async () => {applyCalls++; ruleMatches = true; return written;},
    personaStatus:async (id, persona) => {
      assert.equal(id, containerId);
      assert.equal(persona.revision, 1);
      statusCalls++;
      const result = ruleMatches ? written : undefined;
      if (delayStatus) await new Promise<void>(resolve => {releaseStatus = resolve; startedStatus();});
      return result;
    },
  });
  const {core, store} = fixture(transport);
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '重啟後保留草稿');
  await core.applyPersona();
  core.dispose();
  const {core:restarted} = fixture(transport, Date.now, store);
  await restarted.refresh();
  assert.deepEqual(restarted.view().personaWritten, written);
  assert.equal(restarted.view().canSend, true);
  ruleMatches = false;
  await restarted.refresh();
  assert.equal(restarted.view().personaWritten, undefined);
  assert.equal(restarted.view().canSend, false);
  assert.equal(restarted.view().draft, '重啟後保留草稿');
  delayStatus = true;
  const stale = restarted.refresh();
  await readStarted;
  const update = restarted.applyPersona();
  assert.equal(applyCalls, 1, 'Persona apply waits for the in-flight Bridge read');
  releaseStatus();
  await Promise.all([stale, update]);
  assert.deepEqual(restarted.view().personaWritten, written);
  assert.equal(restarted.view().canSend, true);
  assert.equal(applyCalls, 2);
  assert.equal(statusCalls, 4);
});

test('saved instructions stay local when the native connection has no persona rule to carry them', async () => {
  const local = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const persona = {supported:false, health:'unavailable', verification:'unverified'} as const;
  for (const native of [true, false]) {
    const observed: TurnInput['persona'][] = [];
    const {core} = fixture(backend({
      describe:async () => native ? {...local, kind:'antigravity', capabilities:{...local.capabilities,
        persona, create:live, send:live, receipt:live}} : {...local, capabilities:{...local.capabilities, persona}},
      containers:async () => [{id:containerId, kind:native ? 'antigravity' : 'mock', label:'QA'}],
      submit:async (operationId, input) => {
        observed.push(input.persona);
        // The Bridge refuses instructions that it has no workspace rule for.
        if (native && input.persona.instructions) throw new BackendError('companion-invalid-input');
        return {operationId, conversationId:randomUUID(), turnId:randomUUID(), phase:'finished', status:'confirmed'};
      },
    }));
    await core.refresh();
    core.configure({instructions:'叫我小雪'});
    const slot = core.newChat();
    core.draft(slot, '早安');
    assert.equal(core.view().canSend, true);
    await core.send(slot);
    assert.deepEqual(observed, [{tone:'warm', instructions:native ? '' : '叫我小雪', revision:2}]);
    assert.equal(core.view().sendRejection, undefined);
    assert.equal(core.view().draft, '');
    assert.equal(core.settings.instructions, '叫我小雪');
  }
});
test('changing the persona reports why sending is blocked until the rule is written again', async () => {
  const local = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  let written = 0;
  const {core} = fixture(backend({
    describe:async () => ({...local, kind:'antigravity', capabilities:{...local.capabilities,
      persona:live, personaStatus:live, create:live, send:live, receipt:live}}),
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    applyPersona:async (_, persona) => {
      written = persona.revision;
      return {containerId, revision:written, state:'written'};
    },
    personaStatus:async (_, persona) => persona.revision === written ? {containerId, revision:written, state:'written'} : undefined,
  }));
  assert.equal(core.view().sendBlocked, undefined);
  await core.refresh();
  core.newChat();
  assert.equal(core.view().sendBlocked, 'persona-not-written');
  await core.applyPersona();
  assert.equal(core.view().sendBlocked, undefined);
  assert.equal(core.view().canSend, true);
  for (const tone of ['playful', 'warm'] as const) {
    core.configure({tone});
    await core.refresh();
    assert.equal(core.view().canSend, false);
    assert.equal(core.view().sendBlocked, 'persona-not-written');
  }
  await core.applyPersona();
  assert.equal(core.view().sendBlocked, undefined);
  assert.equal(core.view().canSend, true);
});
test('native memory is only sent when the backend specifically supports verified memory context', async () => {
  const description = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const capabilities: CompanionDescription['capabilities'] = {...description.capabilities,
    send:live, create:live, receipt:live, persona:{supported:false, verification:'unverified', health:'unavailable'}};
  const observed: string[][] = [];
  const {core,memory} = fixture(backend({
    describe:async () => ({...description, kind:'antigravity', capabilities:{...capabilities}}),
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    submit:async (operationId, input) => {
      observed.push(input.memories);
      return {operationId, conversationId:randomUUID(), turnId:randomUUID(), phase:'finished', status:'confirmed'};
    },
  }));
  const turn = {id:randomUUID(), sequence:1, at:1, trigger:'native' as const, text:'我喜歡雨天喝茶', reply:'知道了'};
  const explicit = {...turn, id:randomUUID(), sequence:2, text:'記住：我偏好無糖烏龍茶'};
  const conversationId = randomUUID();
  memory.consume({epoch, revision:2, cursor:2, completed:[
    {conversationId, turn}, {conversationId, turn:explicit},
  ]},true);
  for (const mode of ['absent','unverified','live-validated'] as const) {
    capabilities.memoryContext = mode === 'absent' ? undefined : {...live, verification:mode};
    await core.refresh();
    const slot = core.newChat();
    core.draft(slot,'雨天喝什麼？');
    await core.send(slot);
  }
  for (const query of ['請問海豚如何溝通？', '你還記得我喜歡哪部電影嗎？', '猜猜我偏好哪種電影？', '下星期天會有活動嗎？']) {
    const unrelated = core.newChat();
    core.draft(unrelated,query);
    await core.send(unrelated);
  }
  const related = core.newChat();
  core.draft(related,'有無糖烏龍的推薦嗎？');
  await core.send(related);
  memory.forget(turn.id);
  const afterForget = core.newChat();
  core.draft(afterForget,'雨天喝什麼？');
  await core.send(afterForget);
  assert.deepEqual(observed,[[],[],['我喜歡雨天喝茶'],[],[],[],[],['我偏好無糖烏龍茶'],[]]);
});

test('native send with unverified memory skips the index and still checks the memory snapshot', async () => {
  const directory = createTestDirectory();
  const memoryFile = path.join(directory, 'memory.json');
  const memory = new MemoryService(fileRepository(memoryFile, initialMemory, isMemoryState), digest, {
    lookup: () => assert.fail('unverified memory must not reach the index'),
  });
  const turn = {id:randomUUID(), sequence:1, at:1, trigger:'native' as const, text:'我喜歡無糖烏龍', reply:'收到'};
  memory.consume({epoch, cursor:1, revision:1, completed:[{conversationId:randomUUID(), turn}]}, true);
  const local = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const description: CompanionDescription = {...local, kind:'antigravity', capabilities:{...local.capabilities,
    create:live, send:live, receipt:live, persona:{supported:false, verification:'unverified', health:'unavailable'},
    memoryContext:{...live, verification:'unverified'}}};
  const submissions: string[][] = [];
  const transport = backend({
    describe:async () => description,
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    submit:async (operationId, input) => {
      submissions.push(input.memories);
      return {operationId, conversationId:randomUUID(), turnId:randomUUID(), phase:'finished', status:'confirmed'};
    },
  });
  const core = new CompanionCore(repository(initialCompanion()), memory, transport, Date.now, randomUUID, () => {}, () => {});
  await core.refresh();
  const first = core.newChat();
  core.draft(first, '可以推薦無糖烏龍嗎？');
  await core.send(first);
  assert.deepEqual(submissions, [[]]);

  const second = core.newChat();
  core.draft(second, '保留草稿');
  const newerSnapshot = '{"version":2}';
  fs.writeFileSync(memoryFile, newerSnapshot);
  await assert.rejects(core.send(second), /陪伴資料已在磁碟上變更/);
  assert.deepEqual(submissions, [[]]);
  assert.equal(core.view().draft, '保留草稿');
  assert.equal(core.view().pending, undefined);
  assert.equal(fs.readFileSync(memoryFile, 'utf8'), newerSnapshot);
});

test('late receipt clears only the submitted draft version and preserves the newly selected chat', async () => {
  let resolve!: (receipt: CompanionReceipt) => void;
  let operation = '';
  const transport = backend({submit(id, input) {
    operation = id;
    assert.equal(input.persona.tone, 'warm');
    return new Promise(done => {resolve = done;});
  }});
  const {core} = fixture(transport);
  await core.refresh();
  const old = core.newChat();
  core.draft(old, '第一次');
  const sending = core.send(old);
  core.configure({tone: 'quiet'});
  const current = core.newChat();
  core.draft(current, '新視窗草稿');
  core.draft(old, '後續補充');
  resolve({operationId: operation, conversationId: randomUUID(), turnId: randomUUID(), status: 'confirmed', phase: 'finished'});
  await sending;
  assert.equal(core.view().selected, current);
  assert.equal(core.view().draft, '新視窗草稿');
  await core.select(old);
  assert.equal(core.view().draft, '後續補充');
  assert.equal(core.view().pending, undefined);
});

test('unknown first send after restart looks up the original ID and never sends again', async () => {
  let sent: string | undefined;
  const checked: string[] = [];
  const transport = backend({
    submit: async id => {sent = id; throw new BackendError('disconnected', true);},
    receipt: async id => {checked.push(id); return undefined;},
  });
  const {core, store} = fixture(transport);
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '保留這段');
  await core.send(slot);
  assert.equal(core.view().pending, 'unknown');
  assert.equal(core.hasPendingOperation, true);
  core.dispose();
  checked.length = 0;
  const restarted = fixture(backend({...transport, submit: async () => {assert.fail('replayed a mutation');}}), Date.now, store).core;
  await restarted.refresh();
  await restarted.send(slot);
  assert.deepEqual(checked, [sent]);
  assert.equal(restarted.view().draft, '保留這段');
  assert.equal(restarted.view().pending, 'unknown');
  assert.equal(restarted.hasPendingOperation, true);
});

test('recovered completion must match the accepted turn and conversation', async () => {
  const conversationId = randomUUID(), turnId = randomUUID();
  let receipt: CompanionReceipt | undefined;
  const checked: string[] = [];
  const removed: string[] = [];
  const transport = backend({
    submit: async id => {
      receipt = {operationId: id, conversationId, turnId, status: 'pending', phase: 'accepted'};
      return receipt;
    },
    receipt: async id => {checked.push(id); return receipt;},
    remove: async id => {removed.push(id);},
  });
  const {core, store} = fixture(transport);
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '這一筆只送一次');
  await core.send(slot);
  assert.equal(core.view().pending, 'sending');
  assert.equal(store.get().slots[0].pending?.turnId, turnId);
  core.dispose();
  const accepted = receipt!;
  const restarted = fixture({...transport, submit: async () => assert.fail('resubmitted on recovery')}, Date.now, store).core;
  checked.length = 0;
  receipt = {...accepted, turnId: randomUUID(), status: 'confirmed', phase: 'finished'};
  await restarted.refresh();
  assert.equal(restarted.view().pending, 'unknown');
  assert.equal(restarted.view().draft, '這一筆只送一次');
  assert.equal(restarted.view().canRemove, false);
  await assert.rejects(restarted.remove(slot), /請先確認原操作結果/);
  assert.deepEqual(removed, []);
  assert.equal(store.get().slots[0].pending?.id, accepted.operationId);
  receipt = {...accepted, conversationId: randomUUID(), status: 'confirmed', phase: 'finished'};
  await restarted.refresh();
  assert.equal(restarted.view().pending, 'unknown');
  receipt = accepted;
  await restarted.refresh();
  assert.equal(restarted.view().pending, 'unknown');
  assert.equal(store.get().slots[0].conversationId, conversationId);
  receipt = {...accepted, status: 'confirmed', phase: 'finished'};
  await restarted.refresh();
  assert.equal(restarted.view().pending, undefined);
  assert.equal(restarted.view().draft, '');
  assert.deepEqual(checked, Array(4).fill(accepted.operationId));
  assert.equal(restarted.view().canRemove, true);
  await restarted.remove(slot);
  assert.deepEqual(removed, [conversationId]);
});

test('a recovered first message failure keeps the original conversation and draft for a manual send', async () => {
  const conversationId = randomUUID(), nativeCid = randomUUID(), turnId = randomUUID();
  let initialId: string | undefined;
  let failed: CompanionReceipt | undefined;
  const transport = backend({
    submit: async id => {
      initialId = id;
      throw new BackendError('bridge-disconnected', true);
    },
    receipt: async id => {
      assert.equal(id, initialId);
      return failed;
    },
    list: async () => failed ? [{id:conversationId, nativeCid, containerId, updatedAt:0, title:'碎碎念'}] : [],
  });
  const {core,store} = fixture(transport);
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '首訊草稿');
  await core.send(slot);
  assert.equal(core.view().pending, 'unknown');
  core.dispose();

  failed = {operationId:initialId!, conversationId, candidateNativeCid:nativeCid, turnId, status:'failed', phase:'finished'};
  let sends = 0;
  const {core:restarted} = fixture({...transport, submit:async (id, input) => {
    sends++;
    assert.notEqual(id, initialId);
    assert.deepEqual(input.target, {conversationId});
    assert.equal(input.text, '首訊草稿');
    return {operationId:id, conversationId, turnId:randomUUID(), status:'confirmed', phase:'finished'};
  }}, Date.now, store);
  await restarted.refresh();
  assert.equal(restarted.view().pending, undefined);
  assert.equal(restarted.view().draft, '首訊草稿');
  assert.equal(restarted.view().replyFailed, true);
  assert.equal(restarted.view().canSend, true);
  assert.equal(store.get().slots.length, 1);
  assert.equal(sends, 0);
  await restarted.refresh();
  assert.equal(restarted.view().replyFailed, true);
  restarted.newChat();
  assert.equal(restarted.view().replyFailed, undefined);
  await restarted.select(slot);
  assert.equal(restarted.view().replyFailed, true);
  await restarted.send(slot);
  assert.equal(sends, 1);
  assert.equal(restarted.view().draft, '');
  assert.equal(restarted.view().replyFailed, undefined);
});

test('a create receipt cannot bind a second slot to an existing conversation', async () => {
  const conversationId = randomUUID();
  const {core, store} = fixture(backend({
    list: async () => [{id: conversationId, containerId, title: '已存在', updatedAt: 1}],
    submit: async id => ({operationId: id, conversationId, turnId: randomUUID(), status: 'confirmed', phase: 'finished'}),
  }));
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '另開新對話');
  await core.send(slot);
  assert.equal(core.view().pending, 'unknown');
  assert.equal(core.view().draft, '另開新對話');
  assert.equal(store.get().slots.filter(row => row.conversationId === conversationId).length, 1);
  assert.equal(isCompanionState(store.get()), true);
});

test('verified pre-dispatch failure releases send controls and retains the draft', async () => {
  for (const code of ['client-busy', 'companion-native-receipt-identity-missing',
    'companion-native-model-unavailable', 'companion-native-model-catalog-unavailable', 'companion-native-state-unavailable',
    'companion-native-scope-mismatch', 'companion-native-binding-limit',
    'companion-native-receipt-unavailable', 'companion-native-receipt-conflict']) {
    const transport = connectCompanion(async (op, _, id) => {
      assert.equal(op, 'backend.v1.turns.submit');
      return {apiVersion:1, id:id!, status:'failed', code};
    });
    const {core} = fixture(backend({submit: transport.submit}));
    await core.refresh();
    const id = core.newChat();
    core.draft(id, '稍後再送');
    await core.send(id);
    assert.equal(core.view().draft, '稍後再送');
    assert.equal(core.view().pending, undefined, code);
    assert.equal(core.view().sendRejection, code);
    core.newChat();
    assert.equal(core.view().sendRejection, undefined);
    await core.select(id);
    assert.equal(core.view().sendRejection, code);
    core.draft(id, '更新後的草稿');
    assert.equal(core.view().sendRejection, undefined);
  }
});

test('an unknown response still preserves the original send when its code normally rejects before dispatch', async () => {
  const submissions: string[] = [];
  const lookups: string[] = [];
  const transport = connectCompanion(async (op, params, id) => {
    if (op === 'backend.v1.turns.submit') {
      submissions.push(id!);
      return {apiVersion:1, id:id!, status:'unknown', code:'companion-native-scope-mismatch'};
    }
    assert.equal(op, 'backend.v1.operations.get');
    lookups.push((params as {id: string}).id);
    return {apiVersion:1, id:randomUUID(), status:'confirmed', code:'ok'};
  });
  const {core} = fixture(backend({submit: transport.submit, receipt: transport.receipt}));
  await core.refresh();
  const slot = core.newChat();
  core.draft(slot, '原訊息');
  await core.send(slot);
  await core.send(slot);
  assert.equal(core.view().draft, '原訊息');
  assert.equal(core.view().pending, 'unknown');
  assert.equal(core.view().sendRejection, undefined);
  assert.equal(submissions.length, 1);
  assert.deepEqual(lookups, submissions);
});

test('a late send rejection does not label a newer draft or the newly selected conversation', async () => {
  let reject!: (reason: BackendError) => void;
  const {core} = fixture(backend({submit: () => new Promise((_, fail) => {reject = fail;})}));
  await core.refresh();
  const first = core.newChat();
  core.draft(first, '準備送出的文字');
  const sending = core.send(first);
  core.draft(first, '編輯後的草稿');
  const second = core.newChat();
  reject(new BackendError('companion-native-model-unavailable'));
  await sending;
  assert.equal(core.view().selected, second);
  assert.equal(core.view().sendRejection, undefined);
  await core.select(first);
  assert.equal(core.view().draft, '編輯後的草稿');
  assert.equal(core.view().sendRejection, undefined);
});

test('deleting a conversation serializes sends and prevents an older list from restoring it', async () => {
  const conversation = {id: randomUUID(), containerId, title: '碎碎念', updatedAt: 1};
  let deleted = false;
  let removeCalls = 0;
  let finishRemove!: () => void;
  let finishList!: (rows: typeof conversation[]) => void;
  let signalList!: () => void;
  const listing = new Promise<void>(resolve => {signalList = resolve;});
  let holdNextList = false;
  const {core} = fixture(backend({
    list: async () => {
      if (deleted) return [];
      if (!holdNextList) return [conversation];
      holdNextList = false;
      signalList();
      return new Promise(resolve => {finishList = resolve;});
    },
    remove: async () => {
      removeCalls++;
      await new Promise<void>(resolve => {finishRemove = resolve;});
      deleted = true;
    },
    submit: async () => assert.fail('submitted while deleting'),
  }));
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, '只保留到刪除完成');
  holdNextList = true;
  const staleRefresh = core.refresh();
  await listing;
  const removal = core.remove(slot);
  await core.remove(slot);
  assert.equal(core.view().canRemove, false);
  assert.equal(core.view().canSend, false);
  await assert.rejects(core.send(slot), /草稿已保留/);
  assert.equal(removeCalls, 1);
  finishRemove();
  await Promise.resolve();
  finishList([conversation]);
  await Promise.all([staleRefresh, removal]);
  assert.equal(core.view().selected, undefined);
  assert.deepEqual(core.view().conversations, []);
});

test('a failed history read on selection retries when the backend recovers without new events', async () => {
  const conversation = {id: randomUUID(), containerId, title: '碎碎念', updatedAt: 1};
  const turn: CompanionTurn = {id: randomUUID(), sequence: 1, at: 1, text: '早安', reply: '早安！', trigger: 'text'};
  const description = await backend().describe();
  let failRead = true;
  const {core} = fixture(backend({
    describe: async () => description,
    list: async () => [conversation],
    history: async () => {
      if (failRead) throw new BackendError('bridge-disconnected');
      return {conversation, turns:[turn]};
    },
  }));
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  assert.equal(core.view().error, 'bridge-disconnected');
  failRead = false;
  await core.refresh();
  assert.deepEqual(core.view().turns, [turn]);

  await core.select(core.newChat());
  description.capabilities.history.health = 'unavailable';
  await core.refresh();
  await core.select(slot);
  assert.deepEqual(core.view().turns, []);
  description.capabilities.history.health = 'ready';
  await core.refresh();
  assert.deepEqual(core.view().turns, [turn]);
});

test('history pages recover rounds missed while disconnected and reject a stale page', async () => {
  const conversation = {id: randomUUID(), containerId, title: '碎碎念', updatedAt: 0};
  const turns: CompanionTurn[] = [];
  const add = (count: number) => {
    for (let index = 0; index < count; index++) turns.push({id: randomUUID(), sequence: turns.length * 2 + 2,
      text: 'QA 輸入', reply: 'QA 回覆', trigger: 'text', at: Date.now()});
  };
  const page = (before?: number): CompanionHistory => ({conversation,
    turns: turns.filter(turn => before === undefined || turn.sequence < before).slice(-PAGE_SIZE)});
  let resume!: (result: CompanionHistory) => void;
  let pause = false;
  let disconnected = false;
  const {core} = fixture(backend({list: async () => [{...conversation, updatedAt: turns.length}], history: async (_, before) => {
    if (disconnected) throw new BackendError('bridge-disconnected');
    return pause ? new Promise(resolve => {resume = resolve;}) : page(before);
  }}));
  add(PAGE_SIZE + 2);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  await core.loadHistory(true);
  assert.equal(core.view().hasOlder, false);
  assert.deepEqual(core.view().turns, turns);

  const previous = page();
  pause = true;
  const stale = core.loadHistory();
  pause = false;
  add(PAGE_SIZE + 1);
  await core.loadHistory();
  resume(previous);
  await stale;
  assert.deepEqual(core.view().turns, page().turns);
  assert.equal(core.view().hasOlder, true);
  await core.loadHistory(true);
  await core.loadHistory(true);
  assert.deepEqual(core.view().turns, turns);
  assert.equal(core.view().hasOlder, false);

  add(1);
  disconnected = true;
  await core.refresh();
  assert.equal(core.view().error, 'bridge-disconnected');
  assert.equal(core.view().turns.length, turns.length - 1);
  disconnected = false;
  await core.refresh();
  assert.equal(core.view().error, undefined);
  assert.deepEqual(core.view().turns, turns);
  assert.equal(core.view().hasOlder, false);
});

test('loading older turns and polling take turns instead of cancelling each other', async () => {
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const base = await backend().describe();
  const conversation = {id:randomUUID(), nativeCid:randomUUID(), containerId, title:'碎碎念', updatedAt:0};
  const turns: CompanionTurn[] = Array.from({length:PAGE_SIZE + 2}, (_, index) => ({id:randomUUID(), sequence:index + 1,
    at:1, trigger:'native', text:'QA 輸入', reply:'QA 回覆'}));
  for (const native of [true, false]) for (const first of ['poll', 'older'] as const) {
    let updatedAt = 0;
    let working = false;
    let hold: {op: string; entered: () => void; finish: Promise<void>} | undefined;
    const run = async <T>(op: string, value: () => T) => {
      if (native && working) throw new BackendError('client-busy');
      working = true;
      try {
        if (hold?.op === op) {
          const {entered, finish} = hold;
          hold = undefined;
          entered();
          await finish;
        }
        return value();
      } finally { working = false; }
    };
    const {core} = fixture(backend({
      describe:async () => native ? {...base, kind:'antigravity', capabilities:{...base.capabilities, history:live, events:live,
        sync:live, send:live, receipt:live, persona:{supported:false, health:'unavailable', verification:'unverified'}}} : base,
      list:() => run('list', () => [{...conversation, updatedAt}]),
      history:(_, before) => run(before === undefined ? 'newest' : 'older', () => ({conversation,
        turns:turns.filter(turn => before === undefined || turn.sequence < before).slice(-PAGE_SIZE)})),
      events:() => run('events', () => ({epoch, cursor:0, revision:0, completed:[]})),
    }));
    await core.refresh();
    await core.select(core.view().conversations[0].slot);
    assert.equal(core.view().turns.length, PAGE_SIZE);
    // A changed list makes the poll read the newest page again.
    updatedAt = 1;
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => {entered = resolve;});
    hold = {op:first === 'poll' ? 'list' : 'older', entered, finish:new Promise<void>(resolve => {release = resolve;})};
    const operations = [first === 'poll' ? core.refresh() : core.loadHistory(true)];
    await started;
    operations.push(first === 'poll' ? core.loadHistory(true) : core.refresh());
    await new Promise(resolve => setImmediate(resolve));
    release();
    await Promise.all(operations);
    const label = `${native ? 'native' : 'mock'}, ${first} first`;
    assert.deepEqual(core.view().turns, turns, label);
    assert.equal(core.view().error, undefined, label);
    assert.equal(core.view().canSend, true, label);
    await core.refresh();
    assert.deepEqual(core.view().turns, turns, label);
  }
});
test('native event recovery requires verified sync and rejects an unbound turn before moving the cursor', async () => {
  const bound = {id: randomUUID(), nativeCid: randomUUID(), containerId, title: '碎碎念', updatedAt: 0};
  const unbound = {id: randomUUID(), containerId, title: '未綁定', updatedAt: 0};
  const item = (conversationId: string, sequence: number, text: string) => ({conversationId,
    turn: {id: randomUUID(), sequence, at: 1, text, reply: '收到', trigger: 'native' as const}});
  const allowed = item(bound.id, 1, '我喜歡雨天');
  const unexpected = item(unbound.id, 2, '我喜歡咖啡');
  const live = {supported: true, health: 'ready', verification: 'live-validated'} as const;
  const local = await backend().describe();
  const description: CompanionDescription = {...local, kind: 'antigravity', capabilities: {...local.capabilities,
    history: live, events: live}};
  const requested: number[] = [];
  let completed = [allowed, unexpected];
  const transport = backend({describe: async () => description, list: async () => [bound, unbound],
    events: async after => {requested.push(after); return {epoch, cursor: completed.length, revision: completed.length, completed};}});
  const {core, memory} = fixture(transport);
  await core.refresh();
  assert.deepEqual(requested, []);
  description.capabilities.sync = live;
  await core.refresh();
  assert.equal(core.view().error, 'companion-event-unbound');
  assert.equal(memory.state.cursor, 0);
  assert.equal(memory.state.entries.length, 0);
  completed = [allowed];
  await core.refresh();
  assert.equal(core.view().error, undefined);
  assert.deepEqual(requested, [0, 0]);
  assert.equal(memory.state.cursor, 1);
  assert.deepEqual(memory.state.entries.map(entry => entry.text), ['我喜歡雨天']);
});

test('an oversized Unicode memory does not block other turns or stall the saved cursor', () => {
  const file = path.join(createTestDirectory(), 'memory.json');
  const open = () => new MemoryService(fileRepository(file, initialMemory, isMemoryState), digest);
  const conversationId = randomUUID();
  const atLimit = '🍵'.repeat(120);
  const texts = ['我喜歡雨天', '記住：' + atLimit + '🍵', '記住：' + atLimit];
  const completed = texts.map((text, i) => ({conversationId, turn:{
    id:randomUUID(), sequence:i + 1, at:i + 1, trigger:'native' as const, text, reply:'好',
  }}));
  const page = {epoch, cursor:3, revision:3, completed};
  open().consume(page, true);
  const restarted = open();
  assert.equal(restarted.state.cursor, page.cursor);
  assert.deepEqual(restarted.state.processed, completed.map(({turn}) => turn.id));
  assert.deepEqual(restarted.state.entries.map(entry => entry.text), ['我喜歡雨天', atLimit]);
});

test('learned preferences survive chat removal and forgetting defeats replay, including new epochs', () => {
  const state = repository(initialMemory());
  const memory = new MemoryService(state, digest);
  const conversationId = randomUUID();
  const id = randomUUID();
  const batch: CompanionEventPage = {epoch, cursor: 1, revision: 1, completed: [{
    conversationId, turn: {id, sequence: 1, at: 0, trigger: 'native', text: '我喜歡雨天', reply: '我喜歡晴天'},
  }]};
  memory.consume(batch, true);
  memory.consume(batch, true);
  assert.equal(memory.state.entries.length, 1);
  assert.deepEqual(memory.recall('下雨天'), ['我喜歡雨天']);
  memory.consume({...batch, cursor: 2, revision: 2, completed: []}, true);
  assert.equal(memory.state.entries.length, 1);
  memory.edit(id, '我喜歡聽雨聲');
  memory.forget(id);
  memory.consume({...batch, epoch: randomUUID()}, true);
  assert.deepEqual(memory.recall('下雨天'), []);
  assert.ok(memory.state.forgotten.includes(id));
  const paused = {...batch, epoch: randomUUID(), completed: [{
    conversationId, turn: {...batch.completed[0].turn, id: randomUUID(), text: '我喜歡咖啡'},
  }]};
  memory.consume(paused, false);
  memory.consume({...paused, epoch: randomUUID()}, true);
  assert.deepEqual(memory.recall('咖啡'), []);
});

test('a forgotten or edited memory can be taught again later while older turns stay suppressed', async () => {
  let now = 0;
  const conversationId = randomUUID();
  const said = (at: number, text = '記住：週末想多休息') => ({conversationId,
    turn:{id:randomUUID(), sequence:at, at, trigger:'native' as const, text, reply:'好'}});
  const page = (...completed: CompanionEventPage['completed']): CompanionEventPage =>
    ({epoch:randomUUID(), cursor:completed.length, revision:completed.length, completed});
  for (const change of ['forget', 'edit'] as const) {
    const {core, memory} = fixture(backend(), () => now);
    const first = said(1000);
    memory.consume(page(first), true);
    now = 2000;
    if (change === 'forget') await core.forgetMemory(first.turn.id);
    else await core.editMemory(first.turn.id, '週末要早起');
    const kept = change === 'forget' ? [] : ['週末要早起'];
    const texts = () => memory.state.entries.map(entry => entry.text);
    // A new epoch gives the old turn a new id.
    memory.consume(page(said(1000), said(2000)), true);
    assert.deepEqual(texts(), kept, change);
    const backup = structuredClone(memory.state);
    const again = said(3000);
    memory.consume(page(said(1000), again), true);
    assert.deepEqual(texts(), [...kept, '週末想多休息'], change);
    assert.equal(memory.state.entries.at(-1)!.source.turnId, again.turn.id);

    // The staged restore keeps the time of the latest suppression.
    now = 4000;
    await core.forgetMemory(again.turn.id);
    assert.equal(isMemoryState(memory.state), true);
    const restored = new MemoryService(repository(restoreMemorySnapshot(memory.state, backup, digest)), digest);
    restored.consume(page(said(3500)), true);
    assert.deepEqual(restored.state.entries.map(entry => entry.text), kept);
    restored.consume(page(said(5000)), true);
    assert.deepEqual(restored.state.entries.map(entry => entry.text), [...kept, '週末想多休息']);

    // A file from an earlier version has no times, and its suppressions stay permanent.
    const {suppressedAt: _, ...legacy} = memory.state as typeof memory.state & {suppressedAt?: unknown};
    const old = new MemoryService(repository(legacy), digest);
    old.consume(page(said(5000)), true);
    assert.deepEqual(old.state.entries.map(entry => entry.text), kept);
    core.dispose();
  }
});
test('a message sent before a memory was forgotten does not teach it again when its reply arrives later', () => {
  const memory = new MemoryService(repository(initialMemory()), digest);
  const conversationId = randomUUID();
  const teach = (inputAt: number | undefined, at: number) => memory.consume({epoch:randomUUID(), cursor:1, revision:1, completed:[{conversationId,
    turn:{id:randomUUID(), sequence:1, at, ...(inputAt === undefined ? {} : {inputAt}), trigger:'native', text:'我喜歡週末爬山', reply:'好'}}]}, true);
  teach(1000, 1500);
  memory.forget(memory.state.entries[0].id, 5000);
  teach(4000, 6000);
  assert.equal(memory.state.entries.length, 0);
  teach(7000, 8000);
  assert.equal(memory.state.entries.length, 1);
  // An older Bridge reports the reply time only.
  memory.forget(memory.state.entries[0].id, 9000);
  teach(undefined, 9500);
  assert.equal(memory.state.entries.length, 1);
});

test('a restore keeps a memory that was forgotten and taught again before the backup', () => {
  const memory = new MemoryService(repository(initialMemory()), digest);
  const conversationId = randomUUID();
  const teach = (at: number) => {
    const id = randomUUID();
    memory.consume({epoch:randomUUID(), cursor:1, revision:1, completed:[{conversationId,
      turn:{id, sequence:1, at, trigger:'native', text:'我喜歡週末爬山', reply:'好'}}]}, true);
    return id;
  };
  memory.forget(teach(1000), 2000);
  const again = teach(3000);
  const backup = structuredClone(memory.state);
  const key = digest('我喜歡週末爬山');
  const restored = (suppressed: string[], at?: number) => restoreMemorySnapshot(
    {...initialMemory(), suppressed, ...(at === undefined ? {} : {suppressedAt:{[key]:at}})}, backup, digest).entries.map(entry => entry.id);
  assert.deepEqual(restored([]), [again]);
  // The same forgetting that the backup already knows.
  assert.deepEqual(restored([key], 2000), [again]);
  // Forgotten once more after the backup, or at an unknown time.
  assert.deepEqual(restored([key], 4000), []);
  assert.deepEqual(restored([key]), []);
});
test('memory rule snapshots version learned, edited and forgotten entries without exporting chat identifiers', async () => {
  const state = repository(initialMemory());
  let memory = new MemoryService(state, digest);
  assert.deepEqual(memory.ruleSnapshot(), {revision:0, entries:[]});
  const remembered = randomUUID();
  const conversationId = randomUUID();
  const page: CompanionEventPage = {epoch, cursor:1, revision:1, completed:[{conversationId, turn:{
    id:remembered, sequence:1, at:1, trigger:'native', text:'我喜歡喝烏龍茶', reply:'我記住了',
  }}]};
  memory.consume(page, true);
  const backup = structuredClone(memory.state);
  assert.deepEqual(memory.ruleSnapshot(), {revision:1, entries:[{kind:'preference', text:'我喜歡喝烏龍茶'}]});
  memory.edit(remembered, '我喜歡喝紅茶');
  assert.deepEqual(memory.ruleSnapshot(), {revision:2, entries:[{kind:'preference', text:'我喜歡喝紅茶'}]});
  memory.forget(remembered);
  memory = new MemoryService(state, digest);
  memory.consume({...page, epoch:randomUUID()}, true);
  assert.deepEqual(memory.ruleSnapshot(), {revision:3, entries:[]});
  state.put(restoreMemorySnapshot(memory.state, backup, digest));
  const snapshot = memory.ruleSnapshot();
  assert.deepEqual(snapshot, {revision:4, entries:[]});

  const requests: Array<{op:string; params:unknown}> = [];
  const remote = connectCompanion(async (op, params) => {
    requests.push({op, params});
    return {apiVersion:1, id:randomUUID(), status:'confirmed', code:'ok',
      value:{containerId, revision:snapshot.revision, state:'written'}};
  });
  const written = {containerId, revision:4, state:'written'};
  assert.deepEqual(await remote.applyMemoryRule!(containerId, snapshot), written);
  assert.deepEqual(await remote.memoryRuleStatus!(containerId, snapshot), written);
  assert.deepEqual(requests, [
    {op:'backend.v1.memory.apply', params:{containerId, snapshot}}, {op:'backend.v1.memory.get', params:{containerId, snapshot}},
  ]);
  await assert.rejects(remote.memoryRuleStatus!(containerId, {...snapshot, revision:5}), /companion-response-invalid/);
});

test('native memory sync resumes after offline forgetting and clears the original workspace after an offline withdrawal', async () => {
  const dir = createTestDirectory();
  const file = path.join(dir, 'memory.json');
  const openMemory = () => new MemoryService(fileRepository(file, initialMemory, isMemoryState), digest);
  let memory = openMemory();
  const conversationId = randomUUID();
  const otherContainer = randomUUID();
  const otherEpoch = randomUUID();
  const nativeCid = randomUUID();
  const known = [{conversationId, turn:{id:randomUUID(), sequence:1, at:1, trigger:'native' as const, text:'我喜歡喝紅茶', reply:'記住了'}},
    {conversationId, turn:{id:randomUUID(), sequence:2, at:2, trigger:'native' as const, text:'我喜歡散步', reply:'記住了'}}];
  const learned = {epoch, cursor:2, revision:2, completed:known};
  memory.consume(learned, true);
  const store = repository(initialCompanion());
  const ready = {supported:true, verification:'live-validated', health:'ready'} as const;
  const unavailable = {supported:false, verification:'unverified', health:'unavailable'} as const;
  let online = true;
  let verified = false;
  let acknowledge = true;
  let actualContainer = containerId;
  let remote: MemoryRuleSnapshot | undefined;
  let holdStatus: (() => Promise<void>) | undefined;
  const writes: MemoryRuleSnapshot[] = [];
  const sent: TurnInput[] = [];
  const transport = backend({
    describe: async () => {
      if (!online) throw new BackendError('bridge-disconnected', true);
      return {version:1, kind:'antigravity', code:'fixture', capabilities:{
        create:unavailable, send:ready, history:ready, receipt:ready, events:ready, sync:ready, persona:unavailable,
        remove:unavailable, memoryRule:verified ? ready : {...ready, verification:'unverified'},
      }};
    },
    containers: async () => [{id:actualContainer, label:'碎碎念 QA', kind:'antigravity'}],
    list: async () => [{id:conversationId, nativeCid, containerId:actualContainer, title:'碎碎念 QA', updatedAt:0}],
    events: async (after, activeEpoch) => actualContainer === otherContainer ? {epoch:otherEpoch, cursor:1, revision:1, completed:[{
      conversationId, turn:{...known[0].turn,id:randomUUID(),text:'我喜歡另一個專案的資料'},
    }]} : after===0 || activeEpoch!==epoch ? learned : {...learned, completed:[]},
    submit: async (_, input) => {sent.push(input); throw new BackendError('companion-turn-unresolved');},
    memoryRuleStatus: async (id, snapshot) => {
      assert.equal(id, containerId);
      await holdStatus?.();
      if (remote?.revision === snapshot.revision) return {containerId:id, revision:snapshot.revision, state:'written'};
    },
    applyMemoryRule: async (id, snapshot) => {
      assert.equal(id, containerId);
      assert.ok(remote === undefined || snapshot.revision > remote.revision);
      writes.push(snapshot);
      remote = snapshot;
      if (!acknowledge) throw new BackendError('bridge-disconnected', true);
      return {containerId:id, revision:snapshot.revision, state:'written'};
    },
  });
  const openCore = () => new CompanionCore(store, memory, transport, () => 10, randomUUID, () => {}, () => {});
  let core = openCore();
  await core.refresh();
  await assert.rejects(core.configureMemoryRule(true), /尚不可用/);
  assert.equal(core.view().memoryRule, undefined);
  verified = true;
  await core.refresh();
  assert.equal(core.view().memoryRule?.status, 'off');
  assert.equal(writes.length, 0);
  await core.configureMemoryRule(true);
  assert.equal(core.view().memoryRule?.status, 'written');
  assert.equal(writes[0].entries.length, 2);
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot, '這一回合使用已寫入的記憶');
  await core.send(slot);
  assert.equal(sent[0].memoryRuleRevision, writes[0].revision);
  assert.deepEqual(sent[0].memories, []);

  let unblock!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>(resolve => {unblock = resolve;});
  const entered = new Promise<void>(resolve => {started = resolve;});
  holdStatus = async () => {started(); await blocked;};
  const checking = core.refresh();
  await entered;
  online = false;
  const forgetting = core.forgetMemory(known[0].turn.id);
  assert.equal(core.view().memoryRule?.status, 'withdrawal-pending');
  assert.equal(core.view().canSend, false);
  unblock();
  await Promise.all([checking,forgetting]);
  holdStatus = undefined;
  assert.equal(core.view().memoryRule?.status, 'withdrawal-pending');
  core.dispose();
  memory = openMemory();
  core = openCore();
  assert.equal(core.hasPendingMemoryRule, true);
  online = true;
  actualContainer = otherContainer;
  await core.refresh();
  assert.equal(core.view().memoryRule?.canEnable, false);
  assert.equal(writes.length, 1);
  actualContainer = containerId;
  acknowledge = false;
  await core.refresh();
  assert.equal(core.view().memoryRule?.status, 'withdrawal-pending');
  assert.deepEqual(writes[1].entries, [{kind:'preference',text:'我喜歡散步'}]);
  await core.refresh();
  assert.equal(core.view().memoryRule?.status, 'written');
  assert.equal(writes.length, 2);

  online = false;
  await core.configureMemoryRule(false);
  assert.equal(core.view().memoryRule?.status, 'withdrawal-pending');
  assert.equal(core.view().memories.length, 1);
  core.dispose();
  memory = openMemory();
  core = openCore();
  assert.equal(core.view().memoryRule?.status, 'withdrawal-pending');
  assert.equal(core.hasPendingMemoryRule, true);
  online = true;
  acknowledge = true;
  await core.refresh();
  assert.equal(core.view().memoryRule?.status, 'off');
  assert.equal(core.hasPendingMemoryRule, false);
  assert.deepEqual(writes.map(snapshot=>snapshot.entries.length), [2,1,0]);
  assert.equal(openMemory().state.ruleSync,undefined);
});

test('recreated companion files get past the higher rule revisions that the Bridge still has', async () => {
  const now = Date.UTC(2026, 11, 1);
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const base = await backend().describe();
  // The Bridge keeps its own state file and refuses a revision below the one it wrote.
  const saved = {persona:5, memory:20};
  const attempts: number[] = [];
  const write = (kind: keyof typeof saved, revision: number) => {
    attempts.push(revision);
    if (revision <= saved[kind]) throw new BackendError(`companion-${kind === 'persona' ? 'persona' : 'memory-rule'}-version-conflict`);
    saved[kind] = revision;
    return {containerId, revision, state:'written'} as const;
  };
  const read = (kind: keyof typeof saved, revision: number) =>
    revision === saved[kind] ? {containerId, revision, state:'written'} as const : undefined;
  const {core, memory} = fixture(backend({
    describe:async () => ({...base, kind:'antigravity', capabilities:{...base.capabilities,
      persona:live, personaStatus:live, memoryRule:live, create:live, send:live, receipt:live}}),
    containers:async () => [{id:containerId, kind:'antigravity', label:'QA'}],
    applyPersona:async (_, persona) => write('persona', persona.revision),
    personaStatus:async (_, persona) => read('persona', persona.revision),
    applyMemoryRule:async (_, snapshot) => write('memory', snapshot.revision),
    memoryRuleStatus:async (_, snapshot) => read('memory', snapshot.revision),
  }), () => now);
  await core.refresh();
  core.newChat();
  assert.equal(core.settings.revision, 1);
  await core.applyPersona();
  assert.deepEqual(attempts, [1, now]);
  assert.equal(core.settings.revision, now);
  assert.equal(core.view().canSend, true);

  await core.configureMemoryRule(true);
  assert.equal(core.view().memoryRule?.status, 'written');
  assert.equal(core.view().canSend, true);
  await core.configureMemoryRule(false);
  assert.equal(memory.state.ruleSync, undefined);
  assert.equal(core.view().canSend, true);

  // A clock behind the stored revision still reports the conflict, after one retry.
  saved.persona = now + 5;
  core.configure({tone:'quiet'});
  attempts.length = 0;
  await assert.rejects(core.applyPersona(), /companion-persona-version-conflict/);
  assert.deepEqual(attempts, [now + 1, now + 2]);
  assert.equal(core.view().canSend, false);
});
test('automatic memory skips tentative or interrogative preferences from either entry point', () => {
  const memory = new MemoryService(repository(initialMemory()), digest);
  const conversationId = randomUUID();
  const samples: [CompanionTurn['trigger'], string][] = [
    ['native', '我喜歡雨天嗎'],
    ['text', '我偏好散步吗。'],
    ['native', '我喜歡早起吧…'],
    ['text', '我可能喜歡爵士樂'],
    ['text', '我偏好安靜的地方。'],
    ['native', '記住：週末要換香草盆栽。'],
  ];
  const completed = samples.map(([trigger, text], index) => ({conversationId, turn:{
    id: randomUUID(), sequence: index + 1, at: index, trigger, text, reply: '我喜歡在下雪的森林散步。',
  }}));
  memory.consume({epoch, cursor: completed.length, revision: completed.length, completed}, true);
  assert.deepEqual(memory.state.entries.map(({text, kind}) => ({text, kind})), [
    {text: '我偏好安靜的地方', kind: 'preference'},
    {text: '週末要換香草盆栽。', kind: 'user-statement'},
  ]);
  assert.deepEqual(memory.state.processed, completed.map(({turn}) => turn.id));
});

test('forgetting an edited memory also invalidates another entry with the same content', () => {
  const memory = new MemoryService(repository(initialMemory()), digest);
  const conversationId = randomUUID();
  const first = randomUUID(), second = randomUUID();
  const page: CompanionEventPage = {epoch, cursor: 2, revision: 2, completed: [
    {conversationId, turn: {id: first, sequence: 1, at: 0, trigger: 'text', text: '我喜歡雨天', reply: '嗯。'}},
    {conversationId, turn: {id: second, sequence: 2, at: 0, trigger: 'native', text: '我喜歡聽雨聲', reply: '嗯。'}},
  ]};
  memory.consume(page, true);
  memory.edit(first, '我喜歡聽雨聲');
  memory.forget(first);
  memory.consume({...page, epoch: randomUUID()}, true);
  assert.deepEqual(memory.recall('雨聲'), []);
  assert.deepEqual(memory.state.forgotten, [first, second]);
});

test('memory recall uses current revisions and ignores text returned by an index', () => {
  const id = randomUUID(), conversationId = randomUUID();
  let revision = 1;
  const memory = new MemoryService(repository(initialMemory()), digest, {
    lookup(_query, entries) {
      Object.assign(entries[0], {text:'檢索適配器不能修改記憶'});
      return [{id:randomUUID(),revision}, {id,revision}, {id,revision}];
    },
  });
  memory.consume({epoch, cursor:1, revision:1, completed:[{conversationId,
    turn:{id, sequence:1, at:1, trigger:'native', text:'我喜歡雨天', reply:'收到'}}]},true);
  assert.deepEqual(memory.recall('雨天'),['我喜歡雨天']);
  assert.equal(memory.state.entries[0].text,'我喜歡雨天');
  memory.edit(id,'我喜歡散步');
  assert.deepEqual(memory.recall('雨天'),[]);
  revision = 2;
  assert.deepEqual(memory.recall('散步'),['我喜歡散步']);
  memory.forget(id);
  assert.deepEqual(memory.recall('散步'),[]);
});

test('resuming auto-memory after an outage skips older completions after restart and replay', async () => {
  const conversationId = randomUUID();
  const turns: CompanionTurn[] = [
    {id: randomUUID(), sequence: 1, at: 1000, trigger: 'native', text: '我喜歡雨天', reply: '收到'},
    {id: randomUUID(), sequence: 2, at: 2000, trigger: 'text', text: '我喜歡咖啡', reply: '收到'},
    {id: randomUUID(), sequence: 3, at: 2500, trigger: 'native', text: '我喜歡散步', reply: '收到'},
    {id: randomUUID(), sequence: 4, at: 3001, trigger: 'native', text: '我喜歡烏龍茶', reply: '收到'},
  ];
  let now = 1001;
  let revision = 1;
  let currentEpoch = epoch;
  let disconnected = false;
  const store = repository(initialCompanion());
  const transport = backend({events: async (cursor, previousEpoch) => {
    if (disconnected) throw new BackendError('events-unavailable');
    return {epoch: currentEpoch, cursor: revision, revision, completed: turns.slice(previousEpoch === currentEpoch ? cursor : 0, revision)
      .map(turn => ({conversationId, turn}))};
  }});
  const {core, memory} = fixture(transport, () => now, store);
  await core.refresh();
  assert.deepEqual(memory.state.entries.map(entry => entry.text), ['我喜歡雨天']);
  now = 1500;
  core.configure({autoMemory: false});
  disconnected = true;
  await core.refresh();
  now = 3000;
  core.configure({autoMemory: true});
  core.dispose();
  const restored = new CompanionCore(store, memory, transport, () => now, randomUUID, () => {}, () => {});
  disconnected = false;
  revision = 4;
  now = 3500;
  await restored.refresh();
  currentEpoch = randomUUID();
  await restored.refresh();
  assert.deepEqual(memory.state.entries.map(entry => entry.text), ['我喜歡雨天', '我喜歡烏龍茶']);
  assert.deepEqual(memory.state.processed, turns.map(turn => turn.id));
  assert.equal(memory.state.cursor, 4);
});

test('idle schedule suppresses quiet hours, interaction, hidden time and repeated delivery', async () => {
  const recorded: string[] = [];
  const conversationId = randomUUID();
  let now = +new Date(2026, 10, 14, 20, 0);
  const transport = backend({
    list: async () => [{id: conversationId, containerId, title: '碎碎念', updatedAt: now}],
    submit: async (id, input) => {
      recorded.push(input.trigger);
      return {operationId: id, conversationId, turnId: randomUUID(), status: 'confirmed', phase: 'finished'};
    },
  });
  const {core} = fixture(transport, () => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled: true, proactive: true, dailyLimit: 1});
  now += 31 * 60000;
  await core.tick({...ready, editing: true});
  await core.tick({...ready, visible: false});
  await core.tick({...ready, blocked: true});
  assert.deepEqual(recorded, []);
  now += 60 * 60000;
  await core.tick(ready);
  assert.deepEqual(recorded, []);
  now += 29 * 60000;
  await core.tick(ready);
  assert.deepEqual(recorded, []);
  now += 60000;
  await core.tick(ready);
  now += 31 * 60000;
  await core.tick(ready);
  assert.deepEqual(recorded, ['proactive']);
  now = +new Date(2026, 10, 15, 1, 0);
  await core.tick(ready);
  assert.deepEqual(recorded, ['proactive']);
  now += 10 * 3600000;
  core.interact();
  await core.tick(ready);
  assert.deepEqual(recorded, ['proactive']);
});

test('proactive delivery waits for another bound Desktop conversation to finish', async () => {
  const description = await backend().describe();
  const live = {supported:true,health:'ready',verification:'live-validated'} as const;
  const bound = {id:randomUUID(),nativeCid:randomUUID(),containerId,title:'目前對話',updatedAt:0};
  const other = {...bound,id:randomUUID(),nativeCid:randomUUID(),title:'另一段原生對話'};
  const submitted: string[] = [];
  let otherBusy = false;
  let now = +new Date(2026,10,14,12,0);
  const {core} = fixture(backend({
    describe:async () => ({...description,kind:'antigravity',capabilities:{...description.capabilities,
      create:live,send:live,history:live,events:live,sync:live,receipt:live,automaticTurns:live,
      persona:{supported:false,verification:'unverified',health:'unavailable'}}}),
    containers:async () => [{id:containerId,kind:'antigravity',label:'QA'}],
    list:async () => [bound,{...other,busy:otherBusy}],
    history:async id => ({conversation:id===bound.id?bound:other,turns:[]}),
    submit:async (operationId,input) => {
      assert.deepEqual(input.target,{conversationId:bound.id});
      submitted.push(input.trigger);
      return {operationId,conversationId:bound.id,turnId:randomUUID(),phase:'finished',status:'confirmed'};
    },
  }),()=>now);
  await core.refresh();
  const selected = core.view().conversations.find(row=>row.title===bound.title)!;
  await core.select(selected.slot);
  core.configure({enabled:true,proactive:true});

  // The other entry is busy and finishes between scheduler checks.
  now += 30*60000;
  otherBusy = true;
  await core.refresh();
  otherBusy = false;
  await core.refresh();
  await core.tick(ready);
  assert.deepEqual(submitted,[]);

  now += 30*60000;
  otherBusy = true;
  await core.refresh();
  await core.tick(ready);
  assert.deepEqual(submitted,[]);
  assert.equal(core.view().canSend,true);
  otherBusy = false;
  await core.refresh();
  await core.tick(ready);
  now += 29*60000;
  await core.tick(ready);
  assert.deepEqual(submitted,[]);
  now += 60000;
  await core.tick(ready);
  assert.deepEqual(submitted,['proactive']);
});

test('proactive quota is persisted with the pending operation and released only for a known pre-dispatch rejection', async () => {
  const minute = 60000;
  let now = +new Date(2026, 10, 14, 12, 0);
  const conversationId = randomUUID();
  const operations: string[] = [];
  const transport = backend({
    list:async () => [{id:conversationId, containerId, title:'碎碎念', updatedAt:now}],
    submit:async (id, input) => {
      operations.push(id);
      assert.equal(input.trigger,'proactive');
      assert.equal(store.get().schedule.count,1);
      assert.equal(store.get().schedule.last,now);
      assert.equal(store.get().slots[0].pending?.id,id);
      if (operations.length === 1) throw new BackendError('companion-turn-unresolved');
      throw new BackendError('bridge-unavailable',true);
    },
  });
  const {core,store,memory} = fixture(transport,() => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled:true,proactive:true,dailyLimit:1});
  now += 30 * minute;
  await core.tick(ready);
  assert.deepEqual(store.get().schedule,{day:'',count:0,last:0});
  assert.equal(store.get().slots[0].pending,undefined);
  now += 29 * minute;
  await core.tick(ready);
  assert.equal(operations.length,1);
  now += minute;
  await core.tick(ready);
  assert.equal(store.get().schedule.count,1);
  assert.equal(store.get().slots[0].pending?.id,operations[1]);
  assert.equal(store.get().slots[0].pending?.unknown,true);

  core.dispose();
  const restored = new CompanionCore(store,memory,transport,() => now,randomUUID,() => {},() => {});
  now += 60 * minute;
  await restored.refresh();
  await restored.tick(ready);
  assert.equal(store.get().schedule.count,1);
  assert.equal(store.get().slots[0].pending?.id,operations[1]);
  assert.equal(operations.length,2);
});

test('proactive quota survives a same-day restart and resets on the next local day', async () => {
  const minute = 60000;
  let now = +new Date(2026, 10, 14, 21, 0);
  const conversationId = randomUUID();
  const deliveries: number[] = [];
  const transport = backend({
    list: async () => [{id: conversationId, containerId, title: '碎碎念', updatedAt: 0}],
    submit: async (operationId, input) => {
      assert.equal(input.trigger, 'proactive');
      deliveries.push(now);
      return {operationId, conversationId, turnId: randomUUID(), phase: 'finished', status: 'confirmed'};
    },
  });
  const {core, store, memory} = fixture(transport, () => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled: true, proactive: true, dailyLimit: 1});

  now += 30 * minute;
  await core.tick(ready);
  const firstDelivery = now;
  assert.deepEqual(store.get().schedule, {day: '2026-11-14', count: 1, last: firstDelivery});
  core.dispose();

  now = +new Date(2026, 10, 14, 21, 45);
  const restored = new CompanionCore(store, memory, transport, () => now, randomUUID, () => {}, () => {});
  await restored.refresh();
  await restored.tick(ready);
  now = +new Date(2026, 10, 14, 22, 59);
  await restored.tick(ready);
  now = +new Date(2026, 10, 15, 8, 59);
  await restored.tick(ready);
  assert.deepEqual(deliveries, [firstDelivery]);

  now += minute;
  await restored.tick(ready);
  const secondDelivery = now;
  assert.deepEqual(store.get().schedule, {day: '2026-11-15', count: 1, last: secondDelivery});
  now += 31 * minute;
  await restored.tick(ready);
  assert.deepEqual(deliveries, [firstDelivery, secondDelivery]);
  restored.dispose();
});

test('automatic messages resume after one interval when a fast wall clock is set back', async () => {
  const minute = 60000;
  let now = +new Date(2026, 10, 15, 12, 0);
  const conversationId = randomUUID();
  const deliveries: Array<[string, number]> = [];
  const transport = backend({
    list: async () => [{id: conversationId, containerId, title: '碎碎念', updatedAt: 0}],
    submit: async (operationId, input) => {
      deliveries.push([input.trigger, now]);
      return {operationId, conversationId, turnId: randomUUID(), phase: 'finished', status: 'confirmed'};
    },
  });
  const {core, store, memory} = fixture(transport, () => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled: true, proactive: true});
  await core.touch('head', () => ready);
  now += 30 * minute;
  await core.tick(ready);
  assert.deepEqual(deliveries.splice(0).map(([trigger]) => trigger), ['touch', 'proactive']);

  // The saved schedule and the in-memory timestamps are now a day ahead.
  now = +new Date(2026, 10, 14, 12, 0);
  await core.tick(ready);
  assert.equal(deliveries.length, 0);
  now += 30 * minute;
  await core.tick(ready);
  assert.deepEqual(deliveries, [['proactive', now]]);
  await core.touch('head', () => ready);
  now += minute;
  await core.touch('head', () => ready);
  assert.deepEqual(deliveries.splice(0).map(([trigger]) => trigger), ['proactive', 'touch']);
  core.dispose();

  // A restart only has the saved schedule.
  store.put({...store.get(), schedule: {day: '2026-11-15', count: 1, last: +new Date(2026, 10, 15, 12, 0)}});
  const restored = new CompanionCore(store, memory, transport, () => now, randomUUID, () => {}, () => {});
  await restored.refresh();
  await restored.tick(ready);
  assert.equal(deliveries.length, 0);
  now += 30 * minute;
  await restored.tick(ready);
  assert.deepEqual(deliveries, [['proactive', now]]);
  assert.deepEqual(store.get().schedule, {day: '2026-11-14', count: 1, last: now});
  restored.dispose();
});

test('a receipt finished between scheduler checks starts a fresh interval before proactive delivery', async () => {
  const minute = 60000;
  let now = +new Date(2026, 10, 14, 12, 0);
  const conversationId = randomUUID();
  const requests: string[] = [];
  let original: CompanionReceipt | undefined;
  let finished = false;
  const {core, store} = fixture(backend({
    list: async () => [{id: conversationId, containerId, title: '碎碎念', updatedAt: now}],
    submit: async (operationId, input) => {
      requests.push(input.trigger);
      const receipt = {operationId, conversationId, turnId: randomUUID()};
      if (input.trigger === 'text') return original = {...receipt, phase: 'accepted', status: 'pending'};
      return {...receipt, phase: 'finished', status: 'confirmed'};
    },
    receipt: async id => {
      assert.equal(id, original?.operationId);
      return finished && original ? {...original, phase: 'finished', status: 'confirmed'} : original;
    },
  }), () => now);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.configure({enabled: true, proactive: true});
  core.draft(slot, '等這筆回覆');
  await core.send(slot);
  assert.equal(core.view().pending, 'sending');
  now += 90 * minute;
  finished = true;
  await core.refresh();
  assert.equal(core.view().pending, undefined);
  await core.tick(ready);
  now += 29 * minute;
  await core.tick(ready);
  assert.deepEqual(requests, ['text']);
  assert.equal(store.get().schedule.count, 0);
  now += minute;
  await core.tick(ready);
  assert.deepEqual(requests, ['text', 'proactive']);
});

test('shape contracts preserve old character fallback and deterministic overlap', () => {
  const zones = [{id: 'head', x: 0, y: 0, width: .5, height: .5}, {id: 'body', x: 0, y: 0, width: 1, height: 1}];
  assert.ok(validHitRegions(zones));
  assert.equal(hitPart(.25, .25, zones), 'head');
  assert.equal(hitPart(.25, .25), 'body');
  assert.equal(hitPart(-.1, .25, zones), undefined);
  assert.equal(validHitRegions([{...zones[0], width: 1.1}]), false);
});

test('automatic turns wait while the backend conversation is busy without spending their limits', async () => {
  const conversationId = randomUUID();
  let pending: string | undefined = randomUUID();
  let now = +new Date(2026, 10, 14, 12, 0);
  const sent: string[] = [];
  const transport = backend({
    list: async () => [{id: conversationId, containerId, title: '碎碎念', updatedAt: now, pending}],
    submit: async (id, input) => {
      sent.push(input.trigger);
      return {operationId: id, conversationId, turnId: randomUUID(), status: 'confirmed', phase: 'finished'};
    },
  });
  const {core, store} = fixture(transport, () => now);
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  assert.equal(core.view().canSend, false);
  assert.equal(core.view().conversationBusy, true);
  core.draft(slot, '等上一筆回覆');
  await assert.rejects(core.send(slot), /正在處理/);
  assert.equal(core.view().draft, '等上一筆回覆');
  core.draft(slot, '');
  core.configure({enabled: true, proactive: true});
  now += 31 * 60000;
  await core.tick(ready);
  assert.equal(store.get().schedule.count, 0);
  await core.touch('head', () => ready);
  assert.deepEqual(sent, []);

  pending = undefined;
  await core.refresh();
  assert.equal(core.view().canSend, true);
  assert.equal(core.view().conversationBusy, false);
  await core.touch('head', () => ready);
  await core.touch('head', () => ready);
  assert.deepEqual(sent, ['touch']);
  now += 31 * 60000;
  await core.tick(ready);
  assert.deepEqual(sent, ['touch', 'proactive']);
  assert.equal(store.get().schedule.count, 1);
});

test('proactive messages wait for a fresh idle interval after reconnecting and after direct Desktop turns', async () => {
  const conversation = {id:randomUUID(), containerId, nativeCid:randomUUID(), title:'碎碎念', updatedAt:0};
  const base = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const description: CompanionDescription = {...base, kind:'antigravity', capabilities:{...base.capabilities,
    history:live, events:live, sync:live, send:live, receipt:live, automaticTurns:live,
    persona:{supported:false, health:'unavailable', verification:'unverified'}}};
  const minute = 60000;
  let now = +new Date(2026, 10, 14, 12);
  let connected = true;
  let busy = false;
  const completed: CompanionEventPage['completed'] = [];
  const submitted: string[] = [];
  const transport = backend({
    describe:async () => {if (!connected) throw new BackendError('bridge-disconnected'); return description;},
    list:async () => [{...conversation, busy}],
    events:async after => ({epoch, cursor:completed.length, revision:completed.length, completed:completed.slice(after)}),
    submit:async (operationId, input) => {
      submitted.push(input.trigger);
      return {operationId, conversationId:conversation.id, turnId:randomUUID(), phase:'finished', status:'confirmed'};
    },
  });
  const {core, store} = fixture(transport, () => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled:true, proactive:true});

  connected = false;
  await core.refresh();
  now += 40 * minute;
  connected = true;
  await core.refresh();
  await core.tick(ready);
  assert.deepEqual(submitted, []);
  assert.equal(store.get().schedule.count, 0);

  now += 31 * minute;
  completed.push({conversationId:conversation.id,
    turn:{id:randomUUID(), sequence:1, at:now, trigger:'native', text:'Desktop 直接輸入', reply:'收到'}});
  await core.refresh();
  await core.tick(ready);
  assert.deepEqual(submitted, []);

  now += 31 * minute;
  busy = true;
  await core.refresh();
  now += 45 * minute;
  busy = false;
  await core.refresh();
  await core.tick(ready);
  assert.deepEqual(submitted, []);

  now += 31 * minute;
  await core.tick(ready);
  assert.deepEqual(submitted, ['proactive']);
  assert.equal(store.get().schedule.count, 1);
});

test('native touch waits out an overlapping poll only while the original interaction is still eligible', async () => {
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const base = await backend().describe();
  const description: CompanionDescription = {...base, kind:'antigravity', capabilities:{...base.capabilities,
    history:live, events:live, sync:live, send:live, receipt:live, automaticTurns:live,
    persona:{supported:false, health:'unavailable', verification:'unverified'}}};
  const conversation = {id:randomUUID(), nativeCid:randomUUID(), containerId, title:'碎碎念', updatedAt:0};

  for (const change of ['none', 'draft', 'switch', 'lock', 'native-busy', 'expired'] as const) {
    let now = 60000;
    let context = ready;
    let busy = false;
    let holdPoll: {entered: () => void; finish: Promise<void>} | undefined;
    let releaseSubmit: (() => void) | undefined;
    let started!: () => void;
    const submitted = new Promise<void>(resolve => {started = resolve;});
    const seen: string[] = [];
    let describes = 0;
    const {core} = fixture(backend({
      describe:async () => {describes++; return description;},
      list:async () => {
        if (holdPoll) {
          holdPoll.entered();
          await holdPoll.finish;
          holdPoll = undefined;
        }
        return [{...conversation, busy}];
      },
      submit:async (operationId, input) => {
        assert.equal(holdPoll,undefined,'the native projection still owns the Bridge');
        assert.deepEqual(input.target,{conversationId:conversation.id});
        seen.push(input.trigger);
        await new Promise<void>(resolve => {releaseSubmit = resolve; started();});
        return {operationId, conversationId:conversation.id, turnId:randomUUID(), phase:'finished', status:'confirmed'};
      },
    }), () => now);
    await core.refresh();
    const slot = core.view().conversations[0].slot;
    await core.select(slot);
    core.configure({enabled:true});

    // Hold a real refresh in list() so its next busy sample can change during the touch.
    let pollEntered!: () => void, releasePoll!: () => void;
    const entered = new Promise<void>(resolve => {pollEntered = resolve;});
    holdPoll = {entered:pollEntered, finish:new Promise<void>(resolve => {releasePoll = resolve;})};
    const poll = core.refresh();
    await entered;
    const touch = core.touch('head', () => context);
    const repeat = core.touch('head', () => context);
    if (change === 'draft') core.draft(slot, '手動輸入');
    if (change === 'switch') core.newChat();
    if (change === 'lock') context = {...ready, blocked:true};
    if (change === 'expired') now += 1001;
    if (change === 'native-busy') busy = true;
    assert.deepEqual(seen,[],change);
    releasePoll();
    await poll;
    if (change === 'none') {
      await submitted;
      const reads = describes;
      await core.refresh();
      assert.equal(describes,reads,'polling during the native submission must not contend for the Bridge');
      releaseSubmit!();
    }
    await Promise.all([touch,repeat]);
    assert.deepEqual(seen,change === 'none' ? ['touch'] : [],change);
  }
});

test('a text message sent during a native poll waits for it and is submitted exactly once', async () => {
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const base = await backend().describe();
  const description: CompanionDescription = {...base, kind:'antigravity', capabilities:{...base.capabilities,
    history:live, events:live, sync:live, send:live, receipt:live,
    persona:{supported:false, health:'unavailable', verification:'unverified'}}};
  const conversation = {id:randomUUID(), nativeCid:randomUUID(), containerId, title:'碎碎念', updatedAt:0};

  for (const change of ['none', 'edit', 'native-busy', 'dispose'] as const) {
    let busy = false;
    let polling = false;
    let hold: {entered: () => void; finish: Promise<void>} | undefined;
    const seen: string[] = [];
    const {core, store} = fixture(backend({
      describe:async () => description,
      list:async () => {
        if (hold) {
          polling = true;
          hold.entered();
          await hold.finish;
          hold = undefined;
          polling = false;
        }
        return [{...conversation, busy}];
      },
      submit:async (operationId, input) => {
        seen.push(input.text);
        if (polling) throw new BackendError('client-busy');
        return {operationId, conversationId:conversation.id, turnId:randomUUID(), phase:'finished', status:'confirmed'};
      },
    }));
    await core.refresh();
    const slot = core.view().conversations[0].slot;
    await core.select(slot);
    core.draft(slot, '輪詢中送出');

    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => {entered = resolve;});
    hold = {entered, finish:new Promise<void>(resolve => {release = resolve;})};
    const poll = core.refresh();
    await started;
    const sending = core.send(slot);
    const repeat = core.send(slot);
    const outcome = Promise.allSettled([sending, repeat]);
    assert.deepEqual(seen, [], change);
    assert.equal(core.view().pending, 'sending');
    assert.equal(core.view().canSend, false);
    if (change === 'edit') core.draft(slot, '下一筆草稿');
    if (change === 'native-busy') busy = true;
    if (change === 'dispose') core.dispose();
    release();
    await poll;
    const [first, second] = await outcome;
    assert.equal(second.status, 'fulfilled');
    assert.equal(first.status, 'fulfilled');
    const sent = change === 'none' || change === 'edit';
    assert.deepEqual(seen, sent ? ['輪詢中送出'] : [], change);
    assert.equal(core.view().draft, change === 'none' ? '' : change === 'edit' ? '下一筆草稿' : '輪詢中送出');
    assert.equal(core.view().pending, undefined);
    // A send cancelled while it waited keeps its reason next to the draft.
    assert.equal(core.view().sendRejection, change === 'native-busy' ? 'companion-turn-unresolved' : undefined);
  }
});
test('native automatic turns require their own verified capability and do not create memories', async () => {
  const id = randomUUID();
  const nativeCid = randomUUID();
  let now = +new Date(2026, 10, 14, 12);
  const base = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const description: CompanionDescription = {...base, kind:'antigravity', capabilities:{...base.capabilities,
    history:live, send:live, receipt:live, sync:live, events:live,
    persona:{supported:false, health:'unavailable', verification:'unverified'}, automaticTurns:{...live, verification:'unverified'}}};
  const seen: string[] = [];
  const completed: CompanionEventPage['completed'] = [];
  let busy = false;
  const {core, store, memory} = fixture(backend({
    describe:async () => description,
    list:async () => [{id, containerId, nativeCid, title:'QA', updatedAt:now, busy}],
    events:async after => ({epoch, cursor:completed.length, revision:completed.length, completed:completed.slice(after)}),
    submit:async (operationId, input) => {
      assert.deepEqual(input.target,{conversationId:id});
      seen.push(input.text);
      const turn = {id:randomUUID(), sequence:completed.length+1, at:now, trigger:input.trigger,
        text:'記住：只應辨識為測試用的自動互動', reply:'本機回覆'};
      completed.push({conversationId:id, turn});
      return {operationId, conversationId:id, turnId:turn.id, phase:'finished', status:'confirmed'};
    },
  }), () => now);
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled:true, proactive:true});
  now += 31 * 60000;
  await core.tick(ready);
  await core.touch('head',() => ready);
  assert.equal(seen.length,0);
  assert.equal(store.get().schedule.count,0);
  description.capabilities.automaticTurns = live;
  busy = true;
  await core.refresh();
  now += 31 * 60000;
  await core.tick(ready);
  assert.equal(seen.length,0);
  assert.equal(store.get().schedule.count,0);
  busy = false;
  await core.refresh();
  await core.touch('head',() => ready);
  now += 31 * 60000;
  await core.tick(ready);
  assert.deepEqual(seen,[companionPrompts.touchHead,companionPrompts.proactive]);
  assert.equal(store.get().schedule.count,1);
  assert.equal(memory.state.cursor,2);
  assert.equal(memory.state.entries.length,0);
});

test('a native event gap preserves readable history and drafts while disabling sends until recovery', async () => {
  const id = randomUUID(), nativeCid = randomUUID();
  const conversation = {id, containerId, nativeCid, title:'QA', updatedAt:1};
  const first: CompanionTurn = {id:randomUUID(), sequence:1, at:1, text:'第一筆輸入', reply:'第一筆回覆', trigger:'native'};
  const second: CompanionTurn = {id:randomUUID(), sequence:2, at:2, text:'我喜歡雨天', reply:'第二筆回覆', trigger:'native'};
  const third: CompanionTurn = {id:randomUUID(), sequence:3, at:3, text:'我喜歡喝茶', reply:'第三筆回覆', trigger:'native'};
  const base = await backend().describe();
  const live = {supported:true, health:'ready', verification:'live-validated'} as const;
  const capabilities: CompanionDescription['capabilities'] = {...base.capabilities,
    send:live, receipt:live, history:live, events:live, sync:live,
    persona:{supported:false, health:'unavailable', verification:'unverified'}};
  let gap = false;
  let omit: number[] = [];
  let sourceEpoch = epoch;
  const turns = [first];
  const {core,memory} = fixture(backend({
    describe:async () => ({...base, kind:'antigravity', capabilities}),
    list:async () => [{...conversation,busy:gap}],
    history:async () => ({conversation, turns:[...turns]}),
    events:async (after, savedEpoch) => {
      if (gap) throw new BackendError('companion-native-history-gap');
      const base = savedEpoch === sourceEpoch ? after : 0;
      return {epoch:sourceEpoch, cursor:turns.length, revision:turns.length,
        completed:turns.slice(base).filter(turn => !omit.includes(turn.sequence)).map(turn => ({conversationId:id,turn}))};
    },
  }));
  await core.refresh();
  const slot = core.view().conversations[0].slot;
  await core.select(slot);
  core.draft(slot,'請保留我的草稿');
  assert.equal(core.view().canSend,true);
  gap = true;
  await core.refresh();
  assert.equal(core.view().error,'companion-native-history-gap');
  assert.equal(core.view().conversationBusy,true);
  assert.deepEqual(core.view().turns,[first]);
  assert.equal(memory.state.cursor,1);
  assert.equal(core.view().canSend,false);
  await assert.rejects(core.send(slot),/草稿已保留/);
  turns.push(second,third);
  gap = false;
  for (const missing of [[2], [3], [2,3]]) {
    omit = missing;
    await core.refresh();
    assert.equal(core.view().error,'companion-event-gap');
    assert.equal(memory.state.cursor,1);
    assert.equal(memory.state.entries.length,0);
    assert.equal(core.view().canSend,false);
  }
  sourceEpoch = randomUUID();
  omit = [1];
  await core.refresh();
  assert.equal(memory.state.epoch,epoch);
  assert.equal(memory.state.cursor,1);
  assert.equal(memory.state.entries.length,0);
  omit = [];
  await core.refresh();
  assert.deepEqual(core.view().turns,[first,second,third]);
  assert.equal(memory.state.epoch,sourceEpoch);
  assert.equal(memory.state.cursor,3);
  assert.deepEqual(memory.state.entries.map(entry => entry.id),[second.id,third.id]);
  assert.equal(core.view().canSend,true);
  assert.equal(core.view().conversationBusy,false);
  assert.equal(core.view().draft,'請保留我的草稿');
});

test('a live touch can show its fresh reply after a brief native history gap without replaying other turns', async () => {
  const conversation = {id:randomUUID(),nativeCid:randomUUID(),containerId,title:'QA',updatedAt:0};
  const turnId = randomUUID();
  const now = 120000;
  const available = {supported:true,health:'ready',verification:'live-validated'} as const;
  const base = await backend().describe();
  const reactions: string[] = [];
  const turns: CompanionTurn[] = [];
  let accepted: CompanionReceipt | undefined;
  let gap = false;
  const transport = backend({
    describe:async () => ({...base,kind:'antigravity',capabilities:{...base.capabilities,send:available,receipt:available,
      history:available,events:available,sync:available,automaticTurns:available,
      persona:{supported:false,health:'unavailable',verification:'unverified'}}}),
    list:async () => [{...conversation,busy:gap}],
    history:async () => ({conversation,turns:[...turns]}),
    events:async after => {
      if (gap) throw new BackendError('companion-native-history-gap');
      return {epoch,cursor:turns.length,revision:turns.length,
        completed:turns.slice(after).map(turn => ({conversationId:conversation.id,turn}))};
    },
    submit:async (operationId,input) => {
      assert.equal(input.trigger,'touch');
      gap = true;
      return accepted = {operationId,conversationId:conversation.id,turnId,phase:'accepted',status:'unknown'};
    },
    receipt:async () => gap || !accepted ? accepted : {...accepted,phase:'finished',status:'confirmed'},
  });
  const {store,memory} = fixture(transport,()=>now);
  const core = new CompanionCore(store,memory,transport,()=>now,randomUUID,()=>{},turn=>reactions.push(turn.id));
  await core.refresh();
  await core.select(core.view().conversations[0].slot);
  core.configure({enabled:true});
  await core.touch('head',() => ready);
  assert.equal(core.view().error,'companion-native-history-gap');
  assert.equal(reactions.length,0);

  gap = false;
  turns.push({id:turnId,sequence:1,at:now,trigger:'touch',text:companionPrompts.touchHead,reply:'揮手'},
    {id:randomUUID(),sequence:2,at:now,trigger:'native',text:'其他輸入',reply:'其他回覆'});
  await core.refresh();
  await core.refresh();
  assert.equal(reactions.length,1);
  assert.equal(reactions[0],turnId);
  core.dispose();
  const restored = new CompanionCore(store,memory,transport,()=>now,randomUUID,()=>{},turn=>reactions.push(turn.id));
  await restored.refresh();
  assert.equal(reactions.length,1);
  restored.dispose();
});

test('polling reports a changed view once and stays quiet while the backend answers the same', async () => {
  let title = '測試', down = false, listDown = false, changes = 0;
  const conversation = {id: randomUUID(), containerId, updatedAt: 0};
  const turn: CompanionTurn = {id: randomUUID(), sequence: 1, at: 0, trigger: 'text', text: 'QA 輸入', reply: 'QA 回覆'};
  const description = await backend().describe();
  const core = new CompanionCore(repository(initialCompanion()), new MemoryService(repository(initialMemory()), digest), backend({
    describe: async () => {
      if (down) throw new BackendError('bridge-unavailable-before-send');
      return structuredClone(description);
    },
    list: async () => {
      if (listDown) throw new BackendError('history-unavailable');
      return [{...conversation, title}];
    },
    history: async () => ({conversation: {...conversation, title}, turns: [turn]}),
  }), Date.now, randomUUID, () => {changes++;}, () => {});
  const poll = async () => {
    changes = 0;
    await core.refresh();
    return changes;
  };
  assert.ok(await poll() > 0);
  await core.select(core.view().conversations[0].slot);
  assert.deepEqual(core.view().turns, [turn]);
  await poll();
  const steps: Array<[string, () => void]> = [
    ['new title', () => {title = '新標題';}],
    ['bridge outage', () => {down = true;}],
    ['bridge recovery', () => {down = false;}],
    ['unreadable list', () => {listDown = true;}],
    ['readable list', () => {listDown = false;}],
  ];
  for (const [step, apply] of steps) {
    const before = structuredClone(core.view());
    assert.equal(await poll(), 0, 'before ' + step);
    assert.deepEqual(core.view(), before);
    apply();
    assert.ok(await poll() > 0, step);
    assert.notDeepEqual(core.view(), before);
  }
  assert.equal(await poll(), 0);
  // A user action always reports, and the next poll does not repeat it.
  changes = 0;
  core.configure({});
  assert.equal(changes, 1);
  assert.equal(await poll(), 0);
});

test('invalid and newer snapshots stay verbatim on disk, and legacy bridge is unavailable', async () => {
  const dir = createTestDirectory();
  const settings = path.join(dir, 'settings.json');
  const memory = path.join(dir, 'memory.json');
  fs.writeFileSync(settings, '{ broken');
  fs.writeFileSync(memory, '{"version":2}');
  assert.throws(() => fileRepository(settings, initialCompanion, isCompanionState));
  assert.throws(() => fileRepository(memory, initialMemory, isMemoryState));
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ broken');
  assert.equal(fs.readFileSync(memory, 'utf8'), '{"version":2}');
  const legacy = connectCompanion(async op => {
    assert.equal(op, 'backend.v1.describe');
    return {apiVersion: 1, id: randomUUID(), status: 'failed', code: 'invalid-request'};
  });
  const {core} = fixture(legacy);
  await core.refresh();
  assert.equal(core.view().backend, undefined);
  assert.equal(core.view().error, 'invalid-request');
});

test('staged memory restore preserves later corrections and forgetting across restart and event replay', () => {
  const dir = createTestDirectory();
  const backupPath = path.join(dir, 'backup.json');
  const currentPath = path.join(dir, 'current.json');
  const currentStore = fileRepository(currentPath, initialMemory, isMemoryState);
  const memory = new MemoryService(currentStore, digest);
  const conversationId = randomUUID();
  const event = (sequence: number, text: string) => ({conversationId, turn: {
    id: randomUUID(), sequence, at: sequence, trigger: 'text' as const, text, reply: '收到',
  }});
  const learned = event(1, '我喜歡無糖烏龍');
  const corrected = event(2, '我喜歡晴天');
  const backupOnly = event(3, '我喜歡閱讀');
  memory.consume({epoch, cursor: 3, revision: 3, completed: [learned, corrected, backupOnly]}, true);
  const backup = structuredClone(memory.state);
  backup.entries.push({...backup.entries[0], id: randomUUID(), source: {conversationId, turnId: randomUUID()}});
  fs.writeFileSync(backupPath, JSON.stringify(backup));

  memory.edit(corrected.turn.id, '我喜歡陰天');
  memory.forget(learned.turn.id);
  const latestEpoch = randomUUID();
  // Model a partial data loss while the newer marks and active source cursor are still intact.
  currentStore.put({...memory.state, entries: memory.state.entries.filter(row => row.id !== backupOnly.turn.id),
    epoch: latestEpoch, cursor: 8});
  const currentBytes = fs.readFileSync(currentPath);
  const backupBytes = fs.readFileSync(backupPath);
  const cli = path.join(__dirname, '../prepare-companion-memory-restore.js');
  const result = spawnSync(process.execPath, [cli, currentPath, backupPath, dir], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const {file, currentSha256} = JSON.parse(result.stdout);
  assert.match(file, /memory-restore-/);
  assert.equal(currentSha256, createHash('sha256').update(currentBytes).digest('hex'));
  assert.deepEqual(fs.readFileSync(currentPath), currentBytes);
  assert.deepEqual(fs.readFileSync(backupPath), backupBytes);

  const restarted = new MemoryService(fileRepository(file, initialMemory, isMemoryState), digest);
  assert.equal(restarted.state.epoch, latestEpoch);
  assert.equal(restarted.state.cursor, 8);
  assert.deepEqual(restarted.state.entries.map(row => row.text), ['我喜歡陰天', '我喜歡閱讀']);
  assert.deepEqual(restarted.state.forgotten, [learned.turn.id]);
  const replay = [learned, corrected, event(3, '我喜歡無糖烏龍'), event(4, '我喜歡晴天')];
  restarted.consume({epoch, cursor: 4, revision: 4, completed: replay}, true);
  assert.deepEqual(restarted.recall('無糖烏龍'), []);
  assert.deepEqual(restarted.recall('晴天'), []);
  assert.deepEqual(restarted.recall('陰天'), ['我喜歡陰天']);

  fs.writeFileSync(backupPath, '{"version":2}');
  const invalid = spawnSync(process.execPath, [cli, currentPath, backupPath, dir], {encoding: 'utf8'});
  assert.notEqual(invalid.status, 0);
  assert.deepEqual(fs.readFileSync(currentPath), currentBytes);
});

test('changed snapshots stop local writes and stale memory cannot reach a dispatch', async () => {
  const dir = createTestDirectory();
  const settingsFile = path.join(dir, 'settings.json');
  const memoryFile = path.join(dir, 'memory.json');
  const conflicts: string[] = [];
  const store = fileRepository(settingsFile, initialCompanion, isCompanionState, () => conflicts.push('settings'));
  const memoryStore = fileRepository(memoryFile, initialMemory, isMemoryState, () => conflicts.push('memory'));
  memoryStore.put(initialMemory());
  const memory = new MemoryService(memoryStore, digest);
  let submits = 0;
  const transport = backend({submit: async () => {submits++; throw Error('Unexpected dispatch');}});
  const core = new CompanionCore(store, memory, transport, Date.now, randomUUID, () => {}, () => {});
  const slot = core.newChat();
  core.draft(slot, '保留這份草稿');
  await core.refresh();
  assert.equal(core.view().canSend, true);
  const newerMemory = '{"version":2,"newer":true}';
  fs.writeFileSync(memoryFile, newerMemory);
  await assert.rejects(core.send(slot), /陪伴資料已在磁碟上變更/);
  assert.equal(submits, 0);
  assert.equal(core.view().draft, '保留這份草稿');
  assert.equal(core.view().pending, undefined);
  assert.equal(fs.readFileSync(memoryFile, 'utf8'), newerMemory);
  const corruptSettings = '{ broken';
  fs.writeFileSync(settingsFile, corruptSettings);
  assert.throws(() => core.draft(slot, '無法寫入'), /陪伴資料已在磁碟上變更/);
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), corruptSettings);
  assert.deepEqual(conflicts, ['memory', 'settings']);
});

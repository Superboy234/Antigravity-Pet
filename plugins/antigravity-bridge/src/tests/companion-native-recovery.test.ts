import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {test, type TestContext} from 'node:test';
import {NativeCompanion, localCompanionSource, projectNativeTurns} from '../companion-native';
import {TEXT_LIMIT, isConversation, isEventPage, isHistory, isReceipt, isRejectedSubmission} from '../companion-contract';
import type {RpcClient} from '../context';
import {createTestDirectory} from './scratch';

const at = '2026-11-14T07:59:29Z';
type Row = Record<string, unknown>;
const log = (...rows: Row[]) => rows.map((row, step_index) => JSON.stringify({step_index, status:'DONE', created_at:at, ...row}) + '\n').join('');
const input = (content: string) => ({type:'USER_INPUT', source:'USER_EXPLICIT', content:`<USER_REQUEST>\n${content}\n</USER_REQUEST>`});
const reply = (content: string) => ({type:'PLANNER_RESPONSE', source:'MODEL', content});
const cancelled = {type:'PLANNER_RESPONSE', source:'MODEL', status:'CANCELED'};
const fault = {type:'ERROR_MESSAGE', source:'SYSTEM_SDK', content:'private error'};
const tool = {type:'GENERIC', source:'MODEL'};
const notice = {type:'SYSTEM_MESSAGE'};
const workspace = 'file:///C:/isolated/companion';

interface Chat {
  id: string; cid: string; title: string; trajectoryId: string; rows: Row[]; ids: Map<number, string>;
  steps?: number; state: string; missing?: boolean; rpcError?: string;
}
/** A language service whose chats, step counts and failures can be changed one at a time. */
function fixture(count: number) {
  const file = path.join(createTestDirectory(), 'native.json');
  const projectId = randomUUID();
  const chats: Chat[] = Array.from({length:count}, () => ({id:randomUUID(), cid:randomUUID(), title:'QA', trajectoryId:randomUUID(),
    rows:[input('第一筆'), reply('第一則回覆')], ids:new Map<number, string>(), state:'idle'}));
  const calls: Array<{method: string; body: any}> = [];
  const hooks: {beforeModel?: () => void} = {};
  const find = (cid: string) => chats.find(chat => chat.cid === cid)!;
  const source = localCompanionSource({configured:true,
    activitySnapshot:async ([cid]: string[]) => [{cid, observedAt:1, source:'native-summary', present:true, state:find(cid).state, mode:'inactive'}],
    conversationCloud:async () => false,
    async call(method: string, body: any) {
      calls.push({method, body});
      const chat = find(body.conversationId ?? body.cascadeId);
      const metadata = (stepIndex: number) => ({sourceTrajectoryStepInfo:{cascadeId:chat.cid, trajectoryId:chat.trajectoryId, stepIndex}});
      switch (method) {
        case 'ReadProject': return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata':
          if (chat.rpcError) throw Error(chat.rpcError);
          return chat.missing ? {} : {metadata:{projectId, workspaceUris:[workspace]}, trajectoryId:chat.trajectoryId,
            numSteps:chat.steps ?? chat.rows.length};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus':
          hooks.beforeModel?.();
          return {userStatus:{cascadeModelConfigData:{clientModelConfigs:[{modelOrAlias:{model:246}}]}}};
        case 'SendUserCascadeMessage': return {};
        case 'GetTrajectoryTurns': return {turns:body.stepIndices.map((step: number) => ({startStepIndex:step,
          firstStep:{metadata:metadata(step), userInput:{clientMessageId:chat.ids.get(step)}}}))};
        case 'GetCascadeTrajectorySteps': return {steps:Array.from({length:(chat.steps ?? chat.rows.length) - body.stepOffset}, (_, offset) => {
          const step = body.stepOffset + offset;
          const base = {status:'CORTEX_STEP_STATUS_DONE', metadata:metadata(step)};
          return step % 2 === 0 ? {...base, type:'CORTEX_STEP_TYPE_USER_INPUT', userInput:{clientMessageId:chat.ids.get(step)}} :
            {...base, type:'CORTEX_STEP_TYPE_ERROR_MESSAGE', errorMessage:{message:'private'}};
        })};
        default: assert.fail(method);
      }
    }} as unknown as RpcClient, projectId, cid => log(...find(cid).rows), workspace);
  const scope = {projectId, label:'QA', conversations:chats.map(({id, cid, title}) => ({id, cid, title}))};
  const open = () => new NativeCompanion(file, scope, source);
  const ask = (chat: Chat, text = '桌寵訊息') => ({target:{conversationId:chat.id}, text, trigger:'text', memories:[],
    persona:{tone:'warm', revision:1, instructions:''}});
  const sent = () => calls.filter(call => call.method === 'SendUserCascadeMessage');
  return {file, projectId, chats, calls, hooks, open, ask, sent};
}
const act = (adapter: NativeCompanion) => ({
  events: (after = 0, epoch?: string) => adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after, epoch}),
  list: () => adapter.handle(randomUUID(), 'backend.v1.conversations.list', {}),
  history: (id: string) => adapter.handle(randomUUID(), 'backend.v1.conversations.get', {id}),
  receipt: (id: string) => adapter.handle(randomUUID(), 'backend.v1.operations.get', {id}),
  submit: (id: string, ask: unknown) => adapter.handle(id, 'backend.v1.turns.submit', ask),
});

test('a running chat is skipped by events while another chat still delivers its finished turn', async () => {
  const {file, chats:[idle, busy], open} = fixture(2);
  const {events, history} = act(open());
  const initial = (await events()).value;
  assert.ok(isEventPage(initial) && initial.completed.length === 2);
  Object.assign(busy, {state:'working', steps:busy.rows.length + 3});
  idle.rows.push(input('第二筆'), reply('第二則回覆'));
  const page = await events(initial.cursor, initial.epoch);
  assert.ok(isEventPage(page.value), page.code);
  assert.deepEqual(page.value.completed.map(row => [row.conversationId, row.turn.text]), [[idle.id, '第二筆']]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).sources[busy.id].stepCount, 2);
  assert.equal((await history(busy.id)).code, 'companion-native-history-gap');
  Object.assign(busy, {state:'idle', steps:undefined});
  busy.rows.push(input('忙碌時的輸入'), tool, reply('完成'));
  const caughtUp = (await events(page.value.cursor, initial.epoch)).value;
  assert.ok(isEventPage(caughtUp));
  assert.deepEqual(caughtUp.completed.map(row => [row.conversationId, row.turn.text]), [[busy.id, '忙碌時的輸入']]);
});

test('one unreadable chat keeps its stored projection and leaves the other chats available', async t => {
  const faults: Record<string, (chat: Chat) => void> = {
    missing: chat => {chat.missing = true;},
    'rpc error': chat => {chat.rpcError = 'rpc-http-500';},
    'step gap': chat => {chat.steps = chat.rows.length + 1;},
    'state unavailable': chat => {chat.state = 'unknown';},
    'history changed': chat => {chat.rows = [input('改寫'), reply('改寫的回覆'), tool];},
  };
  for (const [name, breakChat] of Object.entries(faults)) await t.test(name, async () => {
    const {file, chats, open, ask, sent} = fixture(3);
    const [first, bad, last] = chats;
    const {events, list, history, submit} = act(open());
    const initial = (await events()).value;
    assert.ok(isEventPage(initial));
    const stored = () => {
      const {conversations, sources} = JSON.parse(fs.readFileSync(file, 'utf8'));
      return [conversations[bad.id], sources[bad.id]];
    };
    const before = stored(), healthy = {...bad};
    breakChat(bad);
    last.rows.push(input('第二筆'), reply('第二則回覆'));
    const listed = (await list()).value;
    assert.ok(Array.isArray(listed) && listed.every(isConversation));
    assert.deepEqual(listed.map(row => [row.id, row.unavailable, row.busy]),
      [[first.id, undefined, false], [bad.id, true, undefined], [last.id, undefined, false]]);
    const page = (await events(initial.cursor, initial.epoch)).value;
    assert.ok(isEventPage(page));
    assert.deepEqual(page.completed.map(row => row.conversationId), [last.id]);
    assert.deepEqual(stored(), before);
    assert.equal((await history(bad.id)).status, 'failed');
    assert.equal((await submit(randomUUID(), ask(bad))).status, 'failed');
    assert.equal(sent().length, 0);
    Object.assign(bad, {missing:undefined, rpcError:undefined, steps:undefined}, healthy);
    bad.rows = [...healthy.rows.slice(0, 2), input('恢復後'), reply('補讀')];
    const recovered = (await events(page.cursor, initial.epoch)).value;
    assert.ok(isEventPage(recovered));
    assert.deepEqual(recovered.completed.map(row => [row.conversationId, row.turn.text]), [[bad.id, '恢復後']]);
    assert.deepEqual((await events(recovered.cursor, initial.epoch)).value, {...recovered, completed:[]});
  });
});

test('a lost connection or an outage of every chat still fails the whole synchronization', async () => {
  const {chats, open} = fixture(2);
  const {events, list} = act(open());
  assert.equal((await events()).status, 'confirmed');
  chats[1].rpcError = 'rpc-connection-failed';
  assert.equal((await list()).code, 'companion-native-unavailable');
  chats[1].rpcError = undefined;
  for (const chat of chats) chat.missing = true;
  assert.equal((await list()).code, 'companion-native-history-unavailable');
  assert.equal((await events()).code, 'companion-native-history-unavailable');
});

test('more than six failed turns stay readable and only new failures are verified', async t => {
  for (const encoding of ['omitted', 'in transcript'] as const) await t.test(encoding, async () => {
    const {chats:[chat], calls, open} = fixture(1);
    const verified = () => calls.filter(call => call.method === 'GetCascadeTrajectorySteps').map(call => call.body.stepOffset);
    const fail = (count: number) => {
      const total = (chat.steps ?? chat.rows.length) + count * 2;
      if (encoding === 'omitted') chat.steps = total;
      else for (let index = 0; index < count; index++) chat.rows.push(input('失敗'), fault);
    };
    fail(8);
    const {events, history} = act(open());
    const page = (await events()).value;
    assert.ok(isEventPage(page));
    assert.equal(page.completed.length, 1);
    assert.equal((await history(chat.id)).status, 'confirmed');
    assert.deepEqual(verified(), [2]);
    fail(1);
    assert.equal((await events()).status, 'confirmed');
    assert.equal((await events()).status, 'confirmed');
    assert.deepEqual(verified(), [2, 18]);
    chat.trajectoryId = randomUUID();
    assert.equal((await events()).code, 'companion-native-history-changed');
    assert.deepEqual(verified(), [2, 18, 2]);
  });
});

test('long text is shortened to the contract limit without splitting a character', () => {
  const project = (text: string, answer = '回覆') => projectNativeTurns(log(input(text), reply(answer)), true)[0];
  assert.equal(project('問', 'a'.repeat(TEXT_LIMIT)).reply, 'a'.repeat(TEXT_LIMIT));
  for (const long of ['a'.repeat(TEXT_LIMIT + 1), '😀'.repeat(TEXT_LIMIT), 'a' + '😀'.repeat(TEXT_LIMIT)]) {
    const shortened = project('問', long).reply;
    assert.ok(shortened.length <= TEXT_LIMIT && shortened.length >= TEXT_LIMIT - 1);
    assert.doesNotThrow(() => encodeURIComponent(shortened));
    assert.match(shortened, /（內容過長，以下省略）$/);
    // Receipts compare the complete input, so only its stored form is shortened.
    assert.equal(project(long).text, long);
  }
});

test('closed turns without a complete reply are skipped and reported with the step that closed them', () => {
  const read = (rows: Row[], idle = true, stored: number[] = []) => {
    const stopped: Array<{inputStep: number; closedStep: number}> = [];
    const turns = projectNativeTurns(log(...rows), idle, new Set(stored), [], stopped);
    return {replies:turns.map(turn => [turn.inputStep, turn.reply]), stopped};
  };
  const next = [input('下一筆'), reply('下一則')];
  for (const rows of [[], [tool], [cancelled], [tool, fault], [reply('部分'), fault], [reply('部分'), cancelled]]) {
    const start = [input('停止'), ...rows];
    assert.deepEqual(read(start), {replies:[], stopped:[]});
    assert.deepEqual(read([...start, ...next]), {replies:[[start.length, '下一則']], stopped:[{inputStep:0, closedStep:start.length}]});
  }
  // A published reply remains projected when a fault follows it.
  assert.deepEqual(read([input('已發布'), reply('回覆'), fault, ...next], true, [1]), {replies:[[0, '回覆'], [3, '下一則']], stopped:[]});
  assert.deepEqual(read([input('已發布'), reply('回覆'), fault], false, [1]).replies, [[0, '回覆']]);
  // The app can retry after a fault. A complete reply can also be followed by a notice.
  assert.deepEqual(read([input('重試'), tool, cancelled, fault, reply('成功')]).replies, [[0, '成功']]);
  assert.deepEqual(read([input('通知'), reply('回覆'), notice, ...next]), {replies:[[0, '回覆'], [3, '下一則']], stopped:[]});
  assert.throws(() => read([input('不明'), reply('回覆'), fault, notice, reply('歸屬不明')]), /history-gap/);
  assert.throws(() => read([input('仍在寫入'), {...cancelled, status:'RUNNING'}, ...next]), /history-gap/);
});

test('a stopped Pet turn fails only after a later input closes its exact native step', async () => {
  const {file, chats:[chat], open, ask, sent} = fixture(1);
  const id = randomUUID();
  const started = (await act(open()).submit(id, ask(chat))).value;
  assert.ok(isReceipt(started) && started.status === 'unknown');
  const messageId = sent()[0].body.clientMessageId;
  chat.rows.push(input('桌寵訊息'), tool);
  chat.ids.set(2, messageId);
  const {receipt, submit, history} = act(open());
  assert.deepEqual((await receipt(id)).value, started);
  assert.equal((await submit(randomUUID(), ask(chat))).code, 'companion-turn-unresolved');
  chat.rows.push(input('Desktop 輸入'), reply('長'.repeat(TEXT_LIMIT + 1)));
  chat.ids.set(2, randomUUID());
  chat.ids.set(4, randomUUID());
  assert.deepEqual((await receipt(id)).value, started);
  chat.ids.set(2, messageId);
  const failed = {...started, phase:'finished', status:'failed'};
  assert.deepEqual((await receipt(id)).value, failed);
  const operation = JSON.parse(fs.readFileSync(file, 'utf8')).operations[id];
  assert.deepEqual([operation.nativeStoppedStep, operation.nativeFailureStep], [2, 4]);
  assert.deepEqual((await submit(id, ask(chat))).value, failed);
  assert.equal(sent().length, 1);
  const view = (await history(chat.id)).value;
  assert.ok(isHistory(view));
  assert.deepEqual(view.turns.map(turn => turn.text), ['第一筆', 'Desktop 輸入']);
  const reopened = act(open());
  assert.deepEqual((await reopened.receipt(id)).value, failed);
  assert.deepEqual((await reopened.history(chat.id)).value, view);
  const broken = JSON.parse(fs.readFileSync(file, 'utf8'));
  broken.operations[id].nativeStoppedStep = 4;
  fs.writeFileSync(file, JSON.stringify(broken));
  assert.throws(open, /companion-native-store-invalid/);
});

function failRename(t: TestContext, file: string) {
  const rename = fs.renameSync;
  return t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
    if (target === file) throw Object.assign(Error('simulated store failure'), {code:'EIO'});
    rename(source, target);
  });
}

test('an existing chat stores its message identity with the intent, so a failed write leaves nothing unresolved', async t => {
  const {file, chats:[chat], open, ask, sent} = fixture(1);
  const adapter = open(), {events, submit, receipt} = act(adapter);
  await events();
  const before = fs.readFileSync(file, 'utf8');
  const id = randomUUID();
  const broken = failRename(t, file);
  try {assert.equal((await submit(id, ask(chat))).code, 'companion-native-unavailable');}
  finally {broken.mock.restore();}
  assert.equal(sent().length, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual((await receipt(id)).value, {operationId:id, rejectedBeforeDispatch:true, code:'companion-native-unavailable'});
  const nextId = randomUUID();
  const commits: any[] = [];
  const rename = fs.renameSync;
  const recorded = t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
    if (target === file) commits.push(JSON.parse(fs.readFileSync(source, 'utf8')).operations[nextId]);
    rename(source, target);
  });
  try {assert.ok(isReceipt((await submit(nextId, ask(chat))).value));}
  finally {recorded.mock.restore();}
  assert.deepEqual(commits.map(row => [row.phase, row.message?.id]),
    [['intent', sent()[0].body.clientMessageId], ['accepted', sent()[0].body.clientMessageId]]);
});

test('an older intent without a message identity was never sent, so its lookup settles it and unlocks its chat', async () => {
  const {file, chats:[chat], open, ask, sent} = fixture(1);
  await act(open()).events();
  const id = randomUUID();
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  store.operations[id] = {operationId:id, conversationId:chat.id, turnId:randomUUID(), digest:'a'.repeat(64), phase:'intent', status:'unknown'};
  fs.writeFileSync(file, JSON.stringify(store));
  const {receipt, submit} = act(open());
  assert.equal((await submit(randomUUID(), ask(chat))).code, 'companion-turn-unresolved');
  assert.equal(sent().length, 0);
  const value = (await receipt(id)).value;
  assert.ok(isReceipt(value) && value.phase === 'finished' && value.status === 'failed');
  assert.ok(isReceipt((await submit(randomUUID(), ask(chat))).value));
  assert.equal(sent().length, 1);
});

test('a submit rejected late is final in this process and stays unknown after a restart', async () => {
  const {chats:[chat], hooks, open, ask, sent} = fixture(1);
  const {submit, receipt} = act(open());
  const id = randomUUID();
  hooks.beforeModel = () => {chat.state = 'working';};
  const running = submit(id, ask(chat));
  assert.equal((await receipt(id)).value, undefined);
  assert.equal((await submit(id, ask(chat))).code, 'client-busy');
  assert.equal((await receipt(id)).value, undefined);
  assert.equal((await running).code, 'companion-turn-unresolved');
  const answer = (await receipt(id)).value;
  assert.ok(isRejectedSubmission(answer) && !isReceipt(answer));
  assert.deepEqual(answer, {operationId:id, rejectedBeforeDispatch:true, code:'companion-turn-unresolved'});
  hooks.beforeModel = undefined;
  chat.state = 'idle';
  assert.equal((await submit(id, ask(chat))).code, 'companion-turn-unresolved');
  assert.equal(sent().length, 0);
  assert.equal((await receipt(randomUUID())).value, undefined);
  assert.equal((await act(open()).receipt(id)).value, undefined);
  const dispatched = randomUUID();
  assert.ok(isReceipt((await submit(dispatched, ask(chat))).value));
  assert.equal((await submit(dispatched, ask(chat, '不同'))).code, 'request-id-conflict');
  assert.ok(isReceipt((await receipt(dispatched)).value));
});

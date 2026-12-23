import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {NativeCompanion, isNativeScope, localCompanionSource, nativeCompanionForQa, openNativeCompanion, projectNativeTurns} from '../companion-native';
import type {RpcClient} from '../context';
import {createTestDirectory} from './scratch';
import {COMPANION_VERSION, companionPrompts, isConversation, isDescription, isEventPage, isHistory, isReceipt, isRejectedSubmission} from '../companion-contract';
import {BridgeClient} from '../client';
import {BridgeServer} from '../server';
import {BridgeService} from '../service';
import {BRIDGE_VERSION} from '../version';
import {COMPANION_APPROVAL_FILE, NATIVE_ADAPTER_VERSION, NATIVE_DESKTOP_2321, nativeAdapterFingerprint, nativeFileSha256,
  managedDesktopIdentity, nativeDesktopIdentity,
  readNativeApproval, matchesNativeDesktop, matchesQaDesktop, QA_DESKTOP_2400, type NativeCapability} from '../companion-approval';

test('Desktop 2.40.0 requires three exact QA fingerprints and remains outside managed approval', () => {
  assert.equal(matchesQaDesktop(QA_DESKTOP_2400), true);
  assert.equal(matchesNativeDesktop(QA_DESKTOP_2400), false);
  assert.equal(matchesQaDesktop(NATIVE_DESKTOP_2321), true);
  for (const key of ['executable', 'asar', 'languageServer'] as const) {
    assert.equal(matchesQaDesktop({...QA_DESKTOP_2400, [key]:NATIVE_DESKTOP_2321[key]}), false);
  }
  const dir = fs.realpathSync(createTestDirectory());
  fs.writeFileSync(path.join(dir, COMPANION_APPROVAL_FILE), JSON.stringify({
    schemaVersion:1, protocolVersion:COMPANION_VERSION, adapterVersion:NATIVE_ADAPTER_VERSION,
    bridgeVersion:BRIDGE_VERSION, adapterSha256:nativeAdapterFingerprint(), desktop:QA_DESKTOP_2400,
    evidence:{history:'a'.repeat(64)},
  }));
  assert.throws(() => readNativeApproval(dir, () => QA_DESKTOP_2400), /fingerprint-mismatch/);
});

const at = '2026-11-14T07:59:29Z';
const log = (...rows: Record<string, unknown>[]) => rows.map((row, step_index) =>
  JSON.stringify({step_index, status: 'DONE', created_at: at, ...row})).join('\n') + '\n';
const input = (content: string) => ({type: 'USER_INPUT', source: 'USER_EXPLICIT',
  content: `<USER_REQUEST>\n${content}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>`});
const reply = (content: string) => ({type: 'PLANNER_RESPONSE', source: 'MODEL', content});
const stepsIn = (transcript: string) => transcript ? transcript.trimEnd().split('\n').length : 0;
const first = [input('原生直接輸入'), {type:'PLANNER_RESPONSE', source:'MODEL'},
  {type:'GENERIC', source:'MODEL', content:'private tool arguments'}, reply('公開回覆')];
const availableModels = {userStatus:{cascadeModelConfigData:{clientModelConfigs:[{modelOrAlias:{model:246}}]}}};

test('native transcript keeps public text only and does not project a running tail or partial line', () => {
  const raw = log(...first, input('第二筆'), reply('稍後補齊'));
  assert.deepEqual(projectNativeTurns(raw, false), [{inputStep:0, replyStep:3, text:'原生直接輸入', reply:'公開回覆', at:Date.parse(at), inputAt:Date.parse(at)}]);
  // The time of the input is optional, since only the reply time is required.
  const timed = (created_at: unknown) => projectNativeTurns(log({...input('問題'), created_at}, reply('好')), true)[0].inputAt;
  assert.equal(timed('2026-11-14T07:58:00Z'), Date.parse('2026-11-14T07:58:00Z'));
  assert.equal(timed(undefined), undefined);
  assert.equal(projectNativeTurns(raw, true).length, 2);
  assert.throws(() => projectNativeTurns(raw.slice(0,-3), true), /history-gap/);
  assert.throws(() => projectNativeTurns(log({...input('跳號'), step_index: 8},reply('回覆')), true), /history-gap/);
  assert.throws(() => projectNativeTurns(log(...first, {type:'SYSTEM_MESSAGE'}, reply('歸屬不明')), true), /history-gap/);
});

test('an unlisted App archive rejects the managed App before its executables are read', () => {
  const resources = path.join(fs.realpathSync(createTestDirectory()), 'resources');
  fs.mkdirSync(resources);
  assert.throws(() => managedDesktopIdentity(resources), /ENOENT/);
  fs.writeFileSync(path.join(resources, 'app.asar'), 'unlisted archive');
  // Neither executable exists here, so reading one would report ENOENT.
  assert.throws(() => managedDesktopIdentity(resources), /companion-native-fingerprint-mismatch/);
  assert.throws(() => nativeDesktopIdentity(resources), /ENOENT/);
});

test('a user request keeps a line that repeats its closing tag and never includes the metadata after it', () => {
  const text = '第一行\n</USER_REQUEST>\n第三行';
  const projected = (content: string) => projectNativeTurns(log({type:'USER_INPUT', source:'USER_EXPLICIT', content}, reply('收到')), true)[0].text;
  assert.equal(projectNativeTurns(log(input(text), reply('收到')), true)[0].text, text);
  assert.equal(projectNativeTurns(log(input(text + '\n</USER_REQUEST>'), reply('收到')), true)[0].text, text + '\n</USER_REQUEST>');
  assert.equal(projected(`<USER_REQUEST>\n${text}\n</USER_REQUEST>`), text);
  // A CRLF wrapper loses only its own line ending.
  const metadata = '<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>';
  assert.equal(projected(`<USER_REQUEST>\r\n單行\r\n</USER_REQUEST>\r\n${metadata}`), '單行');
  assert.equal(projected(`<USER_REQUEST>\r\n${text.replaceAll('\n', '\r\n')}\r\n</USER_REQUEST>\r\n${metadata}`), text.replaceAll('\n', '\r\n'));
  // Text after the closing tag on its line is not a closing line.
  assert.equal(projected(`<USER_REQUEST>\n單行\n</USER_REQUEST>\n${metadata}\n</USER_REQUEST> private`), '單行');
});

test('a Pet message containing the closing tag of a user request settles its own receipt', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  const text = '貼上的紀錄\n</USER_REQUEST>\n後續說明';
  let transcript = log(...first);
  let clientMessageId: string | undefined;
  const adapter = new NativeCompanion(file, scope, {
    inspect:async () => ({idle:true, transcript, trajectoryId, stepCount:stepsIn(transcript)}),
    prepareSend:async () => async (id: string) => {clientMessageId = id;},
    inputIds:async () => new Map([[4, clientMessageId!]]),
  });
  const id = randomUUID();
  const sent = (await adapter.handle(id, 'backend.v1.turns.submit', {target:{conversationId:binding.id}, text, trigger:'text',
    persona:{tone:'warm', revision:1, instructions:''}, memories:[]})).value;
  assert.ok(isReceipt(sent));
  assert.equal(sent.status, 'unknown');
  transcript = log(...first, input(text), reply('收到'));
  const synchronized = await adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
  assert.equal(synchronized.status, 'confirmed', synchronized.code);
  assert.ok(isEventPage(synchronized.value));
  assert.deepEqual(synchronized.value.completed.map(row => [row.turn.id, row.turn.text, row.turn.trigger]).at(-1), [sent.turnId, text, 'text']);
  assert.deepEqual((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id})).value, {...sent, phase:'finished', status:'confirmed'});
});

const shortenedMarker = '\n\n（內容過長，以下省略）';
const kept = 4000 - shortenedMarker.length;

test('a public reply above the contract limit is shortened to 4000 characters and stays stable across syncs', async () => {
  const limit = 4000;
  assert.equal(projectNativeTurns(log(input('問題'), reply('x'.repeat(limit + 1))), true)[0].reply, 'x'.repeat(kept) + shortenedMarker);
  assert.equal(projectNativeTurns(log(input('問題'), reply('y'.repeat(limit))), true)[0].reply, 'y'.repeat(limit));
  const parts = log(input('問題'), reply('a'.repeat(2500)), reply('b'.repeat(2500)), input('下一題'), reply('好'));
  assert.deepEqual(projectNativeTurns(parts, true).map(turn => [turn.inputStep, turn.replyStep, turn.reply]),
    [[0, 2, 'a'.repeat(2500) + '\n\n' + 'b'.repeat(kept - 2502) + shortenedMarker], [3, 4, '好']]);
  // The cut never leaves half of a surrogate pair.
  assert.equal(projectNativeTurns(log(input('問題'), reply('z'.repeat(kept - 1) + '🍵' + '尾'.repeat(limit))), true)[0].reply, 'z'.repeat(kept - 1) + shortenedMarker);
  assert.equal(projectNativeTurns(log(input('問題'), reply('z'.repeat(kept - 2) + '🍵' + '尾'.repeat(limit))), true)[0].reply, 'z'.repeat(kept - 2) + '🍵' + shortenedMarker);
  // An unfinished turn remains a gap.
  assert.throws(() => projectNativeTurns(log(input('問題'), {...reply('x'.repeat(limit + 1)), status:'RUNNING'}), true), /history-gap/);

  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  let transcript = log(input('請寫長文'), reply('長'.repeat(limit)), reply('尾'.repeat(limit)));
  const source = {
    inspect:async () => ({idle:true, transcript, trajectoryId, stepCount:stepsIn(transcript)}),
    prepareSend:async () => async () => {assert.fail('must not dispatch');},
    inputIds:async () => new Map<number, string>(),
  };
  const adapter = new NativeCompanion(file, scope, source);
  const events = (target: NativeCompanion) => target.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
  const started = await events(adapter);
  assert.equal(started.status, 'confirmed', started.code);
  assert.ok(isEventPage(started.value));
  assert.deepEqual(started.value.completed.map(row => row.turn.reply), ['長'.repeat(kept) + shortenedMarker]);
  // The stored snapshot equals a later projection of the same transcript, also after a restart.
  assert.deepEqual((await events(adapter)).value, started.value);
  const restarted = new NativeCompanion(file, scope, source);
  assert.deepEqual((await events(restarted)).value, started.value);
  transcript += log({...input('下一題'), step_index:3}, {...reply('好'), step_index:4});
  const history = (await restarted.handle(randomUUID(), 'backend.v1.conversations.get', {id:binding.id})).value;
  assert.ok(isHistory(history));
  assert.deepEqual(history.turns.map(turn => [turn.id, turn.reply.length]), [[started.value.completed[0].turn.id, limit], [history.turns[1].id, 1]]);
  // A change inside the retained part of an already synchronized reply is still a changed history.
  transcript = log(input('請寫長文'), reply('短' + '長'.repeat(limit - 1)), reply('尾'.repeat(limit)), input('下一題'), reply('好'));
  assert.equal((await events(restarted)).code, 'companion-native-history-changed');
});

test('a Desktop input above the contract limit is stored shortened to 4000 characters and blocks no conversation', async () => {
  const limit = 4000;
  const file = path.join(createTestDirectory(), 'native.json');
  const [long, other] = [0, 1].map(() => ({id:randomUUID(), cid:randomUUID(), title:'QA', trajectoryId:randomUUID()}));
  const scope = {projectId:randomUUID(), label:'QA', conversations:[long, other].map(({trajectoryId: _, ...binding}) => binding)};
  const withInput = (text: string) => log(...first, input(text), reply('收到'));
  let transcript = withInput('q'.repeat(kept - 1) + '🍵' + '尾'.repeat(limit));
  const open = () => new NativeCompanion(file, scope, {
    inspect:async binding => {
      const raw = binding.id === long.id ? transcript : log(...first);
      return {idle:true, transcript:raw, trajectoryId:binding.id === long.id ? long.trajectoryId : other.trajectoryId, stepCount:stepsIn(raw)};
    },
    prepareSend:async () => {throw Error('not used');},
  });
  const listed = await open().handle(randomUUID(), 'backend.v1.conversations.list', {containerId:scope.projectId});
  assert.equal(listed.status, 'confirmed', listed.code);
  // The cut never leaves half of a surrogate pair, and a restart reads the same store.
  for (let round = 0; round < 2; round++) {
    const events = await open().handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
    assert.equal(events.status, 'confirmed', events.code);
    assert.ok(isEventPage(events.value));
    assert.deepEqual(events.value.completed.map(row => [row.conversationId, row.turn.text]),
      [[long.id, '原生直接輸入'], [long.id, 'q'.repeat(kept - 1) + shortenedMarker], [other.id, '原生直接輸入']]);
  }
  transcript = withInput('Q' + 'q'.repeat(kept - 2) + '🍵' + '尾'.repeat(limit));
  // Events skip a changed chat while another stays readable; its own history reports the change.
  assert.equal((await open().handle(randomUUID(), 'backend.v1.conversations.get', {id:long.id})).code, 'companion-native-history-changed');
});

test('a longer input that starts with the text sent by the Pet does not settle its receipt', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  const text = 'q'.repeat(4000);
  let transcript = log(...first);
  let clientMessageId: string | undefined;
  const adapter = new NativeCompanion(file, scope, {
    inspect:async () => ({idle:true, transcript, trajectoryId, stepCount:stepsIn(transcript)}),
    prepareSend:async () => async (id: string) => {clientMessageId = id;},
    inputIds:async () => new Map([[4, clientMessageId!]]),
  });
  const id = randomUUID();
  await adapter.handle(id, 'backend.v1.turns.submit', {target:{conversationId:binding.id}, text, trigger:'text',
    persona:{tone:'warm', revision:1, instructions:''}, memories:[]});
  const events = () => adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
  transcript = log(...first, input(text + '尾'), reply('收到'));
  assert.equal((await events()).code, 'companion-native-receipt-conflict');
  transcript = log(...first, input(text), reply('收到'));
  assert.equal((await events()).status, 'confirmed');
  const receipt = (await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id})).value;
  assert.ok(isReceipt(receipt));
  assert.equal(receipt.status, 'confirmed');
});

test('a store that holds a request cut at its first closing line stays readable', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  let transcript = log(input('第一行'), reply('收到'));
  const open = () => new NativeCompanion(file, scope, {
    inspect:async () => ({idle:true, transcript, trajectoryId, stepCount:stepsIn(transcript)}),
    prepareSend:async () => {throw Error('not used');},
  });
  const snapshot = () => open().handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
  // This is what 0.3.36 stored for the longer request below.
  assert.equal((await snapshot()).status, 'confirmed');
  transcript = log(input('第一行\n</USER_REQUEST>\n第三行'), reply('收到'));
  const reopened = await snapshot();
  assert.equal(reopened.status, 'confirmed', reopened.code);
  // The part after the closing line can make the whole request longer than the contract limit.
  for (const prefix of ['第一行', 'x'.repeat(3999)]) {
    fs.rmSync(file);
    transcript = log(input(prefix), reply('收到'));
    assert.equal((await snapshot()).status, 'confirmed');
    transcript = log(input(prefix + '\n</USER_REQUEST>\n' + 'x'.repeat(5000)), reply('收到'));
    const long = await snapshot();
    assert.equal(long.status, 'confirmed', long.code);
  }
  fs.rmSync(file);
  transcript = log(input('第一行'), reply('收到'));
  assert.equal((await snapshot()).status, 'confirmed');
  // Any other difference is still a changed history.
  transcript = log(input('第一\n</USER_REQUEST>\n第三行'), reply('收到'));
  assert.equal((await snapshot()).code, 'companion-native-history-changed');
  transcript = log(input('第一行\n第三行'), reply('收到'));
  assert.equal((await snapshot()).code, 'companion-native-history-changed');
});

test('a corrupt or newer native snapshot disables only companion operations', async () => {
  const data = createTestDirectory();
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\agy-companion-store-' + randomUUID() : path.join(data, 'ipc.sock');
  const file = path.join(data, 'native-companion.json');
  const scope = {projectId:randomUUID(), label:'QA', conversations:[]};
  let nativeCalls = 0;
  const source = {
    inspect: async () => {nativeCalls++; throw Error('unexpected inspect');},
    prepareSend: async () => {nativeCalls++; throw Error('unexpected send');},
  };

  for (const bytes of ['{"version":', '{"version":999}']) {
    fs.writeFileSync(file, bytes);
    const token = randomUUID();
    fs.writeFileSync(path.join(data, 'access.json'), JSON.stringify({token}));
    const service = new BridgeService(data, {configured:false, call:async () => {throw Error('unexpected RPC');}});
    const server = new BridgeServer(service, {address, data, token}, openNativeCompanion(file, scope, source));
    const client = new BridgeClient({address, data, timeout:1000});
    await server.listen();
    try {
      const reply = await client.request('backend.v1.describe');
      assert.equal(reply.status, 'confirmed');
      assert.ok(isDescription(reply.value));
      assert.equal(reply.value.code, 'companion-native-store-unavailable');
      assert.ok(Object.values(reply.value.capabilities).every(capability => capability.health === 'unavailable'));
      for (const op of ['backend.v1.turns.submit', 'backend.v1.operations.get'] as const) {
        const response = await client.request(op, {});
        assert.equal(response.status, 'failed');
        assert.equal(response.code, 'companion-native-store-unavailable');
      }
      assert.equal((await client.request('capabilities')).status, 'confirmed');
      assert.equal((await client.request('events.snapshot', {after:0})).status, 'confirmed');
      assert.equal(nativeCalls, 0);
      assert.equal(fs.readFileSync(file, 'utf8'), bytes);
    } finally {
      client.close();
      await server.close();
    }
  }
});

test('managed Companion evidence requires the installed versions, all fingerprints and the prerequisites of each capability', () => {
  const dir = fs.realpathSync(createTestDirectory());
  const file = path.join(dir, COMPANION_APPROVAL_FILE);
  const evidence = '1'.repeat(64);
  const proof = {schemaVersion:1, protocolVersion:COMPANION_VERSION, adapterVersion:NATIVE_ADAPTER_VERSION,
    adapterSha256:nativeAdapterFingerprint(), bridgeVersion:BRIDGE_VERSION, desktop:NATIVE_DESKTOP_2321, evidence:{history:evidence}};
  const write = (value: unknown) => fs.writeFileSync(file, JSON.stringify(value));
  assert.equal(readNativeApproval(dir), undefined);
  write(proof);
  assert.deepEqual(readNativeApproval(dir), new Set(['history']));
  assert.match(nativeFileSha256(file), /^[a-f0-9]{64}$/);
  for (const key of ['executable', 'asar', 'languageServer']) {
    write({...proof, desktop:{...proof.desktop, [key]:evidence}});
    assert.throws(() => readNativeApproval(dir), /companion-native-fingerprint-mismatch/);
  }
  for (const patch of [{bridgeVersion:'old'}, {protocolVersion:0}, {adapterVersion:0}, {adapterSha256:evidence},
    {evidence:{send:evidence}}, {evidence:{create:evidence,receipt:evidence}}, {evidence:{sync:evidence,history:evidence}},
    {evidence:{persona:evidence}}, {evidence:{memoryContext:evidence}}, {evidence:{history:'unapproved'}}]) {
    write({...proof, ...patch});
    assert.throws(() => readNativeApproval(dir), /companion-native-approval-invalid/);
  }
});

test('the installed adapter fingerprint includes nested runtime code and excludes tests', () => {
  const root = fs.realpathSync(createTestDirectory());
  const file = path.join(root, 'dist/sub/adapter.js');
  const unitTest = path.join(root, 'dist/tests/native.test.js');
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.mkdirSync(path.dirname(unitTest), {recursive:true});
  fs.writeFileSync(path.join(root, 'plugin.json'), '{}');
  fs.writeFileSync(file, 'exports.mode = 1;');
  const fingerprint = nativeAdapterFingerprint(root);
  fs.writeFileSync(unitTest, '// irrelevant to runtime');
  assert.equal(nativeAdapterFingerprint(root), fingerprint);
  fs.writeFileSync(file, 'exports.mode = 2;');
  assert.notEqual(nativeAdapterFingerprint(root), fingerprint);
});

test('the managed capability gate blocks native work before dispatch and preserves the original receipt across a capability change', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const projectId = randomUUID();
  const chat = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId, label:'QA', conversations:[chat]};
  const trajectoryId = randomUUID();
  let reads = 0, creates = 0, sends = 0;
  const source = {
    inspect: async () => {reads++; return {idle:true, transcript:'', stepCount:0, trajectoryId};},
    prepareSend: async () => async () => {sends++;},
    prepareCreate: async () => async () => {creates++;},
    inputIds: async () => new Map<number,string>(),
  };
  const withProof = (...names: NativeCapability[]) => new NativeCompanion(file, scope, source, undefined, undefined, new Set(names));
  const limited = withProof('history');
  const ask = {target:{conversationId:chat.id}, text:'QA', trigger:'text', persona:{tone:'warm',revision:1,instructions:''},memories:[]};
  const op = randomUUID();
  const description = await limited.handle(op, 'backend.v1.describe', {});
  assert.ok(isDescription(description.value));
  assert.equal(description.value.capabilities.history.verification, 'live-validated');
  assert.equal(description.value.capabilities.send.health, 'unavailable');
  assert.equal((await limited.handle(op, 'backend.v1.containers.list', {})).status, 'confirmed');
  for (const [operation, args] of [
    ['backend.v1.turns.submit', ask], ['backend.v1.events.snapshot', {after:0}],
    ['backend.v1.operations.get', {id:op}], ['backend.v1.persona.apply', {}], ['backend.v1.memory.apply', {}],
  ] as const) assert.equal((await limited.handle(op, operation, args)).code, 'native-companion-unverified');
  assert.deepEqual([reads,creates,sends],[0,0,0]);

  const writable = withProof('history','send','receipt');
  assert.equal((await writable.handle(randomUUID(), 'backend.v1.turns.submit', {...ask,target:{containerId:projectId}})).code,
    'native-companion-unverified');
  assert.equal((await writable.handle(randomUUID(), 'backend.v1.turns.submit', {...ask,trigger:'touch'})).code,
    'native-companion-unverified');
  assert.deepEqual([reads,creates,sends],[0,0,0]);
  const accepted = await writable.handle(op, 'backend.v1.turns.submit', ask);
  assert.ok(isReceipt(accepted.value));
  assert.equal(accepted.value.operationId, op);
  assert.equal(sends, 1);

  const preserved = withProof('receipt');
  assert.deepEqual((await preserved.handle(op, 'backend.v1.operations.get', {id:op})).value, accepted.value);
  const deniedReplay = await withProof('history').handle(op, 'backend.v1.turns.submit', ask);
  assert.equal(deniedReplay.status, 'unknown');
  assert.equal(deniedReplay.code, 'companion-native-original-receipt-unverified');
  assert.deepEqual([creates,sends],[0,1]);
});

test('native QA adapter submits once to a bound CID and restores the same unknown receipt and event cursor', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {cid:randomUUID(), id:randomUUID(), title:'QA'};
  const projectId = randomUUID();
  const otherProject = randomUUID();
  const workspace = 'file:///C:/isolated/companion';
  const scope = {projectId, label:'碎碎念 QA', conversations:[binding], workspaceUri:workspace};
  let routeProject = projectId;
  let routedWorkspace = workspace;
  let transcript = log(...first);
  let nowIdle = true;
  let cloud = false;
  let disconnect = false;
  let trajectoryId: string | undefined;
  let selectedModel = 246;
  const sends: unknown[] = [];
  const source = localCompanionSource({configured:true,
    activitySnapshot: async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:true,
      state:nowIdle?'idle':'working', mode:nowIdle?'inactive':'running'}],
    conversationCloud: async () => cloud,
    call: async (method: string, payload: any) => {
      if (method === 'ReadProject') return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:routedWorkspace}]}}};
      if (method === 'GetConversationMetadata') {
        assert.equal(payload.conversationId, binding.cid);
        return {metadata:{projectId:routeProject, workspaceUris:[routedWorkspace]}, numSteps:stepsIn(transcript), trajectoryId};
      }
      if (method === 'GetUserSettings') return {userSettings:{lastSelectedCascadeModel:selectedModel}};
      if (method === 'GetUserStatus') {
        assert.deepEqual(payload,{});
        return availableModels;
      }
      if (method === 'GetTrajectoryTurns') return {turns:[{startStepIndex:4, firstStep:{
        metadata:{sourceTrajectoryStepInfo:{cascadeId:binding.cid, trajectoryId, stepIndex:4}},
        userInput:{clientMessageId:randomUUID()},
      }}]};
      assert.equal(method, 'SendUserCascadeMessage');
      sends.push(payload);
      if (disconnect) throw Error('rpc-connection-failed');
      return {};
    },
  } as RpcClient, projectId, cid => {assert.equal(cid, binding.cid); return transcript;}, scope.workspaceUri);
  const ask = {target:{conversationId:binding.id}, text:'桌寵送出', trigger:'text',
    persona:{tone:'warm',revision:1,instructions:''},memories:[]};
  const adapter = new NativeCompanion(file, scope, source);
  const page = (await adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0})).value;
  assert.ok(isEventPage(page));
  assert.equal(page.completed.length, 1);
  assert.equal(page.completed[0].turn.trigger, 'native');
  assert.ok(!JSON.stringify(page).includes('private'));
  const refused = randomUUID();
  routeProject = otherProject;
  assert.equal((await adapter.handle(refused, 'backend.v1.turns.submit', ask)).code, 'companion-native-scope-mismatch');
  routeProject = projectId;
  routedWorkspace = 'file:///C:/isolated/other';
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', ask)).code, 'companion-native-scope-mismatch');
  assert.equal(sends.length, 0);
  routedWorkspace = workspace;
  cloud = true;
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', ask)).code, 'companion-native-scope-mismatch');
  cloud = false;
  nowIdle = false;
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', ask)).code, 'companion-turn-unresolved');
  nowIdle = true;
  const unidentified = randomUUID();
  assert.equal((await adapter.handle(unidentified, 'backend.v1.turns.submit', ask)).code, 'companion-native-receipt-identity-missing');
  assert.deepEqual((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id:unidentified})).value,
    {operationId:unidentified, rejectedBeforeDispatch:true, code:'companion-native-receipt-identity-missing'});
  assert.equal(sends.length, 0);
  trajectoryId = randomUUID();
  selectedModel = 1418;
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', ask)).code, 'companion-native-model-unavailable');
  const operationId = randomUUID();
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, undefined);
  assert.equal(sends.length, 0);
  selectedModel = 246;
  disconnect = true;
  const attempt = (await adapter.handle(operationId, 'backend.v1.turns.submit', ask)).value;
  assert.ok(isReceipt(attempt));
  assert.equal(attempt.phase, 'intent');
  assert.equal(attempt.status, 'unknown');
  assert.equal(sends.length, 1);
  assert.equal((sends[0] as {cascadeId:string}).cascadeId, binding.cid);
  assert.deepEqual((sends[0] as {items:unknown}).items, [{text:ask.text}]);

  const restarted = new NativeCompanion(file, scope, source);
  assert.deepEqual((await restarted.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, attempt);
  assert.deepEqual((await restarted.handle(operationId, 'backend.v1.turns.submit', ask)).value, attempt);
  assert.equal((await restarted.handle(operationId, 'backend.v1.turns.submit', {...ask, text:'不同'})).code, 'request-id-conflict');
  assert.equal((await restarted.handle(randomUUID(), 'backend.v1.turns.submit', ask)).code, 'companion-turn-unresolved');
  assert.equal(sends.length, 1);
  transcript = log(...first, input(ask.text), reply('無法單靠同文證明是原來的操作'));
  const replay = await restarted.handle(randomUUID(), 'backend.v1.events.snapshot', {after:page.cursor, epoch:page.epoch});
  const resumed = replay.value;
  assert.ok(isEventPage(resumed),replay.code);
  assert.deepEqual(resumed.completed.map(row => row.turn.text), [ask.text]);
  assert.deepEqual((await restarted.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, attempt);
  const history = (await restarted.handle(randomUUID(), 'backend.v1.conversations.get', {id:binding.id})).value;
  assert.ok(isHistory(history));
  assert.equal(history.turns[0].id, page.completed[0].turn.id);
  assert.deepEqual(history.turns.map(turn => turn.text), ['原生直接輸入', ask.text]);
  transcript = log(input('已重寫'), reply('不應覆寫'));
  assert.equal((await restarted.handle(randomUUID(), 'backend.v1.events.snapshot', {after:page.cursor, epoch:page.epoch})).code,
    'companion-native-history-changed');
  assert.throws(() => new NativeCompanion(file, {...scope, projectId:otherProject}, source), /store-invalid/);
  assert.throws(() => new NativeCompanion(file, {...scope, workspaceUri:'file:///C:/isolated/other'}, source), /store-invalid/);
});

test('native adapter is opt-in and requires a managed, isolated QA launch', () => {
  const rpc = {configured:true} as RpcClient;
  assert.equal(nativeCompanionForQa('', rpc, {}), undefined);
  assert.throws(() => nativeCompanionForQa('', rpc, {AGY_BRIDGE_COMPANION_NATIVE_QA:'1', AGY_BRIDGE_COMPANION_RESOURCES:'.'}),
    /companion-native-isolation-required/);
  const scoped = {projectId:randomUUID(), label:'QA', conversations:[], workspaceUri:'file:///C:/qa/project'};
  assert.ok(isNativeScope({...scoped, personaWorkspace:scoped.workspaceUri}));
  assert.equal(isNativeScope({...scoped, personaWorkspace:'file:///C:/qa/other'}),false);
  assert.equal(isNativeScope({...scoped, workspaceUri:'file://network/project'}),false);
});

test('a Desktop turn starting during sampling cannot publish an unfinished reply or start a Pet send', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const projectId = randomUUID(), trajectoryId = randomUUID();
  const workspace = 'file:///C:/isolated/companion';
  const scope = {projectId, label:'碎碎念 QA', conversations:[binding]};
  let metadataReads = 0;
  let startAt = 2;
  let unavailableAt = -1;
  let busy = false;
  let waiting = false;
  let sends = 0;
  let transcript = log(...first, input('Desktop 輸入'), reply('第一段回覆'));
  const source = localCompanionSource({configured:true,
    activitySnapshot: async ([cid]) => {
      if (metadataReads === unavailableAt) throw Error('native-snapshot-unavailable');
      return [{cid, observedAt:1, source:'native-summary', present:true,
        state:waiting ? 'waiting' : busy ? 'working' : 'idle', mode:waiting || busy ? 'running' : 'inactive'}];
    },
    conversationCloud: async () => false,
    async call(method) {
      switch (method) {
        case 'ReadProject': return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata':
          if (++metadataReads === startAt) busy = true;
          return {metadata:{projectId, workspaceUris:[workspace]}, trajectoryId, numSteps:stepsIn(transcript)};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus': return availableModels;
        case 'SendUserCascadeMessage': sends++; return {};
        default: assert.fail(method);
      }
    }} as RpcClient, projectId, () => transcript, workspace);
  const adapter = new NativeCompanion(file, scope, source);
  const events = () => adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0});
  const partial = (await events()).value;
  assert.ok(isEventPage(partial));
  assert.deepEqual(partial.completed.map(row => row.turn.reply), ['公開回覆']);

  busy = false;
  transcript = log(...first, input('Desktop 輸入'), reply('第一段回覆'), reply('最後一段回覆'));
  const complete = (await events()).value;
  assert.ok(isEventPage(complete));
  assert.equal(complete.completed.length, 2);
  assert.equal(complete.completed[1].turn.reply, '第一段回覆\n\n最後一段回覆');
  assert.equal(complete.completed[1].turn.trigger, 'native');

  startAt = metadataReads + 4;
  const operationId = randomUUID();
  const before = fs.readFileSync(file, 'utf8');
  const ask = {
    target:{conversationId:binding.id}, text:'Desktop 先開始時保留的草稿', trigger:'text', memories:[],
    persona:{tone:'warm', revision:1, instructions:''},
  };
  assert.equal((await adapter.handle(operationId, 'backend.v1.turns.submit', ask)).code, 'companion-turn-unresolved');
  assert.deepEqual((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value,
    {operationId, rejectedBeforeDispatch:true, code:'companion-turn-unresolved'});
  busy = false;
  unavailableAt = metadataReads + 4;
  const interrupted = randomUUID();
  assert.equal((await adapter.handle(interrupted, 'backend.v1.turns.submit', ask)).code, 'companion-native-state-unavailable');
  assert.ok(isRejectedSubmission((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id:interrupted})).value));
  unavailableAt = -1;
  waiting = true;
  transcript = transcript.trimEnd();
  const listed = await adapter.handle(randomUUID(),'backend.v1.conversations.list',{});
  assert.equal(listed.status,'confirmed',listed.code);
  assert.ok(Array.isArray(listed.value) && listed.value.length===1 && isConversation(listed.value[0]));
  assert.equal(listed.value[0].nativeCid,binding.cid);
  assert.equal(listed.value[0].busy,true);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  const busyEvents = await events();
  assert.deepEqual(busyEvents.value,complete);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal((await adapter.handle(randomUUID(),'backend.v1.conversations.get',{id:binding.id})).code,
    'companion-native-history-gap');
  const duringApproval = randomUUID();
  assert.equal((await adapter.handle(duringApproval,'backend.v1.turns.submit',ask)).code,'companion-turn-unresolved');
  assert.ok(isRejectedSubmission((await adapter.handle(randomUUID(),'backend.v1.operations.get',{id:duringApproval})).value));
  assert.equal(sends, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  waiting = false;
  transcript += '\n';
  const idle = (await adapter.handle(randomUUID(),'backend.v1.conversations.list',{})).value;
  assert.ok(Array.isArray(idle) && isConversation(idle[0]));
  assert.equal(idle[0].busy,false);
  assert.equal((await events()).status,'confirmed');
});

test('a failed cloud check reports the same unavailable state as a failed activity check and sends nothing', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const projectId = randomUUID(), trajectoryId = randomUUID();
  const workspace = 'file:///C:/isolated/companion';
  const transcript = log(...first);
  let failing: 'activity' | 'cloud' | undefined;
  let sends = 0;
  const source = localCompanionSource({configured:true,
    activitySnapshot: async ([cid]) => {
      if (failing === 'activity') throw Error('native-snapshot-unavailable');
      return [{cid, observedAt:1, source:'native-summary', present:true, state:'idle', mode:'inactive'}];
    },
    conversationCloud: async () => {
      if (failing === 'cloud') throw Error('native-snapshot-unavailable');
      return false;
    },
    async call(method) {
      switch (method) {
        case 'ReadProject': return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata': return {metadata:{projectId, workspaceUris:[workspace]}, trajectoryId, numSteps:stepsIn(transcript)};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus': return availableModels;
        case 'SendUserCascadeMessage': sends++; return {};
        default: assert.fail(method);
      }
    }} as RpcClient, projectId, () => transcript, workspace);
  const adapter = new NativeCompanion(file, {projectId, label:'碎碎念 QA', conversations:[binding]}, source);
  const ask = {target:{conversationId:binding.id}, text:'QA', trigger:'text', memories:[], persona:{tone:'warm', revision:1, instructions:''}};
  for (failing of ['activity', 'cloud'] as const) {
    const id = randomUUID();
    const response = await adapter.handle(id, 'backend.v1.turns.submit', ask);
    assert.deepEqual([failing, response.status, response.code], [failing, 'failed', 'companion-native-state-unavailable']);
    assert.deepEqual((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id})).value,
      {operationId:id, rejectedBeforeDispatch:true, code:'companion-native-state-unavailable'});
  }
  assert.equal(sends, 0);
  failing = undefined;
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', ask)).status, 'confirmed');
  assert.equal(sends, 1);
});

test('native synchronization waits for a stable step count and retains the previous snapshot across restart', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const projectId = randomUUID(), trajectory = randomUUID();
  const scope = {projectId, label:'碎碎念 QA', conversations:[binding]};
  const workspace = 'file:///C:/isolated/companion';
  const internal = {type:'GENERIC', source:'MODEL'};
  let transcript = log(...first, internal);
  let count = 5;
  let trajectoryId = trajectory;
  let changedMidRead = false;
  let missingMetadataAt = 0;
  let metadataReads = 0;
  let sends = 0;
  const source = localCompanionSource({configured:true,
    activitySnapshot:async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:true, state:'idle', mode:'inactive'}],
    conversationCloud:async () => false,
    async call(method, body) {
      switch (method) {
        case 'ReadProject': return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata':
          assert.deepEqual(body, {conversationId:binding.cid});
          metadataReads++;
          if (metadataReads === missingMetadataAt) return {};
          return {metadata:{projectId, workspaceUris:[workspace]}, trajectoryId,
            numSteps:changedMidRead && metadataReads === 2 ? count + 2 : count};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus': return availableModels;
        case 'SendUserCascadeMessage': sends++; return {};
        default: assert.fail(method);
      }
    }} as RpcClient, projectId, () => transcript);
  let adapter = new NativeCompanion(file, scope, source);
  const initial = (await adapter.handle(randomUUID(),'backend.v1.events.snapshot',{after:0})).value;
  assert.ok(isEventPage(initial));
  assert.equal(initial.completed.length,1);
  const baseline = fs.readFileSync(file,'utf8');
  adapter = new NativeCompanion(file, scope, source);
  const events = () => adapter.handle(randomUUID(),'backend.v1.events.snapshot',{after:initial.cursor,epoch:initial.epoch});
  const ask = {target:{conversationId:binding.id}, trigger:'text', text:'QA 訊息', memories:[],
    persona:{tone:'warm', revision:1, instructions:''}};
  for (const readAt of [1, 2]) {
    metadataReads = 0;
    missingMetadataAt = readAt;
    assert.equal((await events()).code,'companion-native-history-unavailable');
    assert.equal(fs.readFileSync(file,'utf8'),baseline);
    metadataReads = 0;
    const operationId = randomUUID();
    assert.equal((await adapter.handle(operationId,'backend.v1.turns.submit',ask)).code,'companion-native-history-unavailable');
    assert.ok(isRejectedSubmission((await adapter.handle(randomUUID(),'backend.v1.operations.get',{id:operationId})).value));
    assert.equal(sends,0);
    assert.equal(fs.readFileSync(file,'utf8'),baseline);
  }
  missingMetadataAt = 0;
  count = 7;
  assert.equal((await events()).code,'companion-native-history-gap');
  const op = randomUUID();
  assert.equal((await adapter.handle(op,'backend.v1.turns.submit',ask)).code,'companion-native-history-gap');
  assert.ok(isRejectedSubmission((await adapter.handle(randomUUID(),'backend.v1.operations.get',{id:op})).value));
  assert.equal(sends,0);
  assert.equal(fs.readFileSync(file,'utf8'),baseline);
  count = 5;
  metadataReads = 0;
  changedMidRead = true;
  assert.equal((await events()).code,'companion-native-history-gap');
  changedMidRead = false;
  transcript = log(...first);
  count = 4;
  assert.equal((await events()).code,'companion-native-history-changed');
  transcript = log(...first,internal);
  count = 5;
  trajectoryId = randomUUID();
  assert.equal((await events()).code,'companion-native-history-changed');
  assert.equal(fs.readFileSync(file,'utf8'),baseline);
  trajectoryId = trajectory;
  transcript = log(...first,internal,input('新原生回合'),reply('正式補齊'));
  count = 7;
  const recovered = (await events()).value;
  assert.ok(isEventPage(recovered));
  assert.equal(recovered.completed.length,1);
  assert.equal(recovered.completed[0].turn.text,'新原生回合');
  assert.equal(recovered.cursor,initial.cursor+1);
  adapter = new NativeCompanion(file,scope,source);
  assert.deepEqual((await adapter.handle(randomUUID(),'backend.v1.events.snapshot',
    {after:recovered.cursor,epoch:recovered.epoch})).value,{...recovered,completed:[]});
  const snapshot = JSON.parse(fs.readFileSync(file,'utf8'));
  snapshot.conversations[binding.id].shift();
  fs.writeFileSync(file,JSON.stringify(snapshot));
  assert.throws(() => new NativeCompanion(file,scope,source),/companion-native-store-invalid/);
});

test('a missing terminal input/error pair settles only its original operation and can be followed by a public turn', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {cid:randomUUID(), id:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const workspace = 'file:///C:/isolated/companion';
  const trajectoryId = randomUUID();
  let transcript = log(...first), stepCount = first.length;
  let error = false, wrongRoute = false, replyInsteadOfError = false;
  const dispatched: string[] = [];
  const errorStep = first.length + 1;
  const source = localCompanionSource({configured:true, conversationCloud:async () => false,
    activitySnapshot:async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:true,
      state:error?'error':'idle',mode:'inactive'}],
    async call(method, body: any) {
      switch (method) {
        case 'ReadProject': return {project:{id:scope.projectId,backendType:1,projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata': return {metadata:{projectId:scope.projectId,workspaceUris:[workspace]},trajectoryId,numSteps:stepCount};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus': return availableModels;
        case 'SendUserCascadeMessage': dispatched.push(body.clientMessageId); return {};
        case 'GetCascadeTrajectorySteps': {
          assert.deepEqual(body,{cascadeId:binding.cid,stepOffset:first.length,trajectoryVerbosity:2,disableRehydration:true});
          const metadata = (stepIndex:number) => ({sourceTrajectoryStepInfo:{cascadeId:binding.cid,
            trajectoryId:wrongRoute?randomUUID():trajectoryId,stepIndex}});
          return {steps:[
            {type:'CORTEX_STEP_TYPE_USER_INPUT',status:'CORTEX_STEP_STATUS_DONE',metadata:metadata(first.length),
              userInput:{clientMessageId:dispatched[0]}},
            {type:replyInsteadOfError?'CORTEX_STEP_TYPE_PLANNER_RESPONSE':'CORTEX_STEP_TYPE_ERROR_MESSAGE',
              status:'CORTEX_STEP_STATUS_DONE',metadata:metadata(errorStep),errorMessage:{message:'private'}},
          ]};
        }
        case 'GetTrajectoryTurns': {
          assert.deepEqual(body.stepIndices,[errorStep+1]);
          return {turns:[{startStepIndex:errorStep+1,firstStep:{metadata:{sourceTrajectoryStepInfo:{cascadeId:binding.cid,
            trajectoryId,stepIndex:errorStep+1}},userInput:{clientMessageId:dispatched[1]}}}]};
        }
        default: assert.fail(method);
      }
    }} as RpcClient,scope.projectId,() => transcript,workspace);
  const ask = {target:{conversationId:binding.id},text:'測試訊息',trigger:'text',memories:[],persona:{tone:'warm',revision:1,instructions:''}};
  let adapter = new NativeCompanion(file,scope,source);
  const id = randomUUID();
  const started = (await adapter.handle(id,'backend.v1.turns.submit',ask)).value;
  assert.ok(isReceipt(started) && started.status === 'unknown');
  const lookup = (id:string) => adapter.handle(randomUUID(),'backend.v1.operations.get',{id});
  error = true;
  stepCount += 2;
  adapter = new NativeCompanion(file,scope,source);
  wrongRoute = true;
  assert.deepEqual((await lookup(id)).value,started);
  wrongRoute = false;
  replyInsteadOfError = true;
  assert.deepEqual((await lookup(id)).value,started);
  replyInsteadOfError = false;
  const failed = {...started,phase:'finished',status:'failed'};
  assert.deepEqual((await lookup(id)).value,failed);
  const omitted = transcript;
  const backfilled = log({...input(ask.text),step_index:errorStep-1},
    {step_index:errorStep,type:'ERROR_MESSAGE',source:'SYSTEM_SDK',content:'private terminal error'});
  transcript += backfilled;
  adapter = new NativeCompanion(file,scope,source);
  assert.deepEqual((await adapter.handle(id,'backend.v1.turns.submit',ask)).value,failed);
  assert.equal(dispatched.length,1);
  const nextId = randomUUID();
  assert.equal((await adapter.handle(nextId,'backend.v1.turns.submit',ask)).status,'confirmed');
  assert.equal(dispatched.length,2);
  transcript += log({...input(ask.text),step_index:errorStep+1},{...reply('公開新回覆'),step_index:errorStep+2});
  stepCount += 2;
  error = false;
  const completed = (await lookup(nextId)).value;
  assert.ok(isReceipt(completed) && completed.status === 'confirmed');
  const page = (await adapter.handle(randomUUID(),'backend.v1.events.snapshot',{after:0})).value;
  assert.ok(isEventPage(page));
  assert.deepEqual(page.completed.map(row => row.turn.sequence),[1,2]);
  assert.equal(page.completed[1].turn.id,completed.turnId);
  assert.ok(!JSON.stringify(page).includes('private'));
  // Both encodings of the same failure must preserve already synchronized turn IDs.
  transcript = omitted + transcript.slice(omitted.length + backfilled.length);
  assert.deepEqual((await adapter.handle(randomUUID(),'backend.v1.events.snapshot',{after:0})).value,page);
});

test('a disconnected QA peer cannot dispatch after native preparation returns', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id: randomUUID(), cid: randomUUID(), title: 'QA'};
  const scope = {projectId: randomUUID(), label: 'QA', conversations: [binding]};
  const controller = new AbortController();
  const trajectoryId = randomUUID();
  const adapter = new NativeCompanion(file, scope, {
    inspect: async () => ({idle: true, transcript: log(...first), trajectoryId}),
    inputIds: async () => new Map(),
    prepareSend: async () => {
      controller.abort();
      return async () => {assert.fail('must not dispatch');};
    },
  });
  const id = randomUUID();
  const response = await adapter.handle(id, 'backend.v1.turns.submit', {
    target: {conversationId: binding.id}, trigger: 'text', text: 'QA', memories: [],
    persona: {tone: 'warm', revision: 1, instructions: ''},
  }, controller.signal);
  assert.equal(response.code, 'companion-client-disconnected');
  assert.deepEqual((await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id})).value,
    {operationId:id, rejectedBeforeDispatch:true, code:'companion-client-disconnected'});
});

test('a native first turn creates and registers only the configured project, keeping its original receipt on restart', async t => {
  for (const fault of ['none', 'wrong-cid', 'wrong-project', 'wrong-workspace', 'create-cut', 'registration-cut',
    'peer-cut', 'send-cut', 'missing-trajectory'] as const) {
    await t.test(fault, async () => {
      const file = path.join(createTestDirectory(), 'native.json');
      const projectId = randomUUID();
      const scope = {projectId, label:'碎碎念 QA', conversations:[]};
      const workspace = 'file:///C:/isolated/companion';
      const controller = new AbortController();
      const calls: string[] = [];
      const operationId = randomUUID();
      const trajectoryId = fault === 'missing-trajectory' ? undefined : randomUUID();
      let nativeCid: string | undefined;
      let clientMessageId: string | undefined;
      let transcript: string | undefined;
      let steps = 0;
      let summaryPresent = false;
      let cloud = false;
      let projectMatches = true;
      const source = localCompanionSource({configured:true,
        activitySnapshot: async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:summaryPresent, state:'idle', mode:'inactive'}],
        conversationCloud: async () => cloud,
        call: async (method: string, payload: any) => {
          calls.push(method);
          switch (method) {
            case 'ReadProject':
              assert.equal(payload.id, projectId);
              return {project:{id:projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
            case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
            case 'GetUserStatus': return availableModels;
            case 'StartCascade': {
              nativeCid = payload.cascadeId;
              assert.equal(payload.projectEnvConfig.projectId, projectId);
              assert.equal(payload.requestedModel, 246);
              if (calls.filter(name => name === 'StartCascade').length > 1) throw Error('rpc-connection-failed');
              const saved = JSON.parse(fs.readFileSync(file, 'utf8')).operations[operationId];
              assert.equal(saved.candidateNativeCid, nativeCid);
              assert.equal(saved.phase, 'intent');
              const live = (await adapter.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value;
              assert.ok(isReceipt(live));
              assert.equal(live.candidateNativeCid, nativeCid);
              assert.equal(live.status, 'unknown');
              if (fault === 'create-cut') throw Error('rpc-connection-failed');
              return {cascadeId:fault === 'wrong-cid' ? randomUUID() : nativeCid};
            }
            case 'GetConversationMetadata':
              assert.equal(payload.conversationId, nativeCid);
              if (fault === 'create-cut') return {};
              return {metadata:{projectId:fault === 'wrong-project' || !projectMatches ? randomUUID() : projectId,
                workspaceUris:[fault === 'wrong-workspace' ? 'file:///C:/other' : workspace]}, numSteps:steps, trajectoryId};
            case 'JetboxWriteSummary':
              assert.equal(payload.cascadeId, nativeCid);
              assert.deepEqual(payload.summary.trajectoryMetadata, {projectId, workspaceUris:[workspace]});
              summaryPresent = true;
              return {};
            case 'UpdateConversationAnnotations':
              assert.deepEqual(payload.cascadeIds, [nativeCid]);
              assert.equal(payload.mergeAnnotations, true);
              if (fault === 'registration-cut') throw Error('registration acknowledgement lost');
              if (fault === 'peer-cut') controller.abort();
              return {};
            case 'SendUserCascadeMessage':
              assert.equal(payload.cascadeId, nativeCid);
              assert.deepEqual(payload.items, [{text:'第一筆桌寵訊息'}]);
              clientMessageId = payload.clientMessageId;
              assert.ok(clientMessageId);
              if (fault === 'send-cut') throw Error('rpc-connection-failed');
              return {};
            case 'GetTrajectoryTurns':
              assert.deepEqual(payload.stepIndices, [0]);
              return {turns:[{firstStep:{metadata:{sourceTrajectoryStepInfo:{cascadeId:nativeCid, trajectoryId}},
                userInput:{clientMessageId}}}]};
            default: assert.fail(method);
          }
        },
      } as RpcClient, projectId, cid => {assert.equal(cid, nativeCid); return transcript;});
      const ask = {target:{containerId:projectId}, text:'第一筆桌寵訊息', trigger:'text', memories:[],
        persona:{tone:'warm', revision:1, instructions:''}};
      const adapter = new NativeCompanion(file, scope, source);
      assert.equal((await adapter.handle(randomUUID(), 'backend.v1.turns.submit', {...ask, target:{containerId:randomUUID()}})).code,
        'companion-invalid-input');
      assert.deepEqual(calls, []);
      const response = (await adapter.handle(operationId, 'backend.v1.turns.submit', ask, controller.signal)).value;
      assert.ok(isReceipt(response));
      assert.equal(response.status, 'unknown');
      assert.equal(response.phase, fault === 'none' ? 'accepted' : 'intent');
      assert.equal(response.candidateNativeCid, nativeCid);
      assert.equal(new Set([response.candidateNativeCid, response.conversationId, response.operationId, response.turnId]).size, 4);
      const registered = ['none', 'registration-cut', 'peer-cut', 'send-cut', 'missing-trajectory'].includes(fault);
      const mutations = () => calls.filter(method => ['StartCascade', 'JetboxWriteSummary', 'UpdateConversationAnnotations',
        'SendUserCascadeMessage'].includes(method));
      assert.deepEqual(mutations(), ['StartCascade',
        ...(registered ? ['JetboxWriteSummary', 'UpdateConversationAnnotations'] : []),
        ...(fault === 'none' || fault === 'send-cut' ? ['SendUserCascadeMessage'] : [])]);

      const dispatched = mutations();
      const firstMessageNotDispatched = fault === 'registration-cut' || fault === 'peer-cut' || fault === 'missing-trajectory';
      if (fault === 'peer-cut') {
        const older = path.join(path.dirname(file), 'older-native.json');
        const priorBytes = fs.readFileSync(file, 'utf8');
        const prior = JSON.parse(priorBytes);
        delete prior.operations[operationId].firstMessageNotDispatched;
        fs.writeFileSync(older, JSON.stringify(prior));
        const olderAdapter = new NativeCompanion(older, scope, source);
        assert.deepEqual((await olderAdapter.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, response);
      }
      const restarted = new NativeCompanion(file, scope, source);
      const lookup = () => restarted.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId});
      if (fault === 'registration-cut') {
        const interrupted = fs.readFileSync(file, 'utf8');
        assert.equal(JSON.parse(interrupted).created?.[response.conversationId], undefined);
        summaryPresent = false;
        assert.deepEqual((await lookup()).value, response);
        summaryPresent = true;
        cloud = true;
        assert.deepEqual((await lookup()).value, response);
        cloud = false;
        projectMatches = false;
        assert.deepEqual((await lookup()).value, response);
        projectMatches = true;
        assert.equal(fs.readFileSync(file, 'utf8'), interrupted);
        assert.deepEqual(mutations(), dispatched);
      }
      const recoveredReceipt = firstMessageNotDispatched || fault === 'create-cut' ? {...response, phase:'finished', status:'failed'} : response;
      assert.deepEqual((await lookup()).value, recoveredReceipt);
      assert.deepEqual((await restarted.handle(operationId, 'backend.v1.turns.submit', ask)).value, recoveredReceipt);
      assert.equal((await restarted.handle(operationId, 'backend.v1.turns.submit', {...ask,text:'不同內容'})).code, 'request-id-conflict');
      assert.deepEqual(mutations(), dispatched);
      const list = (await restarted.handle(randomUUID(), 'backend.v1.conversations.list', {})).value;
      assert.ok(Array.isArray(list));
      assert.equal(list.length, registered ? 1 : 0);
      if (!registered) {
        // The abandoned creation is never repeated. Only a new user operation starts another chat.
        const nextId = randomUUID();
        const next = (await restarted.handle(nextId, 'backend.v1.turns.submit', ask)).value;
        assert.ok(isReceipt(next));
        assert.equal(next.operationId, nextId);
        assert.notEqual(next.candidateNativeCid, response.candidateNativeCid);
        assert.deepEqual(mutations(), [...dispatched, 'StartCascade']);
        const reopened = new NativeCompanion(file, scope, source);
        assert.deepEqual((await reopened.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, recoveredReceipt);
        assert.deepEqual((await reopened.handle(operationId, 'backend.v1.turns.submit', ask)).value, recoveredReceipt);
        assert.deepEqual(mutations(), [...dispatched, 'StartCascade']);
      } else {
        const [conversation] = list;
        assert.ok(isConversation(conversation));
        assert.equal(conversation.nativeCid, nativeCid);
        assert.equal(conversation.id, response.conversationId);
        assert.equal(conversation.title, ask.text);
        if (firstMessageNotDispatched) {
          assert.equal(conversation.pending, undefined);
          const reopened = new NativeCompanion(file, scope, source);
          assert.deepEqual((await reopened.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value, recoveredReceipt);
          assert.deepEqual(mutations(), dispatched);
          const nextId = randomUUID();
          const next = await reopened.handle(nextId, 'backend.v1.turns.submit', {...ask,target:{conversationId:conversation.id}});
          if (fault === 'missing-trajectory') {
            assert.equal(next.code, 'companion-native-receipt-identity-missing');
            assert.deepEqual(mutations(), dispatched);
          } else {
            assert.ok(isReceipt(next.value));
            assert.equal(next.value.operationId, nextId);
            assert.equal(next.value.conversationId, conversation.id);
            assert.deepEqual(mutations(), [...dispatched, 'SendUserCascadeMessage']);
          }
          return;
        }
        steps = 2;
        assert.equal((await restarted.handle(randomUUID(), 'backend.v1.conversations.get', {id:conversation.id})).code,
          'companion-native-history-unavailable');
        transcript = log(input('第一筆桌寵訊息'),reply('公開回覆'));
        const history = (await restarted.handle(randomUUID(), 'backend.v1.conversations.get', {id:conversation.id})).value;
        assert.ok(isHistory(history));
        assert.equal(history.turns.length, 1);
        assert.equal(history.turns[0].reply, '公開回覆');
        if (clientMessageId) {
          assert.equal(history.turns[0].id, response.turnId);
          assert.deepEqual((await restarted.handle(randomUUID(), 'backend.v1.operations.get', {id:operationId})).value,
            {...response, phase:'finished', status:'confirmed'});
        }
        assert.deepEqual(mutations(), dispatched);
      }
    });
  }
});

test('native receipt recovery uses the original client message ID, including after a lost send ACK', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'碎碎念 QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  const workspace = 'file:///C:/isolated/companion';
  const ask = {target:{conversationId:binding.id}, text:'相同文字', trigger:'text', memories:[],
    persona:{tone:'warm', revision:1, instructions:''}};
  const id = randomUUID();
  let clientMessageId: string | undefined;
  let transcript = log(...first);
  let sends = 0;
  let fault: 'none' | 'wrong-trajectory' | 'wrong-cid' | 'wrong-step' | 'missing-step' | 'duplicate-id' = 'none';
  const read = new Map<number, string | undefined>();
  const source = localCompanionSource({configured:true,
    activitySnapshot: async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:true, state:'idle', mode:'inactive'}],
    conversationCloud: async () => false,
    call: async (method: string, payload: any) => {
      switch (method) {
        case 'ReadProject': return {project:{id:scope.projectId, backendType:1, projectResources:{resources:[{folderUri:workspace}]}}};
        case 'GetConversationMetadata':
          assert.equal(payload.conversationId, binding.cid);
          return {metadata:{projectId:scope.projectId, workspaceUris:[workspace]}, trajectoryId, numSteps:stepsIn(transcript)};
        case 'GetUserSettings': return {userSettings:{lastSelectedCascadeModel:246}};
        case 'GetUserStatus': return availableModels;
        case 'SendUserCascadeMessage': {
          sends++;
          const state = JSON.parse(fs.readFileSync(file, 'utf8'));
          assert.equal(payload.cascadeId, binding.cid);
          assert.deepEqual(payload.items, [{text:ask.text}]);
          if (sends === 1) {
            clientMessageId = payload.clientMessageId;
            assert.ok(clientMessageId);
            assert.equal(state.operations[id].message.id, clientMessageId);
            assert.equal(state.operations[id].message.firstStep, 4);
            assert.notEqual(clientMessageId, id);
            assert.notEqual(clientMessageId, state.operations[id].turnId);
            throw Error('send acknowledgement lost');
          }
          assert.notEqual(payload.clientMessageId, clientMessageId);
          return {};
        }
        case 'GetTrajectoryTurns':
          assert.equal(payload.cascadeId, binding.cid);
          assert.equal(payload.trajectoryVerbosity, 2);
          assert.ok(payload.stepIndices.every((step: number) => read.has(step)));
          return {turns: fault === 'missing-step' ? [] : payload.stepIndices.map((step: number) => ({startStepIndex:step, firstStep:{
            metadata:{sourceTrajectoryStepInfo:{cascadeId:fault === 'wrong-cid' ? randomUUID() : binding.cid,
              trajectoryId:fault === 'wrong-trajectory' ? randomUUID() : trajectoryId, stepIndex:fault === 'wrong-step' ? step + 1 : step}},
            userInput:{clientMessageId:fault === 'duplicate-id' ? clientMessageId : read.get(step), hidden:'secret'},
          }}))};
        default: assert.fail(method);
      }
    },
  } as RpcClient, scope.projectId, () => transcript);
  const initial = new NativeCompanion(file, scope, source);
  const attempt = (await initial.handle(id,'backend.v1.turns.submit',ask)).value;
  assert.ok(isReceipt(attempt));
  assert.equal(attempt.phase,'intent');
  assert.equal(attempt.status,'unknown');
  assert.ok(!JSON.stringify(attempt).includes(clientMessageId!));

  const restarted = new NativeCompanion(file, scope, source);
  const lookup = () => restarted.handle(randomUUID(),'backend.v1.operations.get',{id});
  const events = () => restarted.handle(randomUUID(),'backend.v1.events.snapshot',{after:0});
  read.set(4, undefined);
  transcript = log(...first,input(ask.text),reply('Desktop 手動回覆'));
  assert.deepEqual((await lookup()).value,attempt);
  assert.equal((await events()).code,'companion-native-receipt-unavailable');
  read.set(4,randomUUID());
  assert.deepEqual((await lookup()).value,attempt);
  const ownReply = '桌寵回覆';
  read.set(6,clientMessageId);
  transcript = log(...first,input(ask.text),reply('Desktop 手動回覆'),input(ask.text),reply(ownReply));
  for (const shape of ['wrong-cid','wrong-trajectory','wrong-step','missing-step'] as const) {
    fault = shape;
    assert.deepEqual((await lookup()).value,attempt);
    assert.equal((await events()).code,'companion-native-receipt-unavailable');
  }
  read.set(8,randomUUID());
  transcript = log(...first,input(ask.text),reply('Desktop 手動回覆'),input(ask.text),reply(ownReply),input(ask.text),reply('第三筆'));
  fault = 'duplicate-id';
  assert.equal((await events()).code,'companion-native-receipt-conflict');
  fault = 'none';
  transcript = log(...first,input(ask.text),reply('Desktop 手動回覆'),input('不同文字'),reply(ownReply),input(ask.text),reply('第三筆'));
  assert.equal((await events()).code,'companion-native-receipt-conflict');
  transcript = log(...first,input(ask.text),reply('Desktop 手動回覆'),input(ask.text),reply(ownReply),input(ask.text),reply('第三筆'));
  const finished = (await lookup()).value;
  assert.deepEqual(finished,{...attempt,phase:'finished',status:'confirmed'});
  const restored = new NativeCompanion(file, scope, source);
  assert.deepEqual((await restored.handle(id,'backend.v1.turns.submit',ask)).value,finished);
  assert.equal(sends,1);
  const page = (await restored.handle(randomUUID(),'backend.v1.events.snapshot',{after:0})).value;
  const history = (await restored.handle(randomUUID(),'backend.v1.conversations.get',{id:binding.id})).value;
  assert.ok(isEventPage(page));
  assert.ok(isHistory(history));
  assert.deepEqual(page.completed.map(row => row.turn),history.turns);
  assert.deepEqual(history.turns.map(row => row.trigger),['native','native','text','native']);
  assert.equal(history.turns[2].id,attempt.turnId);
  assert.equal(history.turns[2].reply,ownReply);
  assert.equal(history.conversation.pending,undefined);
  assert.ok(!JSON.stringify(history).includes(clientMessageId!));
  assert.ok(!JSON.stringify(history).includes('secret'));
  assert.equal((await restored.handle(randomUUID(),'backend.v1.turns.submit',ask)).status,'confirmed');
  assert.equal(sends,2);
  assert.doesNotThrow(() => new NativeCompanion(file, scope, source));
});

test('a turn whose message record was never stored settles as failed and releases its conversation', async t => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId:randomUUID(), label:'QA', conversations:[binding]};
  const trajectoryId = randomUUID();
  const transcript = log(...first);
  let sends = 0;
  const source = {
    inspect:async () => ({idle:true, transcript, trajectoryId, stepCount:stepsIn(transcript)}),
    prepareSend:async () => async () => {sends++;},
    inputIds:async () => new Map<number, string>(),
  };
  const adapter = new NativeCompanion(file, scope, source);
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.events.snapshot', {after:0})).status, 'confirmed');
  const ask = {target:{conversationId:binding.id}, text:'桌寵送出', trigger:'text', memories:[],
    persona:{tone:'warm', revision:1, instructions:''}};
  const id = randomUUID();
  const lookup = (target: NativeCompanion) => target.handle(randomUUID(), 'backend.v1.operations.get', {id});
  const sent = (await adapter.handle(id, 'backend.v1.turns.submit', ask)).value;
  assert.ok(isReceipt(sent));
  assert.equal(sends, 1);
  sends = 0;
  // Until 0.3.36 the intent was stored before the message record, and nothing was sent without that record.
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  const {message: _, ...intent} = store.operations[id];
  store.operations[id] = {...intent, phase:'intent', status:'unknown'};
  fs.writeFileSync(file, JSON.stringify(store));
  const interrupted = fs.readFileSync(file);
  const attempt = {...sent, phase:'intent', status:'unknown'};
  const older = new NativeCompanion(file, scope, source);
  // A receipt that cannot be stored stays unknown.
  const rename = fs.renameSync;
  const locked = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === file) throw Object.assign(Error('fixture store write failure'), {code:'EIO'});
    rename(from, to);
  });
  try {assert.deepEqual((await lookup(older)).value, attempt);}
  finally {locked.mock.restore();}
  const failed = {...attempt, phase:'finished', status:'failed'};
  assert.deepEqual((await lookup(older)).value, failed);
  // The same record settles after a restart, and the settled store can be opened again.
  fs.writeFileSync(file, interrupted);
  assert.deepEqual((await lookup(new NativeCompanion(file, scope, source))).value, failed);
  const reopened = new NativeCompanion(file, scope, source);
  assert.deepEqual((await reopened.handle(id, 'backend.v1.turns.submit', ask)).value, failed);
  assert.equal(sends, 0);
  const next = (await reopened.handle(randomUUID(), 'backend.v1.turns.submit', ask)).value;
  assert.ok(isReceipt(next));
  assert.equal(next.phase, 'accepted');
  assert.equal(sends, 1);
});

test('native memory context is scoped to the bound project and stays separate from the original message', async () => {
  const file = path.join(createTestDirectory(), 'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const workspace = pathToFileURL(path.join(path.dirname(file), 'bound')).href;
  const scope = {projectId:randomUUID(), label:'碎碎念 QA', conversations:[binding], personaWorkspace:workspace, memoryContext:true as const};
  const trajectoryId = randomUUID();
  const ask = {target:{conversationId:binding.id}, text:'今天要喝什麼？', trigger:'text', memories:['測試偏好「雨天喝茶」\n第二行'],
    persona:{tone:'warm', revision:1, instructions:''}};
  const id = randomUUID();
  const calls: Array<{method:string; payload:any}> = [];
  let transcript = log(...first);
  let returnedWorkspace = workspace;
  let returnedTrajectory: string | undefined = trajectoryId;
  let attachReceiptId = true;
  let clientMessageId: string | undefined;
  const rpc = {configured:true,
    activitySnapshot:async ([cid]) => [{cid, observedAt:1, source:'native-summary', present:true, state:'idle', mode:'inactive'}],
    conversationCloud:async () => false,
    async call(method:string, payload:any) {
      calls.push({method,payload});
      if (method === 'ReadProject') return {project:{id:scope.projectId, backendType:1, projectResources:{resources:[{folderUri:returnedWorkspace}]}}};
      if (method === 'GetConversationMetadata') return {metadata:{projectId:scope.projectId, workspaceUris:[returnedWorkspace]},
        trajectoryId:returnedTrajectory, numSteps:stepsIn(transcript)};
      if (method === 'GetUserSettings') return {userSettings:{lastSelectedCascadeModel:246}};
      if (method === 'GetUserStatus') return availableModels;
      if (method === 'SendUserCascadeMessage') {clientMessageId = payload.clientMessageId;return {};}
      if (method === 'GetTrajectoryTurns') return {turns:[{startStepIndex:4, firstStep:{
        metadata:{sourceTrajectoryStepInfo:{cascadeId:binding.cid, trajectoryId, stepIndex:4}},
        userInput:{clientMessageId:attachReceiptId ? clientMessageId : undefined},
      }}]};
      assert.fail(method);
    }} as RpcClient;
  const source = localCompanionSource(rpc, scope.projectId, () => transcript, workspace, true);
  const unconfigured = new NativeCompanion(path.join(path.dirname(file), 'plain.json'), {...scope,memoryContext:undefined}, source);
  assert.equal((await unconfigured.handle(id,'backend.v1.turns.submit',ask)).code,'companion-memory-context-unavailable');
  assert.equal(calls.length, 0);
  const adapter = new NativeCompanion(file, scope, source);
  returnedWorkspace = pathToFileURL(path.join(path.dirname(file),'different')).href;
  assert.equal((await adapter.handle(randomUUID(),'backend.v1.turns.submit',ask)).code,'companion-native-scope-mismatch');
  assert.ok(!calls.some(row=>row.method === 'SendUserCascadeMessage'));
  returnedWorkspace = workspace;
  returnedTrajectory = undefined;
  assert.equal((await adapter.handle(randomUUID(),'backend.v1.turns.submit',ask)).code,'companion-memory-context-unavailable');
  assert.ok(!calls.some(row=>row.method === 'SendUserCascadeMessage'));
  returnedTrajectory = trajectoryId;
  const submitted = (await adapter.handle(id,'backend.v1.turns.submit',ask)).value;
  assert.ok(isReceipt(submitted));
  const [send] = calls.filter(row=>row.method === 'SendUserCascadeMessage');
  assert.equal(send.payload.cascadeId,binding.cid);
  assert.equal(send.payload.items.length,2);
  assert.deepEqual(send.payload.items[1],{text:ask.text});
  const block = send.payload.items[0].item.textBlock;
  assert.equal(block.label,'Gemini Pet 記憶');
  assert.deepEqual(JSON.parse(block.content.split('\n').at(-1)),ask.memories);
  assert.ok(!fs.readFileSync(file,'utf8').includes('雨天喝茶'));
  const restored = new NativeCompanion(file,scope,source);
  assert.equal((await restored.handle(id,'backend.v1.turns.submit',{...ask,memories:[]})).code,'request-id-conflict');
  assert.deepEqual((await restored.handle(id,'backend.v1.turns.submit',ask)).value,submitted);
  assert.equal(calls.filter(row=>row.method === 'SendUserCascadeMessage').length,1);
  transcript = log(...first,input(ask.text + '\n雨天喝茶'),reply('模型回覆'));
  attachReceiptId = false;
  const getHistory = () => restored.handle(randomUUID(),'backend.v1.conversations.get',{id:binding.id});
  assert.equal((await getHistory()).code,'companion-native-receipt-unavailable');
  attachReceiptId = true;
  assert.equal((await getHistory()).code,'companion-native-receipt-conflict');
  assert.ok(!fs.readFileSync(file,'utf8').includes('雨天喝茶'));
  transcript = log(...first,input(ask.text),reply('一個公開回覆'));
  const history = (await getHistory()).value;
  assert.ok(isHistory(history));
  assert.equal(history.turns.at(-1)?.id,submitted.turnId);
  assert.equal(history.turns.at(-1)?.text,ask.text);
  assert.ok(!JSON.stringify(history).includes('雨天喝茶'));
});

test('native proactive turns carry the written persona separately from the public request', async () => {
  const projectId = randomUUID();
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const persona = {tone:'quiet', revision:7, instructions:'稱呼對方為松露。'} as const;
  const payloads: any[] = [];
  const rpc = {configured:true, async call(method:string,payload:unknown) {
    if (method === 'ReadProject') return {project:{id:projectId}};
    if (method === 'GetUserSettings') return {userSettings:{lastSelectedCascadeModel:246}};
    if (method === 'GetUserStatus') return availableModels;
    if (method === 'SendUserCascadeMessage') {payloads.push(payload);return {};}
    assert.fail(method);
  }} as RpcClient;
  const source = localCompanionSource(rpc,projectId,()=> '');
  const sample = {idle:true, transcript:'', trajectoryId:randomUUID()};
  const message = {target:{conversationId:binding.id}, text:companionPrompts.proactive, memories:[],persona};
  const send = await source.prepareSend!(binding,{...message,trigger:'proactive'},sample);
  await send(randomUUID());
  const ordinary = await source.prepareSend!(binding,{...message,trigger:'text'},sample);
  await ordinary(randomUUID());
  assert.equal(payloads[0].cascadeId,binding.cid);
  const [context,publicText] = payloads[0].items;
  assert.equal(context.item.textBlock.label,'Gemini Pet 碎碎念角色指引');
  assert.match(context.item.textBlock.content,/Persona revision: 7/);
  assert.match(context.item.textBlock.content,/以安靜、簡短的語氣回應。/);
  assert.match(context.item.textBlock.content,/稱呼對方為松露。/);
  assert.deepEqual(publicText,{text:companionPrompts.proactive});
  assert.deepEqual(payloads[1].items,[publicText]);
});

test('the native role reference is removed only from the matched proactive receipt', async () => {
  const file = path.join(createTestDirectory(),'native.json');
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const projectId = randomUUID();
  const personaWorkspace = pathToFileURL(path.dirname(file)).href;
  const scope = {projectId, label:'碎碎念 QA', conversations:[binding], personaWorkspace, automaticTurns:true as const};
  const persona = {tone:'quiet', revision:7, instructions:'稱呼對方為松露。'} as const;
  const written = {containerId:projectId, revision:7, state:'written' as const};
  const rules = {isWritten:()=>true, isRevisionWritten:()=>true, verifyRevision:async()=>true,
    status:async()=>written, apply:async()=>written};
  const operation = randomUUID();
  const trajectoryId = randomUUID();
  let transcript = log(...first);
  let clientMessageId: string | undefined;
  let dispatches = 0;
  const source = {
    inspect:async()=>({idle:true,transcript,trajectoryId,stepCount:stepsIn(transcript)}),
    prepareSend:async()=>async (id: string)=>{clientMessageId=id;dispatches++;},
    inputIds:async()=>new Map([[4,clientMessageId!],[6,randomUUID()]]),
  };
  const adapter = new NativeCompanion(file,scope,source,rules);
  const turn = {target:{conversationId:binding.id},text:companionPrompts.proactive,trigger:'proactive',persona,memories:[]};
  const sent = (await adapter.handle(operation,'backend.v1.turns.submit',turn)).value;
  assert.ok(isReceipt(sent));
  const annotated = '@[Gemini Pet 碎碎念角色指引]'+turn.text;
  transcript = log(...first,input(annotated),reply('松露，今天過得好嗎？'),input(annotated),reply('這是原生輸入。'));
  const restored = new NativeCompanion(file,scope,source,rules);
  const recovered = await restored.handle(randomUUID(),'backend.v1.operations.get',{id:operation});
  assert.deepEqual(recovered.value,{...sent,phase:'finished',status:'confirmed'});
  const again = new NativeCompanion(file,scope,source,rules);
  const history = (await again.handle(randomUUID(),'backend.v1.conversations.get',{id:binding.id})).value;
  assert.ok(isHistory(history));
  assert.deepEqual(history.turns.slice(-2).map(row=>[row.text,row.trigger]),[[turn.text,'proactive'],[annotated,'native']]);
  assert.deepEqual((await again.handle(operation,'backend.v1.turns.submit',turn)).value,recovered.value);
  assert.equal(dispatches,1);
});

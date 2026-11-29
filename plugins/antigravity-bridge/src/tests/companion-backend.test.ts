import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {CompanionRouter, MockCompanion, mockFile} from '../companion-backend';
import {
  isContainer, isDescription, isEventPage, isHistory, isReceipt, PAGE_SIZE,
  type CompanionReceipt, type TurnInput,
} from '../companion-contract';

function fixture() {
  const root = path.resolve(__dirname, '../../../../.work/qa/companion');
  fs.mkdirSync(root, {recursive: true});
  return path.join(fs.mkdtempSync(path.join(root, 'bridge-test-')), 'backend.json');
}
function input(backend: MockCompanion): TurnInput {
  const containers = backend.handle(randomUUID(), 'backend.v1.containers.list', undefined);
  assert.ok(Array.isArray(containers) && isContainer(containers[0]));
  return {target: {containerId: containers[0].id}, text: '我喜歡雨天', trigger: 'text',
    persona: {tone: 'warm', revision: 1, instructions: ''}, memories: []};
}
const nextTick = () => new Promise<void>(resolve => setImmediate(resolve));

test('companion operations persist acceptance, suppress replay and expose only their public receipt', async () => {
  const file = fixture();
  let requests = 0;
  let finish!: (value: {reply: string}) => void;
  const service = new MockCompanion(file, () => {
    requests++;
    return new Promise(resolve => {finish = resolve;});
  });
  const params = input(service);
  const operation = randomUUID();
  const receipt = service.handle(operation, 'backend.v1.turns.submit', params);
  assert.ok(isReceipt(receipt));
  assert.equal(receipt.status, 'pending');
  assert.deepEqual(service.handle(operation, 'backend.v1.turns.submit', params), receipt);
  assert.throws(() => service.handle(operation, 'backend.v1.turns.submit', {...params, text: 'different'}), /request-id-conflict/);
  assert.throws(() => service.handle(randomUUID(), 'backend.v1.turns.submit', {...params, target: {conversationId: receipt.conversationId}}), /unresolved/);
  assert.throws(() => service.handle(randomUUID(), 'backend.v1.conversations.remove', {id: receipt.conversationId}), /pending/);
  const restarted = new MockCompanion(file, async () => {requests++; return {reply: 'unexpected'};});
  const unknown = restarted.handle(randomUUID(), 'backend.v1.operations.get', {id: operation});
  assert.ok(isReceipt(unknown));
  assert.equal(unknown.status, 'unknown');
  assert.throws(() => restarted.handle(randomUUID(), 'backend.v1.conversations.remove', {id: unknown.conversationId}), /pending/);
  assert.deepEqual(new MockCompanion(file).handle(randomUUID(), 'backend.v1.operations.get', {id: operation}), unknown);
  assert.deepEqual(restarted.handle(operation, 'backend.v1.turns.submit', params), unknown);
  assert.equal(requests, 1);
  finish({reply: '我有聽到。'});
  await nextTick();
  const complete = new MockCompanion(file).handle(randomUUID(), 'backend.v1.operations.get', {id: operation});
  assert.ok(isReceipt(complete));
  assert.equal(complete.status, 'confirmed');
  assert.equal(complete.conversationId, receipt.conversationId);
  assert.notEqual(complete.turnId, complete.operationId);
});

test('event and history pages remain ordered after deletion, with old mutation IDs retained', async () => {
  const service = new MockCompanion(fixture());
  let params = input(service);
  let conversation: string | undefined;
  let original: {id: string; params: TurnInput; receipt: CompanionReceipt} | undefined;
  for (let index = 0; index < PAGE_SIZE + 2; index++) {
    const id = randomUUID();
    const receipt = service.handle(id, 'backend.v1.turns.submit', params);
    assert.ok(isReceipt(receipt));
    original ??= {id, params, receipt};
    conversation = receipt.conversationId;
    params = {...params, target: {conversationId: conversation}};
    await nextTick();
  }
  const first = service.handle(randomUUID(), 'backend.v1.events.snapshot', {after: 0});
  assert.ok(isEventPage(first));
  assert.equal(first.completed.length, PAGE_SIZE);
  const second = service.handle(randomUUID(), 'backend.v1.events.snapshot', {after: first.cursor, epoch: first.epoch});
  assert.ok(isEventPage(second));
  assert.equal(second.completed.length, 2);
  assert.equal(second.cursor, second.revision);
  const latest = service.handle(randomUUID(), 'backend.v1.conversations.get', {id: conversation});
  assert.ok(isHistory(latest));
  const older = service.handle(randomUUID(), 'backend.v1.conversations.get', {id: conversation, before: latest.turns[0].sequence});
  assert.ok(isHistory(older));
  assert.equal(older.turns.length, 2);
  service.handle(randomUUID(), 'backend.v1.conversations.remove', {id: conversation});
  const replay = service.handle(original!.id, 'backend.v1.turns.submit', original!.params);
  assert.ok(isReceipt(replay));
  assert.equal(replay.conversationId, conversation);
  assert.deepEqual(service.handle(randomUUID(), 'backend.v1.conversations.list', undefined), []);
});

test('production describe keeps native disabled and corrupt fixture data is preserved', () => {
  const id = randomUUID();
  const dry = new CompanionRouter();
  const reported = dry.handle(id, 'backend.v1.describe', null).value;
  assert.ok(isDescription(reported));
  assert.deepEqual(reported.capabilities.send,
    {supported: false, verification: 'unverified', health: 'unavailable'});
  assert.equal(dry.handle(id, 'backend.v1.turns.submit', {}).status, 'failed');
  const file = fixture();
  fs.writeFileSync(file, '{"version":2}');
  const corrupt = new CompanionRouter(file);
  const unavailable = corrupt.handle(id, 'backend.v1.describe', null).value;
  assert.ok(isDescription(unavailable));
  assert.deepEqual(unavailable.capabilities.send,
    {supported: true, verification: 'offline', health: 'unavailable'});
  assert.equal(corrupt.handle(id, 'backend.v1.turns.submit', {}).code, 'companion-store-invalid');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"version":2}');
  assert.throws(() => mockFile(path.dirname(file), {AGY_BRIDGE_COMPANION_MOCK: '1'}), /isolation-required/);
});

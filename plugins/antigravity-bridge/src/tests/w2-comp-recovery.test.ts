import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {NativeCompanion} from '../companion-native';
import {isConversation} from '../companion-contract';
import {EventHub} from '../events';
import {ObserverWorker} from '../platform';
import {BridgeSession} from '../session';
import {pruneTemporary} from '../storage';
import type {BridgeClient} from '../client';
import {createTestDirectory} from './scratch';

test('one slow chat is skipped, while repeated or long stalls end the list early', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const conversations = Array.from({length:4}, () => ({id:randomUUID(), cid:randomUUID(), title:'QA'}));
  const stalls = new Map<string, [number, string]>(), inspected: string[] = [];
  const adapter = new NativeCompanion(path.join(createTestDirectory(), 'native.json'), {projectId:randomUUID(), label:'QA', conversations}, {
    inspect: async ({cid}) => {
      inspected.push(cid);
      const [time, code] = stalls.get(cid) ?? [2000, ''];
      now += time;
      if (code) throw Error(code);
      return {idle:true, transcript:'', trajectoryId:cid, stepCount:0};
    },
    prepareSend: async () => assert.fail('nothing is sent'),
  });
  const list = async () => {
    inspected.length = 0;
    const {code, value} = await adapter.handle(randomUUID(), 'backend.v1.conversations.list', {});
    assert.ok(value === undefined || Array.isArray(value) && value.every(isConversation));
    return {code, unavailable:value?.map(row => row.unavailable === true)};
  };
  const [first, second] = conversations;
  // Healthy but slow chats never count as stalls.
  assert.deepEqual(await list(), {code:'ok', unavailable:[false, false, false, false]});
  stalls.set(first.cid, [2500, 'rpc-timeout']);
  assert.deepEqual(await list(), {code:'ok', unavailable:[true, false, false, false]});
  assert.equal((await adapter.handle(randomUUID(), 'backend.v1.conversations.get', {id:first.id})).code, 'companion-native-unavailable');
  stalls.set(second.cid, [2500, 'rpc-timeout']);
  assert.equal((await list()).code, 'companion-native-unavailable');
  assert.equal(inspected.length, 2);
  stalls.set(first.cid, [5000, 'companion-native-state-unavailable']);
  assert.equal((await list()).code, 'companion-native-state-unavailable');
  assert.equal(inspected.length, 1);
});

test('only old temporary files with a generated name are removed, and links are left alone', () => {
  const data = createTestDirectory(), inbox = path.join(data, 'inbox'), outside = createTestDirectory();
  fs.mkdirSync(inbox);
  const now = Date.now(), old = new Date(now - 2 * 3600000);
  const create = (dir: string, name: string, at = old) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'x');
    fs.utimesSync(file, at, at);
    return file;
  };
  const temporary = (name: string) => name + '.' + randomUUID() + '.tmp';
  const removed = [create(data, temporary('activity-checkpoint.json')), create(inbox, temporary('abc.json'))];
  const kept = [create(data, temporary('access.json'), new Date(now)), create(data, 'notes.tmp'), create(data, 'native-companion.json'),
    create(inbox, 'abc.json'), create(outside, temporary('other.json'))];
  const directory = path.join(data, temporary('directory'));
  fs.mkdirSync(directory);
  fs.utimesSync(directory, old, old);
  const linked = path.join(data, 'linked');
  fs.symlinkSync(outside, linked, 'junction');
  pruneTemporary([data, inbox, linked, path.join(data, 'missing')], now);
  assert.deepEqual(removed.map(file => fs.existsSync(file)), [false, false]);
  assert.ok([...kept, directory].every(file => fs.existsSync(file)));
});

test('a worker that never answers falls back to one-shot mode, and any answer resets the count', {timeout:180000}, async () => {
  const dir = createTestDirectory('observer-'), script = path.join(dir, 'worker.cjs'), plan = path.join(dir, 'plan');
  fs.writeFileSync(script, `
    const fs = require('node:fs');
    process.stdin.on('data', () => {
      const [step, ...rest] = fs.readFileSync(process.argv[2], 'utf8').split(' ');
      fs.writeFileSync(process.argv[2], rest.join(' '));
      if (step === 'malformed') console.log('not json');
      if (step === 'good') console.log('{"ok":true}');
    }).on('end', () => process.exit());
  `);
  for (const [steps, timeout] of [['malformed good malformed malformed', 60000], ['hang hang', 1500]] as const) {
    fs.writeFileSync(plan, steps);
    const worker = new ObserverWorker(process.execPath, [script, plan], {timeout});
    try {
      for (const step of steps.split(' ')) {
        assert.equal(worker.unsupported, false);
        if (step === 'good') assert.equal((await worker.request()).ok, true);
        else await assert.rejects(worker.request(), /platform-result-unconfirmed/);
      }
      // The worker that answered was replaced once, so only failures without any answer count.
      if (steps.startsWith('malformed')) {
        assert.equal(worker.unsupported, false);
        fs.writeFileSync(plan, 'malformed');
        await assert.rejects(worker.request());
      }
      assert.equal(worker.unsupported, true);
    } finally {worker.dispose();}
  }
});

test('one inbox batch reads an unchanged transcript afresh once and never deeply for stale hooks', () => {
  const data = createTestDirectory(), inbox = path.join(data, 'inbox'), cid = randomUUID(), now = Date.now();
  fs.mkdirSync(inbox);
  const spool = (event: string, at: number, extra = {}) => {
    const id = randomUUID();
    fs.writeFileSync(path.join(inbox, id + '.json'), JSON.stringify({version:1, id, cid, at, event, source:'hook', ...extra}));
  };
  for (let index = 0; index < 5; index++) spool('PreInvocation', now - 3600000 + index);
  spool('Stop', now - 1800000, {fullyIdle:true});
  spool('PreInvocation', now - 1000);
  const reads: boolean[][] = [];
  const hub = new EventHub(data, (_, fresh = false, deep = false) => {reads.push([fresh, deep]);return {};});
  try {
    hub.start();
    assert.deepEqual(reads.slice(0, 7), [[true, false], ...Array(4).fill([false, false]), [false, true], [false, true]]);
    reads.length = 0;
    hub.accept({version:1, id:'live', cid, at:now, event:'Stop', source:'hook', fullyIdle:true});
    assert.deepEqual(reads, [[true, true]]);
  } finally {hub.close();}
});

test('an interrupted gap replay is requested again once and then no longer blocks the connection', async () => {
  const instanceId = 'server';
  const activity = (sequence: number) => ({apiVersion:1, instanceId, sequence, kind:'activity', at:1, value:{id:'e' + sequence}});
  for (const persistent of [false, true]) {
    const asked: number[] = [], seen: number[] = [];
    let gap = false, failures = 0;
    const client = Object.assign(new EventEmitter(), {connected:true, close() {}, async request(op: string, params?: {after: number}) {
      if (op === 'capabilities') return {status:'confirmed', value:{}};
      asked.push(params!.after);
      // The live range is 1 to 100. The replay after the gap is condensed to 98, 99 and 100.
      const sequences = !gap ? [1, 2] : params!.after < 97 ? [98, 99, 100] : [98, 99, 100].filter(value => value > params!.after);
      return {status:'confirmed', value:{instanceId, sequence:gap ? 100 : 2, gap:gap && params!.after < 97, events:sequences.map(activity), health:{sources:{}}}};
    }});
    const session = new BridgeSession(client as unknown as BridgeClient, {retryMs:5, refreshMs:60000});
    session.on('event', event => {
      if (event.sequence === 99 && (persistent || !failures)) {failures++;throw Error('listener');}
      seen.push(event.sequence);
    });
    const connected = () => new Promise<void>(resolve => session.on('status', value => {if (value) resolve();}));
    try {
      const first = connected();
      session.start();
      await first;
      gap = true;
      const second = connected();
      client.emit('disconnect');
      await second;
      assert.deepEqual(asked, persistent ? [0, 2, 2, 99] : [0, 2, 2]);
      assert.deepEqual(seen, persistent ? [1, 2, 98, 98, 100] : [1, 2, 98, 98, 99, 100]);
    } finally {session.close();}
  }
});

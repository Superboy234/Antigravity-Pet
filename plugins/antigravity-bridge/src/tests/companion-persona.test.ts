import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {workspaceMemoryRule, workspacePersona} from '../companion-persona';
import {NativeCompanion} from '../companion-native';
import {isDescription, isRejectedSubmission, isWrittenPersona, type MemoryRuleSnapshot} from '../companion-contract';
import type {RpcClient} from '../context';
import {createTestDirectory} from './scratch';

function projectRpc(projectId: string, folderUri: () => string, other: {id: string; folderUri?: string; archived?: boolean} = {id:randomUUID()}) {
  return {configured:true, async call(method: string, params: unknown) {
    const project = {id:projectId, backendType:1, projectResources:{resources:[{folderUri:folderUri()}]}};
    if (method === 'ReadProject') {
      assert.deepEqual(params, {id:projectId});
      return {project};
    }
    assert.ok(method === 'ListProjects' || method === 'ReadProjects');
    const projectIds = [projectId, other.id];
    if (method === 'ListProjects') return {projectIds};
    assert.deepEqual(params, {ids:projectIds});
    const projects: unknown[] = [project];
    if (other.folderUri) projects.push({id:other.id, backendType:1, archived:other.archived,
      projectResources:{resources:[{gitFolder:{folderUri:other.folderUri}}]}});
    return {projects};
  }} as RpcClient;
}

test('project persona is versioned, leaves existing workspace rules intact, and seals its own writes', async t => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, '碎碎念 QA');
  const rules = path.join(workspace, '.agents/rules');
  fs.mkdirSync(rules, {recursive:true});
  const userRule = path.join(rules, 'my-rule.md');
  const managed = path.join(rules, 'gemini-pet-companion.md');
  const state = path.join(qa, 'persona.json');
  fs.writeFileSync(userRule, 'User rule');
  const projectId = randomUUID();
  const uri = pathToFileURL(workspace).href;
  let folderUri = uri;
  const rpc = projectRpc(projectId, () => folderUri, {id:randomUUID(), folderUri:pathToFileURL(qa).href});
  const create = () => workspacePersona(rpc, projectId, uri, qa, state);
  const initial = create();
  const first = {revision:1, tone:'quiet', instructions:'先聽我說。'} as const;
  const second = {revision:2, tone:'playful', instructions:'----\r\n保留自訂內容。'} as const;
  fs.writeFileSync(managed, '<!-- Managed by Gemini Pet. Persona revision: 1 -->\nA user-owned collision');
  await assert.rejects(initial.apply(first), /companion-persona-file-conflict/);
  assert.ok(!fs.existsSync(state));
  fs.unlinkSync(managed);
  folderUri = pathToFileURL(path.join(qa, 'other')).href;
  await assert.rejects(initial.apply(first), /companion-persona-scope-mismatch/);
  assert.ok(!fs.existsSync(managed));
  folderUri = uri;
  assert.doesNotThrow(() => create());
  const result = await initial.apply(first);
  assert.ok(isWrittenPersona(result));
  assert.deepEqual(result, {containerId:projectId, revision:1, state:'written'});
  const original = fs.readFileSync(managed, 'utf8');
  const {hash:priorHash} = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.match(original, /^---\ntrigger: always_on\n/);
  assert.match(original, /revision: 1/);
  assert.match(original, /先聽我說。/);
  const restarted = create();
  assert.equal(restarted.isWritten(first), true);
  const persisted = fs.readFileSync(state);
  assert.deepEqual(await restarted.status(first), result);
  assert.equal(await restarted.status({...first, instructions:'different contents'}), undefined);
  assert.deepEqual(fs.readFileSync(state), persisted);
  folderUri = pathToFileURL(path.join(qa, 'other')).href;
  await assert.rejects(restarted.status(first), /companion-persona-scope-mismatch/);
  folderUri = uri;
  await assert.rejects(restarted.apply({...first, instructions:'same revision, different content'}), /version-conflict/);
  if (process.platform === 'win32') {
    const rename = fs.renameSync;
    const lockedByEditor = t.mock.method(fs,'renameSync',(source:fs.PathLike,target:fs.PathLike) => {
      if (target === managed) {
        fs.writeFileSync(managed,'external edit during lock');
        throw Object.assign(Error('fixture Windows file lock'),{code:'EPERM'});
      }
      rename(source,target);
    });
    try {
      await assert.rejects(restarted.apply(second),/companion-persona-file-conflict/);
      assert.equal(lockedByEditor.mock.calls.filter(call=>call.arguments[1]===managed).length,1);
      assert.equal(fs.readFileSync(managed,'utf8'),'external edit during lock');
    } finally {lockedByEditor.mock.restore();}
    fs.writeFileSync(managed,original);
  }
  // Interrupted replacement recovers from the original bytes with the same revision.
  const rename = fs.renameSync;
  const attempts:fs.PathLike[] = [];
  const temporarilyLocked = t.mock.method(fs,'renameSync',(source:fs.PathLike,target:fs.PathLike) => {
    if (target === managed) {
      attempts.push(source);
      if (process.platform === 'win32' && attempts.length === 1) {
        throw Object.assign(Error('fixture Windows file lock'),{code:'EBUSY'});
      }
    }
    rename(source,target);
  });
  try {await restarted.apply(second);}
  finally {temporarilyLocked.mock.restore();}
  assert.ok(attempts.length >= (process.platform === 'win32' ? 2 : 1));
  assert.equal(new Set(attempts).size,1);
  const saved = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.equal(restarted.isWritten(second), true);
  assert.match(fs.readFileSync(managed, 'utf8'), /以活潑、輕鬆的語氣回應。/);
  fs.writeFileSync(managed, original);
  await assert.rejects(create().apply(second), /file-conflict/);
  fs.writeFileSync(state, JSON.stringify({...saved, previous:priorHash}));
  const recovered = create();
  assert.equal(recovered.isWritten(second), false);
  assert.deepEqual(await recovered.apply(second), {containerId:projectId, revision:2, state:'written'});
  assert.equal(recovered.isWritten(second), true);
  await assert.rejects(recovered.apply(first), /version-conflict/);
  fs.writeFileSync(managed, 'external edit');
  assert.equal(await recovered.status(second), undefined);
  await assert.rejects(recovered.apply({...second, revision:3}), /file-conflict/);
  assert.equal(fs.readFileSync(managed, 'utf8'), 'external edit');
  assert.equal(fs.readFileSync(userRule, 'utf8'), 'User rule');
  assert.throws(() => workspacePersona(rpc, projectId, uri, workspace, state), /scope-mismatch/);
});

test('a deleted managed rule can be written again without replacing a file created meanwhile', async t => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, 'workspace');
  fs.mkdirSync(workspace);
  const uri = pathToFileURL(workspace).href, projectId = randomUUID();
  const rpc = projectRpc(projectId, () => uri, {id:randomUUID(), folderUri:pathToFileURL(qa).href});
  const rules = path.join(workspace, '.agents/rules');
  const cases = [
    {file:path.join(rules, 'gemini-pet-companion.md'), kind:'persona', state:path.join(qa, 'persona.json'),
      open:() => workspacePersona(rpc, projectId, uri, qa, path.join(qa, 'persona.json')),
      value:(revision: number) => ({revision, tone:'quiet' as const, instructions:'先聽我說。'})},
    {file:path.join(rules, 'gemini-pet-memory.md'), kind:'memory-rule', state:path.join(qa, 'memory.json'),
      open:() => workspaceMemoryRule(rpc, projectId, uri, qa, path.join(qa, 'memory.json')),
      value:(revision: number) => ({revision, entries:[]})},
  ];
  for (const {file, kind, state, open, value} of cases) {
    const apply = (revision: number) => open().apply(value(revision) as never);
    await apply(2);
    fs.rmSync(path.join(workspace, '.agents'), {recursive:true});
    await assert.rejects(apply(1), new RegExp(`companion-${kind}-version-conflict`));
    assert.equal(fs.existsSync(file), false);
    assert.ok(isWrittenPersona(await apply(2)));
    assert.ok(open().isRevisionWritten(2));
    fs.unlinkSync(file);
    assert.ok(isWrittenPersona(await apply(3)));
    assert.ok(open().isRevisionWritten(3));

    fs.unlinkSync(file);
    const rename = fs.renameSync, link = fs.linkSync;
    const beforeCheck = t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
      rename(source, target);
      if (target === state) fs.writeFileSync(file, 'user rule');
    });
    try {await assert.rejects(apply(3), /file-conflict/);} finally {beforeCheck.mock.restore();}
    assert.equal(fs.readFileSync(file, 'utf8'), 'user rule');
    await assert.rejects(apply(4), /file-conflict/);
    fs.unlinkSync(file);
    const afterCheck = t.mock.method(fs, 'linkSync', (source: fs.PathLike, target: fs.PathLike) => {
      fs.writeFileSync(target, 'late user rule');
      link(source, target);
    });
    try {await assert.rejects(apply(3), /EEXIST/);} finally {afterCheck.mock.restore();}
    assert.equal(fs.readFileSync(file, 'utf8'), 'late user rule');
    fs.unlinkSync(file);
    assert.ok(isWrittenPersona(await apply(3)));
  }
});

test('a missing managed rule is written again and an identical one is adopted, while other contents stay a conflict', async () => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, 'workspace');
  fs.mkdirSync(workspace);
  const uri = pathToFileURL(workspace).href;
  const projectId = randomUUID();
  const rpc = projectRpc(projectId, () => uri, {id:randomUUID(), folderUri:pathToFileURL(qa).href});
  const managed = path.join(workspace, '.agents/rules/gemini-pet-companion.md');
  const state = path.join(qa, 'persona.json');
  const create = () => workspacePersona(rpc, projectId, uri, qa, state);
  const first = {revision:1, tone:'quiet', instructions:'先聽我說。'} as const;
  const second = {...first, revision:2, tone:'playful'} as const;
  const written = (revision: number) => ({containerId:projectId, revision, state:'written'});
  await create().apply(first);
  const original = fs.readFileSync(managed, 'utf8');
  const sealed = fs.readFileSync(state, 'utf8');

  // The state file is gone, and the rule already has the contents of this revision.
  fs.unlinkSync(state);
  await assert.rejects(create().apply(second), /companion-persona-file-conflict/);
  assert.equal(fs.existsSync(state), false);
  assert.deepEqual(await create().apply(first), written(1));
  assert.equal(fs.readFileSync(managed, 'utf8'), original);
  assert.equal(fs.readFileSync(state, 'utf8'), sealed);
  assert.equal(create().isWritten(first), true);

  // The rule is gone, alone or with its folders. Reading the status does not write it.
  fs.unlinkSync(managed);
  assert.equal(await create().status(first), undefined);
  assert.equal(fs.existsSync(managed), false);
  assert.deepEqual(await create().apply(first), written(1));
  assert.equal(fs.readFileSync(managed, 'utf8'), original);
  assert.equal(fs.readFileSync(state, 'utf8'), sealed);
  fs.rmSync(path.join(workspace, '.agents'), {recursive:true});
  await assert.rejects(create().apply({...first, instructions:'same revision, different content'}), /version-conflict/);
  assert.deepEqual(await create().apply(second), written(2));
  assert.equal(create().isWritten(second), true);
  fs.unlinkSync(managed);
  await assert.rejects(create().apply(first), /version-conflict/);
  assert.equal(fs.existsSync(managed), false);

  fs.writeFileSync(managed, 'external edit');
  await assert.rejects(create().apply(second), /companion-persona-file-conflict/);
  assert.equal(fs.readFileSync(managed, 'utf8'), 'external edit');
});

test('persona writes and status require a complete inventory without another project mounting the rule directory', async () => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, 'companion');
  const nested = path.join(workspace, 'nested');
  const sibling = path.join(qa, 'companion-other');
  fs.mkdirSync(nested, {recursive:true});
  fs.mkdirSync(sibling);
  const managed = path.join(workspace, '.agents/rules/gemini-pet-companion.md');
  const state = path.join(qa, 'persona.json');
  const uri = pathToFileURL(workspace).href;
  const projectId = randomUUID();
  const other = {id:randomUUID(), folderUri:uri, archived:false};
  const persona = workspacePersona(projectRpc(projectId, () => uri, other), projectId, uri, qa, state);
  const first = {revision:1, tone:'quiet', instructions:'先聽我說。'} as const;
  await assert.rejects(persona.apply(first), /companion-persona-workspace-shared/);
  other.folderUri = pathToFileURL(nested).href;
  await assert.rejects(persona.apply(first), /companion-persona-workspace-shared/);
  other.folderUri = '';
  await assert.rejects(persona.apply(first), /companion-persona-workspace-unverified/);
  assert.equal(fs.existsSync(state), false);
  assert.equal(fs.existsSync(managed), false);
  other.folderUri = pathToFileURL(sibling).href;
  assert.ok(isWrittenPersona(await persona.apply(first)));
  const file = fs.readFileSync(managed);
  const persisted = fs.readFileSync(state);
  other.folderUri = uri;
  await assert.rejects(persona.status(first), /companion-persona-workspace-shared/);
  await assert.rejects(persona.apply({...first, revision:2}), /companion-persona-workspace-shared/);
  assert.deepEqual(fs.readFileSync(managed), file);
  assert.deepEqual(fs.readFileSync(state), persisted);
  other.archived = true;
  assert.ok(isWrittenPersona(await persona.status(first)));
});

test('native persona requires an idle bound project and a matching written version before sending', async () => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, 'workspace');
  fs.mkdirSync(workspace);
  const uri = pathToFileURL(workspace).href;
  const projectId = randomUUID();
  const binding = {id:randomUUID(), cid:randomUUID(), title:'QA'};
  const scope = {projectId, label:'QA', conversations:[binding], personaWorkspace:uri};
  const other = {id:randomUUID(), folderUri:pathToFileURL(qa).href};
  const rpc = projectRpc(projectId, () => uri, other);
  const call = rpc.call.bind(rpc);
  let desktopStartsDuringRuleCheck = false;
  let editDuringFinalInspection = false;
  let checkedRuleScope = false;
  let idle = false;
  rpc.call = async (method, params, timeout) => {
    const response = await call(method, params, timeout);
    if (method === 'ReadProjects') {
      if (desktopStartsDuringRuleCheck) idle = false;
      checkedRuleScope = true;
    }
    return response;
  };
  const state = path.join(qa, 'persona.json');
  const persona = workspacePersona(rpc, projectId, uri, qa, state);
  const first = {revision:1, tone:'warm' as const, instructions:'第一版角色'};
  const managed = path.join(workspace, '.agents/rules/gemini-pet-companion.md');
  let sent = false;
  let shareDuringPreparation = false;
  const trajectoryId = randomUUID();
  const native = new NativeCompanion(path.join(qa, 'native.json'), scope, {
    inspect:async () => {
      if (editDuringFinalInspection && checkedRuleScope) fs.appendFileSync(managed, '\n外部修改');
      return {idle, transcript:'', trajectoryId};
    },
    inputIds:async () => new Map(),
    prepareSend:async () => {
      if (shareDuringPreparation) other.folderUri = uri;
      return async () => {sent = true;};
    },
  }, persona);
  const config = {containerId:projectId, persona:first};
  const apply = (input = config) => native.handle(randomUUID(), 'backend.v1.persona.apply', input);
  const ask = {target:{conversationId:binding.id}, trigger:'text', text:'原生文字', persona:first, memories:[]};
  const submit = (id = randomUUID()) => native.handle(id, 'backend.v1.turns.submit', ask);
  const description = (await native.handle(randomUUID(),'backend.v1.describe',{})).value;
  assert.ok(isDescription(description));
  assert.equal(description.capabilities.persona.verification, 'unverified');
  assert.equal((await apply({...config, containerId:randomUUID()})).code, 'companion-invalid-input');
  assert.equal((await apply()).code, 'companion-turn-unresolved');
  idle = true;
  assert.equal((await submit()).code, 'companion-persona-not-written');
  assert.equal(sent, false);
  assert.ok(isWrittenPersona((await apply()).value));
  shareDuringPreparation = true;
  assert.equal((await submit()).code, 'companion-persona-workspace-shared');
  assert.equal(sent, false);
  shareDuringPreparation = false;
  other.folderUri = pathToFileURL(qa).href;
  desktopStartsDuringRuleCheck = true;
  const interrupted = randomUUID();
  assert.equal((await submit(interrupted)).code, 'companion-turn-unresolved');
  assert.ok(isRejectedSubmission((await native.handle(randomUUID(), 'backend.v1.operations.get', {id:interrupted})).value));
  assert.equal(sent, false);
  desktopStartsDuringRuleCheck = false;
  idle = true;
  checkedRuleScope = false;
  editDuringFinalInspection = true;
  const writtenRule = fs.readFileSync(managed);
  assert.equal((await submit()).code, 'companion-persona-not-written');
  assert.equal(sent, false);
  editDuringFinalInspection = false;
  fs.writeFileSync(managed, writtenRule);
  assert.equal((await submit()).status, 'confirmed');
  assert.equal(sent, true);
  assert.equal((await apply({...config,persona:{...first, revision:2}})).code, 'companion-turn-unresolved');
});

test('isolated memory rule recovers a revision interrupted before replacement and rejects stale snapshots', async t => {
  const qa = fs.realpathSync(createTestDirectory());
  const workspace = path.join(qa, 'workspace');
  fs.mkdirSync(workspace);
  const uri = pathToFileURL(workspace).href;
  const projectId = randomUUID();
  const other = {id:randomUUID(), folderUri:pathToFileURL(qa).href};
  const rpc = projectRpc(projectId, () => uri, other);
  const state = path.join(qa, 'memory-rule.json');
  const managed = path.join(workspace, '.agents/rules/gemini-pet-memory.md');
  const scope = {projectId, label:'QA', conversations:[{id:randomUUID(), cid:randomUUID(), title:'QA'}], personaWorkspace:uri};
  const trajectoryId = randomUUID();
  let idle = false;
  let prepared = false;
  let tamper = false;
  let dispatches = 0;
  const open = (active: boolean) => new NativeCompanion(path.join(qa, 'native.json'), {...scope, memoryRule:active ? true : undefined}, {
    inspect:async () => {
      if (prepared && tamper) fs.appendFileSync(managed,'\nexternal edit');
      return {idle, transcript:'', trajectoryId};
    },
    inputIds:async () => new Map(),
    prepareSend:async () => {prepared = true; return async () => {dispatches++;};},
  }, undefined, workspaceMemoryRule(rpc, projectId, uri, qa, state));
  let native = open(false);
  const apply = (snapshot: MemoryRuleSnapshot, containerId = projectId) =>
    native.handle(randomUUID(), 'backend.v1.memory.apply', {containerId, snapshot});
  const status = (snapshot: MemoryRuleSnapshot) => native.handle(randomUUID(), 'backend.v1.memory.get', {containerId:projectId, snapshot});
  const first: MemoryRuleSnapshot = {revision:1, entries:[
    {kind:'preference', text:'測試資料 A'}, {kind:'user-statement', text:'測試資料 B\n```\n<rule>'},
  ]};
  const second = {revision:2, entries:first.entries.slice(1)};
  assert.equal((await apply(first)).code, 'companion-invalid-input');
  native = open(true);
  const capabilities = (await native.handle(randomUUID(), 'backend.v1.describe', {})).value;
  assert.ok(isDescription(capabilities));
  assert.deepEqual(capabilities.capabilities.memoryRule, {supported:true, verification:'unverified', health:'ready'});
  assert.equal((await apply(first, randomUUID())).code, 'companion-invalid-input');
  assert.equal((await apply(first)).code, 'companion-turn-unresolved');
  assert.equal(fs.existsSync(managed), false);
  idle = true;
  assert.equal((await apply(first)).status, 'confirmed');
  const previous = fs.readFileSync(managed, 'utf8');
  const entries = previous.split('\n').filter(row => row.startsWith('- ')).map(row => JSON.parse(row.slice(2)));
  assert.deepEqual(entries, first.entries);
  assert.doesNotMatch(previous, /```|<rule>/);
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /測試資料/);

  const rename = fs.renameSync;
  const interrupted = t.mock.method(fs, 'renameSync', (source: fs.PathLike, destination: fs.PathLike) => {
    if (destination === managed) throw Object.assign(Error('simulated interrupted replacement'), {code:'EIO'});
    rename(source, destination);
  });
  try {assert.equal((await apply(second)).status, 'failed');}
  finally {interrupted.mock.restore();}
  assert.equal(fs.readFileSync(managed, 'utf8'), previous);
  native = open(true);
  assert.equal((await status(second)).value, undefined);
  assert.equal((await apply(first)).code, 'companion-memory-rule-version-conflict');
  const applied = await apply(second);
  assert.deepEqual(applied.value, {containerId:projectId, revision:2, state:'written'});
  assert.deepEqual((await status(second)).value, applied.value);
  const current = fs.readFileSync(managed, 'utf8');
  assert.doesNotMatch(current, /測試資料 A/);
  assert.match(current, /測試資料 B/);
  assert.equal((await apply({...first, revision:2})).code, 'companion-memory-rule-version-conflict');
  assert.equal(fs.readFileSync(managed, 'utf8'), current);
  const submit = (id: string, memoryRuleRevision: number) => native.handle(id, 'backend.v1.turns.submit', {
    target:{conversationId:scope.conversations[0].id}, text:'QA', trigger:'text', persona:{tone:'warm',revision:1,instructions:''},
    memories:[], memoryRuleRevision,
  });
  const stale = randomUUID();
  assert.equal((await submit(stale,1)).code, 'companion-memory-rule-not-written');
  assert.equal(prepared,false);
  tamper = true;
  const changed = randomUUID();
  assert.equal((await submit(changed,2)).code, 'companion-memory-rule-not-written');
  assert.equal(dispatches,0);
  for (const id of [stale,changed]) assert.ok(isRejectedSubmission((await native.handle(randomUUID(),'backend.v1.operations.get',{id})).value));
  tamper = false;
  fs.writeFileSync(managed,current);
  other.folderUri = uri;
  assert.equal((await apply({revision:3, entries:[]})).code, 'companion-persona-workspace-shared');
  assert.equal(fs.readFileSync(managed, 'utf8'), current);
  other.folderUri = pathToFileURL(qa).href;
  assert.equal((await apply({revision:3, entries:[]})).status, 'confirmed');
  assert.doesNotMatch(fs.readFileSync(managed, 'utf8'), /測試資料|^\- /m);
  const sent = randomUUID();
  assert.equal((await submit(sent,3)).status,'confirmed');
  assert.equal((await submit(sent,3)).status,'confirmed');
  assert.equal((await submit(sent,2)).code,'request-id-conflict');
  assert.equal(dispatches,1);
});

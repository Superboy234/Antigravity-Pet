'use strict';

// Must stay first: native-host.cjs captures child_process.execFileSync when it loads.
const sandbox = require('./sandbox.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {WindowsHost} = require('../native-host.cjs');

const windows = {skip: process.platform === 'win32' ? false : 'WindowsHost only runs on Windows'};

test.afterEach(() => {
  const stray = sandbox.unexpected.map(call => call.name + ' ' + call.file);
  sandbox.reset();
  assert.deepEqual(stray, []);
});

function host() {
  const root = sandbox.directory('layout');
  const data = name => path.join(root, 'data', name);
  const layout = {
    config: path.join(root, 'config'), dataRoot: path.join(root, 'data'),
    runtime: path.join(root, 'runtime'), backups: path.join(root, 'backups'),
    data: {'antigravity-bridge': data('bridge'), 'gemini-desktop-pet': data('pet'), 'local-conversation-links': data('links')},
  };
  return new WindowsHost(layout, {agy: path.join(root, 'agy.exe'), python: path.join(root, 'python.exe')});
}

// privateDirectory() asks whoami.exe for the account and hands its SID to icacls.exe.
function lockDown(account) {
  const target = host();
  const grants = [];
  sandbox.children(call => {
    if (call.name !== 'execFileSync') return undefined;
    const tool = path.basename(call.file).toLowerCase();
    if (tool === 'whoami.exe' && call.args.join(' ') === '/user /fo csv /nh') return account + '\r\n';
    if (tool === 'icacls.exe') {
      grants.push(call.args);
      return '';
    }
    return undefined;
  });
  target.privateDirectory(target.layout.backups);
  return {directory: path.resolve(target.layout.backups), grants};
}

test('privateDirectory grants the folder to an Entra ID account, whose SID starts with S-1-12-1', windows, () => {
  const sid = 'S-1-12-1-1234567890-2345678901-3456789012-4012345678';
  const {directory, grants} = lockDown(`"azuread\\someone","${sid}"`);
  assert.deepEqual(grants, [[directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F']]);
});

test('privateDirectory still grants the folder to a local or domain account', windows, () => {
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const {directory, grants} = lockDown(`"desktop-1\\someone","${sid}"`);
  assert.deepEqual(grants, [[directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F']]);
});

test('privateDirectory reads the SID column, not an account name that looks like a SID', windows, () => {
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  const {grants} = lockDown(`"desktop-1\\S-1-5-32-544","${sid}"`);
  assert.equal(grants[0][3], `*${sid}:(OI)(CI)F`);
});

test('privateDirectory changes no ACL when whoami reports no SID', windows, () => {
  assert.throws(() => lockDown('"desktop-1\\someone",""'), {message: 'current-user-sid-unavailable'});
  assert.deepEqual(sandbox.calls.map(call => path.basename(call.file).toLowerCase()), ['whoami.exe']);
});

test('registry.py runs with Python in isolated mode', windows, () => {
  const target = host();
  fs.writeFileSync(target.python, ''); // only has to exist: execFileSync is a recorder
  sandbox.children(call => call.name === 'execFileSync' && call.file === target.python
    ? JSON.stringify({owner: null, safe: true}) : undefined);
  const snapshot = path.join(target.layout.backups, 'registry.json');
  assert.deepEqual(target.checkRegistryOwner(), {safe: true, present: false});
  target.registrySnapshot(snapshot);
  const script = path.resolve(__dirname, '../registry.py');
  assert.deepEqual(sandbox.calls.map(call => call.args),
    [['-I', script, 'check'], ['-I', script, 'backup', '--file', snapshot]]);
});

'use strict';

// Must stay first: lock.cjs captures child_process.spawn when it loads.
const sandbox = require('./sandbox.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {acquireLock} = require('../lock.cjs');

test.afterEach(() => {
  const stray = sandbox.unexpected.map(call => call.name + ' ' + call.file);
  sandbox.reset();
  assert.deepEqual(stray, []);
});

test('the lock helper runs lock.py with Python in isolated mode', async () => {
  const root = sandbox.directory('lock');
  const python = path.join(root, 'python.exe');
  fs.writeFileSync(python, ''); // only has to exist: spawn is a recorder
  const directory = path.join(root, 'setup');
  sandbox.children(call => call.name === 'spawn' && call.file === python
    ? sandbox.helper(call, JSON.stringify({locked: true, pid: 4242})) : undefined);
  const lock = await acquireLock({directory, python});
  await lock.release();
  assert.deepEqual(sandbox.calls.map(call => call.args),
    [['-I', path.resolve(__dirname, '../lock.py'), '--lock', path.join(directory, '.upgrade.lock')]]);
});

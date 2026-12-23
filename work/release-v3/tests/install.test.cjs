'use strict';

// Must stay first: install.cjs and its helpers capture child_process functions when they load.
const sandbox = require('./sandbox.cjs');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// install.cjs loads its helpers from ./release, so it only loads in the bundle layout.
const bundle = sandbox.bundle();
const {install, portableLayout, desktopProof} = require(path.join(bundle, 'setup', 'install.cjs'));
const {WindowsHost} = require(path.join(bundle, 'setup', 'release', 'native-host.cjs'));

const windows = {skip: process.platform === 'win32' ? false : 'the installer only runs on Windows'};

// Only has to exist: spawn and execFileSync are recorders, nothing is started.
const python = path.join(bundle, 'runtime', 'python', 'python.exe');
fs.mkdirSync(path.dirname(python), {recursive: true});
fs.writeFileSync(python, '');

test.afterEach(() => {
  const stray = sandbox.unexpected.map(call => call.name + ' ' + call.file);
  sandbox.reset();
  assert.deepEqual(stray, []);
});

// Runs install() in the portable layout until the step after the process guard.
// PowerShell is replaced by the rule processes.ps1 applies to its scope: a
// python, node or electron process counts as an owned runtime when its command
// line contains one of the roots, compared with forward slashes and ignoring
// case. The only such process here is the lock helper install() is holding.
async function installUntilRegistryCheck() {
  const layout = portableLayout(sandbox.home, sandbox.local);
  const host = new WindowsHost(layout, {agy: path.join(bundle, 'agy.exe'), python});
  const inspections = [];
  const script = name => call => call.file === python && call.args.some(arg => path.basename(arg) === name);
  sandbox.children(call => {
    if (call.name === 'spawn' && script('lock.py')(call)) return sandbox.helper(call, JSON.stringify({locked: true, pid: 4242}));
    if (call.name !== 'execFileSync') return undefined;
    const tool = path.basename(call.file).toLowerCase();
    if (tool === 'whoami.exe') return '"desktop-1\\someone","S-1-5-21-1111111111-2222222222-3333333333-1001"\r\n';
    if (tool === 'icacls.exe') return '';
    if (tool === 'powershell.exe') {
      const {roots} = JSON.parse(Buffer.from(call.options.env.GEMINI_V3_PROCESS_SCOPE, 'base64').toString('utf8'));
      const commands = sandbox.helpers().map(command => command.replace(/\\/g, '/').toLowerCase());
      inspections.push({roots, commands});
      const owned = commands.filter(command => roots.some(root => command.includes(root.toLowerCase()))).length;
      return JSON.stringify({appCount: 0, cliCount: 0, ownedRuntimeCount: owned, unverifiedOwnedPidCount: 0});
    }
    if (script('registry.py')(call) && call.args.includes('check')) throw Error('the test stops at the registry check');
    return undefined;
  });
  const outcome = await install(bundle, {version: '0.3.36'}, layout, host).then(() => 'installed', error => error.message);
  return {outcome, inspections};
}

test("the installer's lock helper is outside every root the process guard counts as a running Gemini Pet", windows, async () => {
  const {inspections} = await installUntilRegistryCheck();
  assert.equal(inspections.length, 1);
  const [{roots, commands}] = inspections;
  assert.equal(commands.length, 1, 'the lock helper is alive while the guard runs');
  assert.match(commands[0], /\/lock\.py --lock .*\/\.upgrade\.lock$/);
  assert.ok(roots.length > 0);
  for (const root of roots) {
    assert.ok(!commands[0].includes(root.toLowerCase()), `guard root ${root} is part of the lock helper command line: ${commands[0]}`);
  }
});

test('install() gets past the owned-process guard while it holds the upgrade lock', windows, async () => {
  const {outcome} = await installUntilRegistryCheck();
  assert.equal(outcome, 'registry-check-failed');
});

// desktopProof() fingerprints three files of the installed Antigravity desktop
// and compares them with the build the bundle was validated on.
const program = path.join(sandbox.home, 'AppData', 'Local', 'Programs', 'Antigravity');
const DESKTOP = {executable: 'Antigravity.exe', asar: 'resources/app.asar', languageServer: 'resources/bin/language_server.exe'};
const contents = Object.fromEntries(Object.keys(DESKTOP).map(key => [key, 'validated ' + key]));
const approvals = {
  legacy: {appVersion: '2.35.1'},
  companion: {desktop: Object.fromEntries(Object.entries(contents).map(([key, text]) => [key, createHash('sha256').update(text).digest('hex')]))},
};
fs.writeFileSync(path.join(bundle, 'setup', 'capabilities.json'), JSON.stringify(approvals));

// Installs a desktop with the given file contents; a key that is left out is a missing file.
function desktopHost(files) {
  fs.rmSync(program, {recursive: true, force: true});
  for (const [key, text] of Object.entries(files)) {
    const file = path.join(program, DESKTOP[key]);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
  }
  return new WindowsHost(portableLayout(sandbox.home, sandbox.local), {agy: path.join(bundle, 'agy.exe'), python});
}

test('desktopProof returns the approvals for the desktop build the bundle was validated on', windows, () => {
  assert.deepEqual(desktopProof(bundle, desktopHost(contents)), approvals);
});

test('desktopProof treats another desktop build as unverified', windows, () => {
  assert.equal(desktopProof(bundle, desktopHost({...contents, asar: 'another build'})), undefined);
});

test('desktopProof treats a desktop without one of the fingerprinted files as unverified', windows, () => {
  for (const missing of Object.keys(DESKTOP)) {
    const {[missing]: _, ...files} = contents;
    assert.equal(desktopProof(bundle, desktopHost(files)), undefined, missing);
  }
  assert.equal(desktopProof(bundle, desktopHost({})), undefined, 'no desktop at all');
});

test('desktopProof still fails when a fingerprinted path is not a regular file', windows, () => {
  const host = desktopHost({asar: contents.asar, languageServer: contents.languageServer});
  fs.mkdirSync(path.join(program, DESKTOP.executable));
  assert.throws(() => desktopProof(bundle, host), {message: 'invalid-runtime-file'});
});

test('desktopProof still fails when the bundle has no approvals', windows, () => {
  assert.throws(() => desktopProof(sandbox.directory('bundle-without-approvals'), desktopHost(contents)), {code: 'ENOENT'});
});

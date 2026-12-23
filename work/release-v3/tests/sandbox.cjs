'use strict';

// Harness for the release tooling tests. When it really runs, the code under
// test installs plugins, rewrites ACLs and the registry and inspects processes,
// so no test may reach a real child process. Require this file before any
// module under test: several of them capture the child_process functions when
// they load.

const childProcess = require('node:child_process');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calls = [];
const unexpected = [];
const running = new Set();
let answer = () => undefined;

for (const name of ['execFileSync', 'execFile', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork']) {
  childProcess[name] = (file, args, options) => {
    const call = {name, file: String(file), args: Array.isArray(args) ? args.map(String) : [],
      options: (Array.isArray(args) ? options : args) ?? {}};
    calls.push(call);
    const result = answer(call);
    if (result === undefined) {
      unexpected.push(call);
      throw Error('unexpected child process in a test: ' + name + ' ' + call.file);
    }
    return result;
  };
}
process.kill = pid => {
  throw Error('unexpected process.kill in a test: ' + pid);
};

// The modules under test derive their paths from the user profile.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-pet-release-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
const home = path.join(root, 'home');
const local = path.join(home, 'AppData', 'Local');
fs.mkdirSync(local, {recursive: true});
Object.assign(process.env, {USERPROFILE: home, HOME: home, LOCALAPPDATA: local, APPDATA: path.join(home, 'AppData', 'Roaming')});

let serial = 0;
function directory(name) {
  const created = path.join(root, name + '-' + (++serial));
  fs.mkdirSync(created);
  return created;
}

// `next(call)` returns the canned result of an expected call and undefined for
// anything else, which is then recorded in `unexpected` and refused.
function children(next) {
  answer = next;
}

// A stand-in for a helper started with spawn(): it prints one line and, like
// lock.py, exits once its stdin is closed. Until then `helpers()` lists its
// command line, which is what a process inspection would see.
function helper(call, line) {
  const child = new EventEmitter();
  const exit = code => {
    if (child.exitCode !== null) return;
    child.exitCode = code;
    running.delete(child);
    setImmediate(() => child.emit('exit', code, null));
  };
  Object.assign(child, {
    pid: 4242, exitCode: null, signalCode: null, commandLine: [call.file, ...call.args].join(' '),
    stdout: Object.assign(new EventEmitter(), {setEncoding() {}}),
    stdin: Object.assign(new EventEmitter(), {end() { exit(0); }}),
    kill() { exit(1); },
  });
  running.add(child);
  setImmediate(() => child.stdout.emit('data', line + '\n'));
  return child;
}

function helpers() {
  return [...running].map(child => child.commandLine);
}

// The layout tools/release/windows-setup/build.py produces: install.cjs lives in
// setup/ and loads its helpers from setup/release/.
function bundle() {
  const target = directory('bundle');
  const release = path.join(target, 'setup', 'release');
  const source = path.resolve(__dirname, '..');
  fs.mkdirSync(release, {recursive: true});
  fs.copyFileSync(path.resolve(source, '../../tools/release/windows-setup/install.cjs'), path.join(target, 'setup', 'install.cjs'));
  for (const name of fs.readdirSync(source)) {
    if (/\.(?:cjs|py|ps1)$/.test(name)) fs.copyFileSync(path.join(source, name), path.join(release, name));
  }
  return target;
}

function reset() {
  calls.length = 0;
  unexpected.length = 0;
  running.clear();
  answer = () => undefined;
}

module.exports = {calls, unexpected, home, local, directory, children, helper, helpers, bundle, reset};

'use strict';

// Harness for the release tooling tests. When it really runs, the code under
// test installs plugins, rewrites ACLs and the registry and inspects processes,
// so no test may reach a real child process. Require this file before any
// module under test: several of them capture the child_process functions when
// they load.

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calls = [];
const unexpected = [];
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

function reset() {
  calls.length = 0;
  unexpected.length = 0;
  answer = () => undefined;
}

module.exports = {calls, unexpected, home, local, directory, children, reset};

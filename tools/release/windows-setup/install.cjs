'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {createInterface} = require('node:readline/promises');

const helpers = path.join(__dirname, 'release');
const {NAMES, SIDECARS, atomic, inventory, noLinks, ownEntries, restoreOwn, within} =
  require(path.join(helpers, 'coordinator.cjs'));
const {WindowsHost} = require(path.join(helpers, 'native-host.cjs'));

const checksum = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const pluginFolder = (layout, name) => within(path.join(layout.config, 'plugins', name), path.join(layout.config, 'plugins'));
const commandPath = value => {
  if (/[\r\n"%!&|<>^]/.test(value)) throw Error('安裝路徑含有命令列無法處理的字元。');
  const normalized = value.replaceAll('\\', '/');
  return /\s/.test(normalized) ? '"' + normalized + '"' : normalized;
};

function portableLayout(home, local) {
  const config = path.join(home, '.gemini/config');
  const dataRoot = path.join(home, '.gemini/antigravity/sidecar_data');
  const runtime = path.join(local, 'GeminiPet');
  // The setup folder holds the upgrade lock, so it must stay outside `runtime`:
  // the process guard counts any python/node/electron process whose command line
  // mentions the runtime root, and the lock helper is started with the lock path.
  return {
    config, dataRoot, runtime, backups: path.join(local, 'GeminiPet-setup'),
    data: Object.fromEntries(NAMES.map((name, index) => [name, path.join(dataRoot, SIDECARS[index], 'data')])),
  };
}

function verifyBundle(root) {
  const manifest = read(path.join(root, 'manifest.json'));
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || !Array.isArray(manifest.files)) throw Error('安裝包清單無效。');
  const names = new Set();
  for (const row of manifest.files) {
    if (names.has(row.path) || !/^[^\\:]+$/.test(row.path)) throw Error('安裝包出現重複或無效的路徑。');
    names.add(row.path);
    const file = within(path.join(root, row.path), root);
    noLinks(file);
    if (fs.statSync(file).size !== row.bytes || checksum(file) !== row.sha256) throw Error('安裝包校驗失敗：' + row.path);
  }
  for (const dir of ['plugins','runtime','setup']) {
    for (const row of inventory(path.join(root, dir))) {
      if (!names.has(dir+'/'+row.path)) throw Error('安裝包含有未登錄的檔案：'+dir+'/'+row.path);
    }
  }
  for (const name of NAMES) {
    const plugin = read(path.join(root, 'plugins', name, 'plugin.json'));
    if (plugin.name !== name || plugin.version !== manifest.plugins[name]) throw Error('插件識別無效：' + name);
  }
  return manifest;
}

function configurePlugin(name, folder, target, runtimes) {
  const {node, electron, python} = runtimes;
  const type = SIDECARS[NAMES.indexOf(name)].split('/')[1];
  const sidecar = path.join(folder, 'sidecars', type, 'sidecar.json');
  const spec = read(sidecar);
  if (name === 'antigravity-bridge') {
    Object.assign(spec, {command:node, args:[path.join(target, 'dist/server.js')], env:{AGY_BRIDGE_PYTHON:python}});
    const hooks = read(path.join(folder, 'hooks.json'));
    const group = hooks[name];
    for (const event of ['SessionStart','PreInvocation','PostInvocation','PostToolUse','Stop']) {
      const hook = {type:'command', command:commandPath(node)+' dist/hook.js '+event, timeout:3};
      group[event] = event === 'PostToolUse' ? [{matcher:'.*', hooks:[hook]}] : [hook];
    }
    atomic(path.join(folder, 'hooks.json'), hooks);
  } else if (name === 'gemini-desktop-pet') {
    Object.assign(spec, {command:node, args:[path.join(target, 'dist/host.js')], env:{GEMINI_PET_ELECTRON:electron}});
    atomic(path.join(folder, 'mcp_config.json'), {mcpServers:{'pet-actions':{command:node,args:['${PLUGIN_ROOT}/dist/mcp.js']}}});
  } else {
    Object.assign(spec, {command:python, args:[path.join(target, 'link/broker.py')],
      env:{PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8', AGY_LINK_NODE:node}});
  }
  atomic(sidecar, spec);
}

function desktopProof(root, host) {
  const approvals = read(path.join(root, 'setup', 'capabilities.json'));
  let desktop;
  try {
    desktop = {executable:host.desktopExecutableFingerprint(), asar:host.desktopFingerprint(),
      languageServer:host.desktopLanguageServerFingerprint()};
  } catch (error) {
    // A desktop build without one of the fingerprinted files is an unverified version.
    if (error?.code !== 'ENOENT') throw error;
    return undefined;
  }
  return Object.keys(desktop).every(key => desktop[key] === approvals.companion.desktop[key]) ? approvals : undefined;
}

function cleanProfile(layout, config) {
  const owned = ownEntries(config);
  for (const value of Object.values(owned.plugins).concat(Object.values(owned.sidecars))) {
    if (value !== null) throw Error('這個帳號已有 Gemini Pet 註冊。請使用原安裝的更新方式。');
  }
  for (const name of NAMES) {
    const target = pluginFolder(layout, name);
    noLinks(target);
    noLinks(layout.data[name]);
    if (fs.existsSync(target) || fs.existsSync(layout.data[name])) throw Error('這個帳號已有 Gemini Pet 檔案或資料。安裝尚未開始。');
  }
  return owned;
}

function installRuntime(source, destination, root, cache) {
  noLinks(destination);
  fs.cpSync(source, destination, {recursive:true, errorOnExist:true, force:false});
  const python = path.join(destination, 'python', 'python.exe');
  console.log('正在準備桌寵的 Python 元件…');
  execFileSync(python, ['-I', path.join(root, 'setup', 'python-runtime.py'),
    path.join(root, 'setup', 'python-dependencies.json'), path.join(destination, 'python', 'Lib', 'site-packages'), cache],
    {stdio:'inherit', windowsHide:true, timeout:240000});
  execFileSync(python, ['-I', '-c', 'import uiautomation; from PySide6.QtWidgets import QApplication'],
    {windowsHide:true, timeout:15000});
  return {node:path.join(destination, 'node.exe'), python, electron:path.join(destination, 'electron', 'electron.exe')};
}

async function install(root, manifest, layout, host, options = {}) {
  const cp = path.join(layout.config, 'config.json');
  const destination = within(path.join(layout.runtime, 'runtime-' + manifest.version), layout.runtime);
  const journal = path.join(layout.backups, 'pending.json');
  return host.withUpgradeLock(async () => {
    noLinks(cp);
    noLinks(journal);
    if (fs.existsSync(journal)) throw Error('另一次安裝曾中止。請保留安裝記錄，避免覆蓋已寫入的資料。');
    if (host.appRunning()) throw Error('請先關閉 Antigravity，再重新執行 Install.cmd。');
    host.assertOwnedProcessesStopped();
    host.checkRegistryOwner();
    const proof = desktopProof(root, host);
    const owned = cleanProfile(layout, fs.existsSync(cp) ? read(cp) : {});
    if (fs.existsSync(destination)) throw Error('Gemini Pet 的執行環境已存在。安裝尚未開始。');
    const session = within(path.join(layout.backups, randomUUID()), layout.backups);
    fs.mkdirSync(session, {recursive:true});
    const cache = options.cache ?? path.join(session, 'downloads');
    if (!options.cache) fs.mkdirSync(cache);
    const registry = path.join(session, 'protocol-backup.json');
    host.registrySnapshot(registry);
    const attempted = [];
    atomic(journal, {version:manifest.version, session, attempted});
    let writeData = false;
    let wroteProtocol = false;
    try {
      const runtimes = installRuntime(path.join(root, 'runtime'), destination, root, cache);
      const staging = path.join(session, 'plugins');
      for (const name of NAMES) {
        const folder = path.join(staging, name);
        fs.cpSync(path.join(root, 'plugins', name), folder, {recursive:true});
        configurePlugin(name, folder, pluginFolder(layout, name), runtimes);
        host.validate(folder);
      }
      if (host.appRunning()) throw Error('偵測到 Antigravity 已開啟。請關閉後再試。');
      host.assertOwnedProcessesStopped();
      for (const name of NAMES) {
        console.log('正在安裝 ' + name + '…');
        attempted.push(name);
        atomic(journal, {version:manifest.version, session, attempted});
        host.install(path.join(staging, name));
        const installed = inventory(pluginFolder(layout, name));
        const byPath = new Map(installed.map(row => [row.path, row.sha256]));
        for (const row of inventory(path.join(staging, name))) {
          if (byPath.get(row.path) !== row.sha256) throw Error('已安裝的插件檔案不符：' + row.path);
        }
      }
      writeData = true;
      const [bridge, pet, links] = NAMES.map(name => layout.data[name]);
      atomic(path.join(bridge, 'runtime-config.json'), {python:runtimes.python});
      atomic(path.join(pet, 'v2-install.json'), {version:manifest.plugins['gemini-desktop-pet'], runtime:destination});
      atomic(path.join(links, 'install.json'), {version:manifest.plugins['local-conversation-links'],
        plugin:pluginFolder(layout, 'local-conversation-links'), python:runtimes.python, node:runtimes.node});
      if (proof) {
        atomic(path.join(bridge, 'validated-capabilities-'+proof.legacy.appVersion+'.json'), proof.legacy);
        atomic(path.join(bridge, 'validated-companion.json'), proof.companion);
      }
      wroteProtocol = true;
      host.registerScheme(pluginFolder(layout, 'local-conversation-links'), runtimes.python, links);
      const config = read(cp);
      config.plugins ??= {};
      config.sidecars ??= {};
      for (const name of NAMES) config.plugins[name] = {...config.plugins[name], enabled:true};
      for (const key of SIDECARS) config.sidecars[key] = {...config.sidecars[key], enabled:true};
      atomic(cp, config);
      atomic(path.join(session, 'receipt.json'), {version:manifest.version, nativeDesktop:proof?.legacy.appVersion ?? null});
      fs.unlinkSync(journal);
      return {nativeDesktop:proof?.legacy.appVersion ?? null};
    } catch (error) {
      try {
        if (wroteProtocol) host.restoreRegistry(registry);
        for (const name of attempted.reverse()) host.removeRegistration(name);
        if (attempted.length && fs.existsSync(cp)) atomic(cp, restoreOwn(read(cp), owned));
        if (writeData) {
          for (const dir of Object.values(layout.data)) {
            noLinks(dir);
            fs.rmSync(within(dir, layout.dataRoot), {recursive:true, force:true});
          }
        }
        noLinks(destination);
        fs.rmSync(destination, {recursive:true, force:true});
        fs.unlinkSync(journal);
      } catch (cleanupError) {
        throw Error('安裝未完成，部分變更仍待還原。請保留此路徑：' + session, {cause:cleanupError});
      }
      throw error;
    }
  });
}

function findAgy(local) {
  const standard = path.join(local, 'agy', 'bin', 'agy.exe');
  const search = (process.env.Path ?? process.env.PATH ?? '').split(path.delimiter);
  return [standard, ...search.filter(Boolean).map(dir => path.join(dir.replace(/^"|"$/g, ''), 'agy.exe'))]
    .find(file => path.isAbsolute(file) && fs.existsSync(file));
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('這個安裝包適用於 Windows x64。');
  const root = path.resolve(__dirname, '..');
  console.log('正在檢查 Gemini Pet 安裝包…');
  const manifest = verifyBundle(root);
  if (process.argv[2] === '--check') {
    console.log('Gemini Pet ' + manifest.version + ' 安裝包校驗通過。');
    return;
  }
  if (process.argv.length > 2) throw Error('未知的安裝參數。');
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const agy = findAgy(local);
  if (!agy) throw Error('需要 Google Antigravity CLI。請先依 README 安裝 agy。');
  const layout = portableLayout(home, local);
  const host = new WindowsHost(layout, {agy, python:path.join(root, 'runtime', 'python', 'python.exe')});
  if (host.appRunning()) throw Error('請先關閉 Antigravity，再重新執行 Install.cmd。');
  cleanProfile(layout, fs.existsSync(path.join(layout.config,'config.json')) ? read(path.join(layout.config,'config.json')) : {});
  const prompt = createInterface({input:process.stdin, output:process.stdout});
  let answer;
  try {answer = await prompt.question('安裝 Gemini Pet ' + manifest.version + ' 到目前帳號？[Y/N] ');}
  finally {prompt.close();}
  if (answer.trim().toLowerCase() !== 'y') return;
  const result = await install(root, manifest, layout, host);
  console.log('安裝完成。請重新開啟 Antigravity。');
  if (!result.nativeDesktop) console.log('此 Antigravity 版本尚無完整原生功能驗收。桌寵會依版本顯示可用功能。');
}

if (require.main === module) main().catch(error => {console.error(error.message); process.exitCode=1;});
module.exports = {install, portableLayout, verifyBundle, desktopProof};

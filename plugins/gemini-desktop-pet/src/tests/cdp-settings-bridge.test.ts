import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  BRIDGE_BINDING_NAME,
  buildInjectedScript,
  dispatchBridgeRpc,
  isConsoleFrame,
  isLoopbackTargetUrl,
  loadAvatarDataUri,
  parseDevToolsActivePort,
  resolveDevToolsPortFile,
  sourceDirPolicyError,
  startSettingsBridge,
  type HotActionResult,
  type HotUpdateCheckResult,
  type SettingsBridgeHost,
  type SettingsBridgeState,
  type SettingsBridgeTiming,
} from '../cdp-settings-bridge';

function createMockHost() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];

  const mockState: SettingsBridgeState = {
    ok: true,
    hostPid: 4242,
    childPid: 8484,
    running: true,
    restarting: false,
    bootId: 'boot-001',
    version: '0.3.25',
    buildHash: 'abc123def456',
    pluginDir: path.resolve(__dirname, '..', '..'),
    dataDir: path.join(os.tmpdir(), 'gp-test-data'),
    sourceDir: 'D:\\Projects\\Gemini Pet\\plugins\\gemini-desktop-pet',
    hasRollback: true,
    pendingReceipts: 0,
    glassEngine: 'dcomp',
    glassPreset: 'classic',
    uiState: {
      version: '0.3.25',
      pid: 8484,
      glassTransparency: 35,
      glassPreset: 'classic',
      glassEngine: 'dcomp',
      visible: true,
      compactBar: false,
      settings: { size: 180, character: 'gemini-purple' },
    },
  };

  const host: SettingsBridgeHost = {
    async getState() {
      calls.push({ fn: 'getState', args: [] });
      return mockState;
    },
    async sendCommand(op, payload) {
      calls.push({ fn: 'sendCommand', args: [op, payload] });
      return { ok: true, result: { echoedOp: op, payload } };
    },
    async setSourceDir(sourceDir) {
      calls.push({ fn: 'setSourceDir', args: [sourceDir] });
      return { ok: true, sourceDir };
    },
    async checkUpdate(sourceDir) {
      calls.push({ fn: 'checkUpdate', args: [sourceDir] });
      const res: HotUpdateCheckResult = {
        ok: true,
        sourceDir: sourceDir || mockState.sourceDir,
        installedHash: 'abc123def456',
        sourceHash: 'fff999eee888',
        changedFiles: ['dist/main.js', 'ui/antigravity-settings-pane.js'],
        hasChanges: true,
      };
      return res;
    },
    async hotRestart(options) {
      calls.push({ fn: 'hotRestart', args: [options] });
      const res: HotActionResult = {
        ok: true,
        bootId: 'boot-002',
        buildHash: 'abc123def456',
        childPid: 9001,
      };
      return res;
    },
    async hotUpdate(options) {
      calls.push({ fn: 'hotUpdate', args: [options] });
      const res: HotActionResult = {
        ok: true,
        bootId: 'boot-003',
        buildHash: 'fff999eee888',
        childPid: 9002,
        changedFiles: ['dist/main.js'],
      };
      return res;
    },
    async rollback(options) {
      calls.push({ fn: 'rollback', args: [options] });
      const res: HotActionResult = {
        ok: true,
        bootId: 'boot-004',
        buildHash: 'abc123def456',
        childPid: 9003,
        rolledBack: true,
      };
      return res;
    },
  };

  return { host, calls, mockState };
}

test('parseDevToolsActivePort parses valid files and rejects invalid ports', () => {
  assert.deepEqual(
    parseDevToolsActivePort('62493\n/devtools/browser/1234-5678\n'),
    { port: 62493, wsPath: '/devtools/browser/1234-5678' }
  );
  assert.deepEqual(
    parseDevToolsActivePort('\uFEFF9222\r\n/devtools/browser/abcd\r\n'),
    { port: 9222, wsPath: '/devtools/browser/abcd' }
  );
  assert.deepEqual(parseDevToolsActivePort('  65535  '), { port: 65535, wsPath: '' });

  for (const invalid of ['', '   ', '0', '65536', '-1', '999999', 'abc', '9222 extra', 'http://127.0.0.1:9222']) {
    assert.equal(parseDevToolsActivePort(invalid), null, `expected null for ${JSON.stringify(invalid)}`);
  }
});

test('isLoopbackTargetUrl accepts loopback & vscode-file URLs and rejects remote/devtools URLs', () => {
  const allowed = [
    'http://127.0.0.1:62507/c/1234',
    'http://localhost:8080/settings',
    'https://127.0.0.1:8443/app',
    'http://[::1]:62507/index.html',
    'vscode-file://vscode-app/c:/Program%20Files/Antigravity/index.html',
    'ws://127.0.0.1:62493/devtools/page/ABCDEF',
    'ws://localhost:9222/devtools/browser/xyz',
  ];
  for (const url of allowed) {
    assert.equal(isLoopbackTargetUrl(url), true, `expected allowed: ${url}`);
  }

  const rejected = [
    '',
    'not a url',
    'https://example.com/settings',
    'http://192.168.1.50:62507/',
    'http://10.0.0.2:8080/',
    'http://0.0.0.0:62507/',
    'ws://192.168.1.50:62493/devtools/page/1',
    'ws://evil.example.com:9222/devtools/page/1',
    'devtools://devtools/bundled/inspector.html',
    'chrome-extension://abcdef/popup.html',
    'file:///C:/Example/index.html',
    'javascript:alert(1)',
  ];
  for (const url of rejected) {
    assert.equal(isLoopbackTargetUrl(url), false, `expected rejected: ${url}`);
  }
});

test('loadAvatarDataUri loads app-avatar-64.png as PNG data URI and handles missing directories safely', () => {
  const pluginRoot = path.resolve(__dirname, '..', '..');
  const uri = loadAvatarDataUri(pluginRoot);
  assert.ok(uri.startsWith('data:image/png;base64,'), 'expected PNG data URI prefix');

  const expectedBase64 = fs.readFileSync(path.join(pluginRoot, 'assets', 'app-avatar-64.png')).toString('base64');
  assert.equal(uri, `data:image/png;base64,${expectedBase64}`);

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-no-avatar-'));
  try {
    assert.equal(loadAvatarDataUri(emptyDir), '');
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('buildInjectedScript embeds metadata and avatarDataUri safely and produces syntactically valid JS', () => {
  const snippet = '(() => { return __GP_META__.bootId + ":" + __GP_META__.buildHash; })();';
  const built = buildInjectedScript(snippet, {
    bootId: 'boot-\u2028-42',
    buildHash: 'deadbeef1234',
    version: '0.3.25</script>',
    glassEngine: 'dcomp',
    avatarDataUri: 'data:image/png;base64,iVBORw0KGgo=',
    injectedAt: 1700000000000,
  });
  assert.ok(built.includes('__GP_META__'));
  assert.ok(built.includes('deadbeef1234'));
  assert.ok(built.includes('data:image/png;base64,iVBORw0KGgo='));
  assert.ok(built.includes('"glassEngine":"dcomp"'));
  assert.ok(!built.includes('\u2028'));
  assert.ok(!built.includes('</script>'));
  assert.ok(built.includes(BRIDGE_BINDING_NAME));
  assert.doesNotThrow(() => new Function(built));
});

test('buildInjectedScript can be evaluated repeatedly in the same global context without SyntaxError', () => {
  const win: Record<string, unknown> = {};
  const ctx = vm.createContext({ window: win });

  // Simulate an already-open Antigravity page that previously ran legacy top-level `const __GP_META__`
  vm.runInContext(
    'const __GP_META__ = Object.freeze({ bootId: "legacy-boot", buildHash: "000000000000" }); window.__GP_META__ = __GP_META__;',
    ctx
  );
  assert.equal((win.__GP_META__ as { bootId: string }).bootId, 'legacy-boot');

  const body = 'window.__gpRuns = (window.__gpRuns || 0) + 1; window.__gpSeenBoot = __GP_META__.bootId;';
  const first = buildInjectedScript(body, {
    bootId: 'boot-1-aaa111',
    buildHash: '111111111111',
    version: '0.3.25',
    glassEngine: 'acrylic',
    avatarDataUri: 'data:image/png;base64,AAAA',
  });
  const second = buildInjectedScript(body, {
    bootId: 'boot-2-bbb222',
    buildHash: '222222222222',
    version: '0.3.25',
    glassEngine: 'dcomp',
    avatarDataUri: 'data:image/png;base64,BBBB',
  });

  assert.doesNotThrow(() => vm.runInContext(first, ctx));
  assert.equal(win.__gpRuns, 1);
  assert.equal(win.__gpSeenBoot, 'boot-1-aaa111');
  assert.equal((win.__GP_META__ as { bootId: string; buildHash: string }).bootId, 'boot-1-aaa111');
  assert.equal((win.__GP_META__ as { bootId: string; buildHash: string }).buildHash, '111111111111');
  assert.equal((win.__GP_META__ as { avatarDataUri: string }).avatarDataUri, 'data:image/png;base64,AAAA');

  assert.doesNotThrow(() => vm.runInContext(second, ctx));
  assert.equal(win.__gpRuns, 2);
  assert.equal(win.__gpSeenBoot, 'boot-2-bbb222');
  assert.equal((win.__GP_META__ as { bootId: string; buildHash: string }).bootId, 'boot-2-bbb222');
  assert.equal((win.__GP_META__ as { bootId: string; buildHash: string }).buildHash, '222222222222');
  assert.equal((win.__GP_META__ as { glassEngine: string }).glassEngine, 'dcomp');
  assert.equal((win.__GP_META__ as { avatarDataUri: string }).avatarDataUri, 'data:image/png;base64,BBBB');
});

test('dispatchBridgeRpc routes all SettingsBridgeHost methods and handles errors cleanly', async () => {
  const { host, calls } = createMockHost();

  const stateRes = (await dispatchBridgeRpc(host, { method: 'getState' })) as SettingsBridgeState;
  assert.equal(stateRes.ok, true);
  assert.equal(stateRes.bootId, 'boot-001');

  const cfgRes = (await dispatchBridgeRpc(host, {
    method: 'configure',
    params: { glassTransparency: 76, mini: true },
  })) as { ok: boolean; result?: unknown };
  assert.equal(cfgRes.ok, true);
  assert.deepEqual(calls.at(-1), {
    fn: 'sendCommand',
    args: ['configure', { glassTransparency: 76, mini: true }],
  });

  const presetRes = (await dispatchBridgeRpc(host, {
    method: 'configure',
    params: { glassPreset: 'liquid' },
  })) as { ok: boolean; result?: unknown };
  assert.equal(presetRes.ok, true);
  assert.deepEqual(calls.at(-1), {
    fn: 'sendCommand',
    args: ['configure', { glassPreset: 'liquid' }],
  });

  const cmdRes = (await dispatchBridgeRpc(host, {
    method: 'command',
    params: { op: 'play-action', payload: { action: 'wave' } },
  })) as { ok: boolean; result?: unknown };
  assert.equal(cmdRes.ok, true);
  assert.deepEqual(calls.at(-1), {
    fn: 'sendCommand',
    args: ['play-action', { action: 'wave' }],
  });

  const srcRes = (await dispatchBridgeRpc(host, {
    method: 'setSourceDir',
    params: { sourceDir: 'D:\\work\\pet' },
  })) as { ok: boolean; sourceDir: string };
  assert.equal(srcRes.ok, true);
  assert.equal(srcRes.sourceDir, 'D:\\work\\pet');

  const chkRes = (await dispatchBridgeRpc(host, {
    method: 'checkUpdate',
    params: { sourceDir: 'D:\\work\\pet' },
  })) as HotUpdateCheckResult;
  assert.equal(chkRes.ok, true);
  assert.equal(chkRes.hasChanges, true);
  assert.deepEqual(chkRes.changedFiles, ['dist/main.js', 'ui/antigravity-settings-pane.js']);

  const restartRes = (await dispatchBridgeRpc(host, {
    method: 'hotRestart',
    params: { force: true },
  })) as HotActionResult;
  assert.equal(restartRes.ok, true);
  assert.equal(restartRes.bootId, 'boot-002');
  assert.deepEqual(calls.at(-1), { fn: 'hotRestart', args: [{ force: true }] });

  const updateRes = (await dispatchBridgeRpc(
    host,
    JSON.stringify({ method: 'hotUpdate', params: { sourceDir: 'D:\\work\\pet', force: false } })
  )) as HotActionResult;
  assert.equal(updateRes.ok, true);
  assert.equal(updateRes.bootId, 'boot-003');
  assert.deepEqual(calls.at(-1), {
    fn: 'hotUpdate',
    args: [{ force: false }],
  }, 'the page-supplied directory never reaches hotUpdate');

  const rbRes = (await dispatchBridgeRpc(host, {
    method: 'rollback',
    params: { force: false },
  })) as HotActionResult;
  assert.equal(rbRes.ok, true);
  assert.equal(rbRes.rolledBack, true);

  const missingOp = (await dispatchBridgeRpc(host, { method: 'command', params: {} })) as { ok: boolean; error?: string };
  assert.equal(missingOp.ok, false);
  assert.ok(missingOp.error);

  const unknown = (await dispatchBridgeRpc(host, { method: 'doesNotExist' })) as { ok: boolean; error?: string };
  assert.equal(unknown.ok, false);
  assert.ok(unknown.error);

  const badJson = (await dispatchBridgeRpc(host, '{broken json')) as { ok: boolean; error?: string };
  assert.equal(badJson.ok, false);
  assert.ok(badJson.error);

  const throwingHost: SettingsBridgeHost = {
    ...host,
    async hotRestart() {
      throw new Error('模擬重啟失敗');
    },
  };
  const caught = (await dispatchBridgeRpc(throwingHost, { method: 'hotRestart' })) as { ok: boolean; error?: string };
  assert.equal(caught.ok, false);
  assert.equal(caught.error, '模擬重啟失敗');
});

test('page-supplied source directories on network, device or relative paths never reach the host', async () => {
  const denied = ['\\\\evil\\share', '//evil/share', '/\\evil\\share', '\\\\?\\C:\\pet', '\\\\.\\C:\\pet', '\\??\\UNC\\evil\\share', '  \\\\evil\\share', '..\\pet', 'C:pet'];
  const { host, calls } = createMockHost();
  for (const sourceDir of denied) {
    for (const method of ['setSourceDir', 'checkUpdate']) {
      const res = (await dispatchBridgeRpc(host, { method, params: { sourceDir } })) as { ok: boolean; error?: string };
      assert.equal(res.ok, false, `${method} must refuse ${sourceDir}`);
      assert.ok(res.error);
    }
  }
  assert.equal(calls.length, 0);
  for (const allowed of ['D:\\Projects\\Gemini Pet\\plugins\\gemini-desktop-pet', 'D:/work/pet']) {
    assert.equal(sourceDirPolicyError(allowed), '');
  }
  await dispatchBridgeRpc(host, { method: 'checkUpdate' });
  assert.deepEqual(calls.at(-1), { fn: 'checkUpdate', args: [undefined] });
  await dispatchBridgeRpc(host, { method: 'setSourceDir', params: { sourceDir: '' } });
  assert.deepEqual(calls.at(-1), { fn: 'setSourceDir', args: [''] });
});

test('buildInjectedScript waits for <body>, runs once, skips subframes and yields to a newer injection', () => {
  const meta = { bootId: 'b1', buildHash: 'h1' };
  const body = 'window.runs = (window.runs || []).concat(__GP_META__.bootId);';
  const listeners: Array<{ type: string; fn: () => void }> = [];
  const doc: Record<string, unknown> = {
    documentElement: null,
    body: null,
    addEventListener: (type: string, fn: () => void) => listeners.push({ type, fn }),
  };
  const win: Record<string, unknown> = {};
  win.top = win;
  const ran = () => Array.from((win.runs ?? []) as string[]);
  const ctx = vm.createContext({ window: win, document: doc });

  vm.runInContext(buildInjectedScript(body, meta), ctx);
  assert.equal(win.runs, undefined);
  assert.deepEqual(listeners.map((l) => l.type), ['DOMContentLoaded']);

  doc.body = {};
  vm.runInContext(buildInjectedScript(body, { ...meta, bootId: 'b2' }), ctx);
  assert.deepEqual(ran(), ['b2']);
  listeners[0].fn();
  assert.deepEqual(ran(), ['b2'], 'an older deferred run must not replace the newer pane');

  doc.body = null;
  vm.runInContext(buildInjectedScript(body, { ...meta, bootId: 'b3' }), ctx);
  listeners[1].fn();
  assert.deepEqual(ran(), ['b2', 'b3']);

  const frame: Record<string, unknown> = { top: win };
  vm.runInContext(buildInjectedScript(body, meta), vm.createContext({ window: frame, document: { body: {} } }));
  assert.equal(frame.runs, undefined);
  assert.equal(frame.__GP_META__, undefined);
});

test('startSettingsBridge respects GEMINI_PET_CDP_PORT_FILE and stops cleanly when port file is absent', async () => {
  const prev = process.env.GEMINI_PET_CDP_PORT_FILE;
  const missingPortFile = path.join(os.tmpdir(), `gp-nonexistent-cdp-${Date.now()}.port`);
  process.env.GEMINI_PET_CDP_PORT_FILE = missingPortFile;
  try {
    assert.equal(resolveDevToolsPortFile(), missingPortFile);
    const { host } = createMockHost();
    const handle = startSettingsBridge(host);
    await handle.reinjectAll();
    await handle.stop();
  } finally {
    if (prev === undefined) {
      delete process.env.GEMINI_PET_CDP_PORT_FILE;
    } else {
      process.env.GEMINI_PET_CDP_PORT_FILE = prev;
    }
  }
});

test('ui/antigravity-settings-pane.js is syntactically valid and preserves four-way coexistence markers', () => {
  const pluginRoot = path.resolve(__dirname, '..', '..');
  const panePath = path.join(pluginRoot, 'ui', 'antigravity-settings-pane.js');
  const raw = fs.readFileSync(panePath, 'utf8');

  // Verify standalone & injected script syntax via Function constructor
  assert.doesNotThrow(() => new Function(raw), 'antigravity-settings-pane.js must parse cleanly');
  const injected = buildInjectedScript(raw, {
    bootId: 'boot-syntax',
    buildHash: '1234567890ab',
    version: '0.3.25',
  });
  assert.doesNotThrow(() => new Function(injected), 'injected script with __GP_META__ must parse cleanly');

  // Coexistence, avatar branding, Codex UI aesthetics, & cleanup contract markers
  const requiredTokens = [
    '__gpSettingsCleanup',
    '__gpSettingsCall',
    '__gpSettingsReply',
    'gp-settings-style',
    'gp-settings-nav-btn',
    'gp-settings-nav-divider',
    'gp-settings-pane',
    'data-gp-settings-open',
    'data-gp-settings-right-pane',
    '> :not(#${PANE_ID}):not(button):not([data-testid*="close"])',
    '#ag-settings-nav-divider',
    '[data-testid="settings-sidebar"]',
    '[data-testid="settings-button"]',
    "sidebar.addEventListener('click', state.boundSidebarClick, true)",
    'gp-nav-avatar',
    'gp-hero-avatar',
    'avatarDataUri',
    'height: 2px;',
    'width: 18px;',
    'border-radius: 16px;',
    'radial-gradient(ellipse 88% 58% at 50% 8%',
    '--gp-lens-shadow',
    '--gp-lens-filament',
    'cubic-bezier(0.22, 1.28, 0.36, 1)',
    'transform: scale(1.05)',
    'transform: scale(0.95)',
    'DirectComposition 液態玻璃',
    '液態玻璃質感',
    '液態玻璃通透度',
    '15% 霧透',
    '柔霧 ← → 液態清澈',
    '100% 純透',
    'glassTransparency',
    'glassPreset',
    'data-gp-glass-preset',
    'DEFAULT_GLASS_TRANSPARENCY = 35',
    '經典（舊版）',
    '清透液態',
    '極致通透',
    '高對比霧面',
    '經典預設',
    '檢查更新',
    '背景熱重啟',
    '背景同步並熱更新',
    '回退上一版',
    'checkUpdate',
    'hotRestart',
    'hotUpdate',
    'rollback',
    'setSourceDir',
  ];
  for (const token of requiredTokens) {
    assert.ok(raw.includes(token), `expected antigravity-settings-pane.js to contain ${JSON.stringify(token)}`);
  }

  // Ensure frosted-glass terminology is retired in favor of Liquid Glass, and no native title tooltips or local user paths leak
  assert.equal(raw.includes('毛玻璃'), false, 'antigravity-settings-pane.js must use 液態玻璃 terminology instead of 毛玻璃');
  assert.equal(/\stitle="[^"]+"/.test(raw), false, 'antigravity-settings-pane.js must not emit native title tooltips');
  assert.equal(raw.toLowerCase().includes('users\\\\test'), false, 'antigravity-settings-pane.js must not hardcode local user paths');

  // Clicking our nav button must NOT stopPropagation so Codex Theme / CLI Sync capture listeners close themselves
  const navBtnHandlerMatch = raw.match(/btn\.addEventListener\('click'[\s\S]{0,160}\}\);/);
  assert.ok(navBtnHandlerMatch, 'expected click handler on gp-settings-nav-btn');
  assert.ok(
    !navBtnHandlerMatch[0].includes('stopPropagation'),
    'gp-settings-nav-btn click handler must not call stopPropagation'
  );
});

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  if (payload.length < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([header, payload]);
}

function attachWsDecoder(
  socket: net.Socket,
  onMessage: (text: string) => void
): void {
  let buf = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
      buf = buf.subarray(offset + maskLen + len);
      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }
      if (opcode === 0x8) {
        socket.end();
        return;
      }
      if (opcode === 0x1) {
        onMessage(payload.toString('utf8'));
      }
    }
  });
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for condition');
}

test('startSettingsBridge verifies host fingerprint, injects UI, dispatches binding RPC, and reinjects cleanly', async () => {
  const recorded: Record<string, Array<{ id: number; method: string; params?: Record<string, unknown> }>> = {
    'agy-page': [],
    'other-page': [],
    'devtools-page': [],
  };
  const sockets = new Map<string, net.Socket>();
  const closedPages = new Set<string>();
  let nextScriptId = 1;

  const server = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const body = JSON.stringify([
        {
          id: 'agy-page',
          type: 'page',
          title: 'Antigravity',
          url: `http://127.0.0.1:${port}/c/test-session`,
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/agy-page`,
        },
        {
          id: 'other-page',
          type: 'page',
          title: 'Local Static Page',
          url: `http://127.0.0.1:${port}/unrelated`,
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/other-page`,
        },
        {
          id: 'devtools-page',
          type: 'page',
          title: 'DevTools',
          url: 'devtools://devtools/bundled/inspector.html',
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/devtools-page`,
        },
      ]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket: net.Socket) => {
    const key = req.headers['sec-websocket-key'];
    const targetId = String(req.url || '').split('/').pop() || '';
    if (!key || !(targetId in recorded)) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    sockets.set(targetId, socket);
    socket.on('close', () => closedPages.add(targetId));

    attachWsDecoder(socket, (raw) => {
      const msg = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown> };
      recorded[targetId].push(msg);

      let result: Record<string, unknown> = {};
      if (msg.method === 'Runtime.evaluate') {
        const expr = String(msg.params?.expression || '');
        if (expr.includes('__APP_CONFIG__')) {
          result = { result: { type: 'boolean', value: targetId === 'agy-page' } };
        } else {
          result = { result: { type: 'undefined' } };
        }
      } else if (msg.method === 'Runtime.enable') {
        const context = { id: 1, auxData: { isDefault: true, type: 'default', frameId: 'main-frame' } };
        socket.write(encodeWsTextFrame(JSON.stringify({ method: 'Runtime.executionContextCreated', params: { context } })));
      } else if (msg.method === 'Page.getFrameTree') {
        result = { frameTree: { frame: { id: 'main-frame' } } };
      } else if (msg.method === 'Page.addScriptToEvaluateOnNewDocument') {
        result = { identifier: `script-${nextScriptId++}` };
      }
      if (!socket.destroyed) {
        socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result })));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-cdp-test-'));
  const portFile = path.join(tmpDir, 'DevToolsActivePort');
  fs.writeFileSync(portFile, `${port}\n/devtools/browser/test\n`, 'utf8');

  const prevPortEnv = process.env.GEMINI_PET_CDP_PORT_FILE;
  process.env.GEMINI_PET_CDP_PORT_FILE = portFile;

  const { host, calls } = createMockHost();
  const handle = startSettingsBridge(host);

  try {
    // Wait until agy-page has binding + new-document script + immediate eval, and other-page was rejected & closed
    await waitForCondition(
      () =>
        recorded['agy-page'].some((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument') &&
        recorded['agy-page'].filter((m) => m.method === 'Runtime.evaluate').length >= 2 &&
        closedPages.has('other-page')
    );

    // DevTools target must never be attached
    assert.equal(recorded['devtools-page'].length, 0);
    // Non-Antigravity target must never receive binding or script injection
    assert.equal(
      recorded['other-page'].some((m) => m.method === 'Runtime.addBinding' || m.method === 'Page.addScriptToEvaluateOnNewDocument'),
      false
    );
    // Antigravity target received binding and injected script with __GP_META__
    assert.ok(
      recorded['agy-page'].some(
        (m) => m.method === 'Runtime.addBinding' && m.params?.name === BRIDGE_BINDING_NAME
      )
    );
    const addScriptCall = recorded['agy-page'].find((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument');
    const injectedSource = String(addScriptCall?.params?.source || '');
    assert.ok(injectedSource.includes('__GP_META__'));
    assert.ok(injectedSource.includes('gp-settings-pane'));
    assert.ok(injectedSource.includes('data:image/png;base64,'));
    assert.ok(injectedSource.includes('"glassEngine":"dcomp"'));

    // Simulate frontend calling window.__gpSettingsCall(...) via Runtime.bindingCalled
    const agySocket = sockets.get('agy-page')!;
    agySocket.write(
      encodeWsTextFrame(
        JSON.stringify({
          method: 'Runtime.bindingCalled',
          params: {
            name: BRIDGE_BINDING_NAME,
            executionContextId: 1,
            payload: JSON.stringify({
              reqId: 'req-e2e-1',
              method: 'configure',
              params: { glassTransparency: 72 },
            }),
          },
        })
      )
    );

    await waitForCondition(() =>
      recorded['agy-page'].some(
        (m) =>
          m.method === 'Runtime.evaluate' &&
          String(m.params?.expression || '').includes('__gpSettingsReply?.("req-e2e-1"')
      )
    );
    assert.ok(
      calls.some(
        (c) =>
          c.fn === 'sendCommand' &&
          c.args[0] === 'configure' &&
          (c.args[1] as Record<string, unknown>)?.glassTransparency === 72
      )
    );

    // Trigger reinjectAll and verify old new-document script is removed before adding the refreshed one
    await handle.reinjectAll();
    assert.ok(
      recorded['agy-page'].some(
        (m) => m.method === 'Page.removeScriptToEvaluateOnNewDocument' && m.params?.identifier === 'script-1'
      )
    );
    assert.equal(
      recorded['agy-page'].filter((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument').length,
      2
    );

    // A host that ends for good takes its tab out of the page before it disconnects
    await handle.stop({ removePane: true });
    assert.ok(String(recorded['agy-page'].at(-1)?.params?.expression).includes('window.__gpSettingsCleanup?.()'));
    await waitForCondition(() => closedPages.has('agy-page'));
  } finally {
    await handle.stop();
    for (const sock of sockets.values()) {
      try {
        sock.destroy();
      } catch {}
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevPortEnv === undefined) {
      delete process.env.GEMINI_PET_CDP_PORT_FILE;
    } else {
      process.env.GEMINI_PET_CDP_PORT_FILE = prevPortEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

interface FakeCall {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

async function withFakePage(
  timing: Partial<SettingsBridgeTiming>,
  run: (page: {
    calls: FakeCall[];
    hostCalls: Array<{ fn: string; args: unknown[] }>;
    handle: ReturnType<typeof startSettingsBridge>;
    control: { trusted: boolean; silent: boolean; polls: number; connections: number };
    emit: (method: string, params: Record<string, unknown>) => void;
    call: (reqId: string, executionContextId?: number) => void;
    replied: (reqId: string) => boolean;
    dropSocket: () => void;
    pageUrl: string;
  }) => Promise<void>
): Promise<void> {
  const calls: FakeCall[] = [];
  const control = { trusted: true, silent: false, polls: 0, connections: 0 };
  const sockets: net.Socket[] = [];
  let port = 0;
  const server = http.createServer((_req, res) => {
    control.polls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: 'p', type: 'page', title: 'Antigravity', url: `http://127.0.0.1:${port}/c`, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/p` },
      ])
    );
  });
  const write = (value: unknown) => {
    const socket = sockets.at(-1);
    if (socket && !socket.destroyed) socket.write(encodeWsTextFrame(JSON.stringify(value)));
  };
  const context = (id: number, frameId: string, isDefault = true) =>
    write({ method: 'Runtime.executionContextCreated', params: { context: { id, auxData: { isDefault, frameId } } } });
  server.on('upgrade', (req, socket: net.Socket) => {
    const accept = crypto
      .createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.on('error', () => {});
    sockets.push(socket);
    control.connections += 1;
    attachWsDecoder(socket, (raw) => {
      const msg = JSON.parse(raw) as FakeCall;
      calls.push(msg);
      if (control.silent) return;
      let result: Record<string, unknown> = {};
      if (msg.method === 'Runtime.enable') {
        context(1, 'main');
        context(2, 'child');
        context(3, 'main', false);
      } else if (msg.method === 'Page.getFrameTree') {
        result = { frameTree: { frame: { id: 'main' } } };
      } else if (msg.method === 'Page.addScriptToEvaluateOnNewDocument') {
        result = { identifier: 's1' };
      } else if (String(msg.params?.expression || '').includes('__APP_CONFIG__')) {
        result = { result: { type: 'boolean', value: control.trusted } };
      }
      write({ id: msg.id, result });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as net.AddressInfo).port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-cdp-page-'));
  const portFile = path.join(tmpDir, 'DevToolsActivePort');
  fs.writeFileSync(portFile, `${port}\n/devtools/browser/test\n`, 'utf8');
  const prev = process.env.GEMINI_PET_CDP_PORT_FILE;
  process.env.GEMINI_PET_CDP_PORT_FILE = portFile;
  const { host, calls: hostCalls } = createMockHost();
  const handle = startSettingsBridge(host, timing);
  const isPaneEval = (m: FakeCall) => m.method === 'Runtime.evaluate' && String(m.params?.expression).includes('gp-settings-pane');
  try {
    await waitForCondition(() => calls.some(isPaneEval));
    await run({
      calls,
      hostCalls,
      handle,
      control,
      emit: (method, params) => write({ method, params }),
      call: (reqId, executionContextId) =>
        write({
          method: 'Runtime.bindingCalled',
          params: { name: BRIDGE_BINDING_NAME, executionContextId, payload: JSON.stringify({ reqId, method: 'hotRestart', params: {} }) },
        }),
      replied: (reqId) => calls.some((m) => String(m.params?.expression || '').includes(`__gpSettingsReply?.("${reqId}"`)),
      dropSocket: () => sockets.at(-1)?.destroy(),
      pageUrl: `http://127.0.0.1:${port}/c`,
    });
  } finally {
    await handle.stop();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prev === undefined) delete process.env.GEMINI_PET_CDP_PORT_FILE;
    else process.env.GEMINI_PET_CDP_PORT_FILE = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('binding calls are accepted only from the main frame default context', async () => {
  await withFakePage({}, async ({ call, replied, hostCalls, emit }) => {
    call('child-frame', 2);
    call('isolated-world', 3);
    call('unknown-context', 99);
    call('no-context');
    call('main-frame', 1);
    await waitForCondition(() => replied('main-frame'));
    assert.equal(hostCalls.filter((c) => c.fn === 'hotRestart').length, 1);
    for (const id of ['child-frame', 'isolated-world', 'unknown-context', 'no-context']) assert.equal(replied(id), false);

    emit('Runtime.executionContextDestroyed', { executionContextId: 1 });
    call('destroyed', 1);
    await settle(80);
    assert.equal(hostCalls.filter((c) => c.fn === 'hotRestart').length, 1);
  });
});

test('a navigated main frame must pass the host probe again before its calls are served', async () => {
  await withFakePage({ reverifyDelaysMs: [0, 60, 60, 60, 60, 60, 60, 60, 60] }, async ({ call, replied, hostCalls, emit, control, calls, pageUrl }) => {
    const reload = (url: string) => {
      emit('Runtime.executionContextsCleared', {});
      emit('Page.frameNavigated', { frame: { id: 'main', url } });
      emit('Runtime.executionContextCreated', { context: { id: 7, auxData: { isDefault: true, frameId: 'main' } } });
    };
    control.trusted = false;
    reload(pageUrl);
    call('before-probe', 7);
    await settle(100);
    assert.equal(hostCalls.some((c) => c.fn === 'hotRestart'), false);

    control.trusted = true;
    await settle(150);
    call('after-probe', 7);
    await waitForCondition(() => replied('after-probe'));
    assert.equal(calls.filter((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument').length, 1, 'the registered script already covers a reload');

    emit('Page.frameNavigated', { frame: { id: 'child', parentId: 'main', url: 'https://example.com/' } });
    call('child-navigated', 7);
    await waitForCondition(() => replied('child-navigated'));

    reload('https://example.com/');
    call('foreign-page', 7);
    await settle(100);
    assert.equal(replied('foreign-page'), false);
    assert.equal(hostCalls.filter((c) => c.fn === 'hotRestart').length, 2);
  });
});

test('stop({removePane:true}) unmounts the pane within its cap even if the page never replies; plain stop leaves it', async () => {
  const isDispose = (m: FakeCall) => m.method === 'Runtime.evaluate' && /^\(\(\) => \{\s*window\.__gpSettingsPending = null/.test(String(m.params?.expression));
  await withFakePage({}, async ({ handle, calls, control }) => {
    await waitForCondition(() => calls.some((m) => m.method === 'Page.addScriptToEvaluateOnNewDocument'));
    await settle(50);
    control.silent = true;
    const startedAt = Date.now();
    const first = handle.stop({ removePane: true });
    await Promise.all([first, handle.stop()]);
    assert.ok(Date.now() - startedAt < 450, 'must finish inside the 500 ms forced host exit');
    await waitForCondition(() => calls.some(isDispose));
    assert.ok(calls.some((m) => m.method === 'Page.removeScriptToEvaluateOnNewDocument' && m.params?.identifier === 's1'));
  });
  await withFakePage({}, async ({ handle, calls }) => {
    await handle.stop();
    await settle(50);
    assert.equal(calls.some(isDispose), false);
  });
});

test('target polling slows down while attached and resumes promptly when the page socket drops', async () => {
  await withFakePage({ idlePollMs: 60, attachedPollMs: 60000, reattachPollMs: 40 }, async ({ control, dropSocket, replied, call }) => {
    await settle(150);
    const attachedPolls = control.polls;
    await settle(300);
    assert.equal(control.polls, attachedPolls, 'no polling at the idle rate while attached');
    dropSocket();
    await waitForCondition(() => control.connections === 2, 2000);
    await settle(100);
    call('after-reattach', 1);
    await waitForCondition(() => replied('after-reattach'));
  });
});

test('a socket lost while a navigated page is still unverified also reattaches promptly', async () => {
  await withFakePage({ idlePollMs: 60000, attachedPollMs: 60000, reattachPollMs: 40, reverifyDelaysMs: [0, 60000] }, async ({ control, dropSocket, emit, calls, pageUrl }) => {
    await settle(100);
    const probes = () => calls.filter((m) => String(m.params?.expression || '').includes('__APP_CONFIG__')).length;
    const before = probes();
    control.trusted = false;
    emit('Page.frameNavigated', { frame: { id: 'main', url: pageUrl } });
    await waitForCondition(() => probes() > before);
    await settle(50);
    control.trusted = true;
    dropSocket();
    await waitForCondition(() => control.connections === 2, 2000);
  });
});

test('only console and exception frames are dropped before parsing', () => {
  const frame = (method: string, params: unknown) => JSON.stringify({ method, params });
  assert.equal(isConsoleFrame(frame('Runtime.consoleAPICalled', { type: 'log', args: [] })), true);
  assert.equal(isConsoleFrame(frame('Runtime.exceptionThrown', { timestamp: 1 })), true);
  const quoted = frame('Runtime.consoleAPICalled', {});
  assert.equal(isConsoleFrame(frame('Runtime.bindingCalled', { name: BRIDGE_BINDING_NAME, payload: quoted })), false);
  assert.equal(isConsoleFrame(frame('Runtime.executionContextCreated', {})), false);
  assert.equal(isConsoleFrame(JSON.stringify({ id: 1, result: { result: { value: quoted } } })), false);
});

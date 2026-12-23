/**
 * Loopback-only CDP Settings Bridge for Antigravity native Settings Modal.
 * Pure Node 24 built-in WebSocket + fetch, zero external dependencies.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sourceDirPolicyError } from './hot-updater';

export { sourceDirPolicyError };

export interface HotUpdateCheckResult {
  ok: boolean;
  sourceDir: string;
  installedHash: string;
  sourceHash: string;
  changedFiles: string[];
  hasChanges: boolean;
  error?: string;
}

export interface HotActionResult {
  ok: boolean;
  bootId?: string;
  buildHash?: string;
  childPid?: number | null;
  changedFiles?: string[];
  pendingReceipts?: number;
  rolledBack?: boolean;
  noChanges?: boolean;
  hostRestartRequired?: boolean;
  error?: string;
}

export interface SettingsBridgeState {
  ok: boolean;
  hostPid: number;
  childPid: number | null;
  running: boolean;
  restarting: boolean;
  bootId: string;
  version: string;
  buildHash: string;
  pluginDir: string;
  dataDir: string;
  sourceDir: string;
  hasRollback: boolean;
  pendingReceipts: number;
  uiState: unknown;
  glassEngine?: string;
  glassPreset?: string;
  avatarDataUri?: string;
  error?: string;
}

export interface SettingsBridgeHost {
  getState(): Promise<SettingsBridgeState>;
  sendCommand(op: string, payload?: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }>;
  /** The caller is an untrusted page: the host must have a person confirm a changed directory. */
  setSourceDir(sourceDir: string): Promise<{ ok: boolean; sourceDir: string; error?: string }>;
  checkUpdate(sourceDir?: string): Promise<HotUpdateCheckResult>;
  hotRestart(options?: { force?: boolean }): Promise<HotActionResult>;
  hotUpdate(options?: { sourceDir?: string; force?: boolean }): Promise<HotActionResult>;
  rollback(options?: { force?: boolean }): Promise<HotActionResult>;
}

export interface SettingsBridgeHandle {
  /** `removePane` also takes the settings tab out of Antigravity, for a host that will not come back. A plain stop keeps it for a hot reload. */
  stop(options?: { removePane?: boolean }): Promise<void>;
  reinjectAll(): Promise<void>;
}

export interface ParsedDevToolsPort {
  port: number;
  wsPath: string;
}

export interface InjectedScriptMeta {
  bootId: string;
  buildHash: string;
  version?: string;
  bindingName?: string;
  glassEngine?: string;
  avatarDataUri?: string;
  injectedAt?: number;
}

export interface BridgeRpcRequest {
  reqId?: unknown;
  method?: unknown;
  params?: unknown;
}

interface CdpTargetInfo {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

interface PendingCdpCall {
  resolve: (msg: CdpMessage | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface TargetSession {
  targetId: string;
  port: number;
  url: string;
  ws: WebSocket;
  hostConfirmed: boolean;
  evalScriptId: string | null;
  pending: Map<number, PendingCdpCall>;
  nextMsgId: number;
  send: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<CdpMessage | null>;
  injectScript: (script: string) => Promise<boolean>;
  dispose: () => Promise<void>;
  close: () => void;
}

export interface SettingsBridgeTiming {
  idlePollMs: number;
  attachedPollMs: number;
  reattachPollMs: number;
  disposeCapMs: number;
  reverifyDelaysMs: number[];
}

export const BRIDGE_BINDING_NAME = '__gpSettingsCall';
export const BRIDGE_REPLY_FN = '__gpSettingsReply';

const DEFAULT_TIMING: SettingsBridgeTiming = {
  idlePollMs: 4000,
  attachedPollMs: 15000,
  reattachPollMs: 1000,
  disposeCapMs: 250,
  reverifyDelaysMs: [0, 250, 500, 1000, 2000, 4000, 8000],
};
const CDP_CALL_TIMEOUT_MS = 3000;
const FETCH_TIMEOUT_MS = 2000;
const REJECTED_TARGET_COOLDOWN_MS = 30000;

const HOST_FINGERPRINT_EXPR = `(() => {
  try {
    return Boolean(
      (window.__APP_CONFIG__ && window.__APP_CONFIG__.productName === 'antigravity') ||
      window.electronNative ||
      (typeof document !== 'undefined' &&
        document.querySelector &&
        document.querySelector('link[href*="jetbox.css"], [data-testid="settings-button"], [data-testid="settings-sidebar"]'))
    );
  } catch {
    return false;
  }
})()`;

export const DISPOSE_PANE_EXPR = `(() => {
  window.__gpSettingsPending = null;
  try {
    window.__gpSettingsCleanup?.();
  } finally {
    window.__gp_settings_tab_open = false;
    window.__gp_settings_scroll_top = 0;
  }
})()`;

const CONSOLE_FRAME_RE = /^\{"method":"Runtime\.(?:consoleAPICalled|exceptionThrown)"/;

export function isConsoleFrame(raw: string): boolean {
  return CONSOLE_FRAME_RE.test(raw);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '[::1]' || normalized === '::1';
}

function serializeForJsEval(value: unknown): string {
  const json = JSON.stringify(value === undefined ? null : value);
  return json
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
    .replace(/<\/script/gi, '<\\/script');
}

export function parseDevToolsActivePort(raw: string): ParsedDevToolsPort | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim());
  const portText = lines[0] ?? '';
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const wsPath = lines[1] ?? '';
  return { port, wsPath };
}

export function isLoopbackTargetUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'devtools:') return false;
  if (protocol === 'vscode-file:') return true;
  if (protocol === 'http:' || protocol === 'https:' || protocol === 'ws:') {
    return isLoopbackHost(parsed.hostname);
  }
  return false;
}

function isLoopbackWsUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol.toLowerCase() !== 'ws:') return false;
  if (!isLoopbackHost(parsed.hostname)) return false;
  if (parsed.port) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function isAllowedPageUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'vscode-file:') return true;
  if (protocol === 'http:' || protocol === 'https:') {
    return isLoopbackHost(parsed.hostname);
  }
  return false;
}

export function loadAvatarDataUri(pluginDir: string): string {
  if (typeof pluginDir !== 'string' || !pluginDir.trim()) return '';
  const candidates = [
    path.join(pluginDir, 'assets', 'app-avatar-64.png'),
    path.join(pluginDir, 'assets', 'app-avatar.png'),
  ];
  for (const filePath of candidates) {
    try {
      const buf = fs.readFileSync(filePath);
      if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return `data:image/png;base64,${buf.toString('base64')}`;
      }
    } catch {
      // Try next avatar candidate.
    }
  }
  return '';
}

export function buildInjectedScript(rawScript: string, meta: InjectedScriptMeta): string {
  const payload: InjectedScriptMeta = {
    bootId: String(meta.bootId ?? ''),
    buildHash: String(meta.buildHash ?? ''),
    version: meta.version !== undefined ? String(meta.version) : undefined,
    bindingName: meta.bindingName || BRIDGE_BINDING_NAME,
    glassEngine: typeof meta.glassEngine === 'string' && meta.glassEngine.trim() ? meta.glassEngine.trim() : undefined,
    avatarDataUri:
      typeof meta.avatarDataUri === 'string' && meta.avatarDataUri.startsWith('data:image/')
        ? meta.avatarDataUri
        : undefined,
    injectedAt: typeof meta.injectedAt === 'number' && Number.isFinite(meta.injectedAt) ? meta.injectedAt : Date.now(),
  };
  const metaJson = serializeForJsEval(payload);
  // New-document scripts run in every frame and before <body> exists; the ticket lets a newer injection or a dispose cancel a deferred run.
  return `(() => {
if (typeof window !== 'undefined' && window.top && window.top !== window) return;
const __GP_META__ = Object.freeze(${metaJson});
const __gpTicket = {};
if (typeof window !== 'undefined') { window.__gpSettingsPending = __gpTicket; }
const __gpRun = () => {
if (typeof window !== 'undefined') {
if (window.__gpSettingsPending !== __gpTicket) return;
window.__GP_META__ = __GP_META__;
}
${rawScript}
};
if (typeof document === 'undefined' || document.body) { __gpRun(); }
else { document.addEventListener('DOMContentLoaded', __gpRun, { once: true }); }
})();`;
}

export async function dispatchBridgeRpc(
  host: SettingsBridgeHost,
  request: BridgeRpcRequest | string
): Promise<unknown> {
  let parsed: BridgeRpcRequest;
  if (typeof request === 'string') {
    try {
      const value = JSON.parse(request);
      if (!isPlainObject(value)) {
        return { ok: false, error: '無效的請求格式' };
      }
      parsed = value;
    } catch {
      return { ok: false, error: '無法解析請求 JSON' };
    }
  } else if (isPlainObject(request)) {
    parsed = request;
  } else {
    return { ok: false, error: '無效的請求格式' };
  }

  const method = typeof parsed.method === 'string' ? parsed.method.trim() : '';
  const params = isPlainObject(parsed.params) ? parsed.params : {};
  if (!method) {
    return { ok: false, error: '缺少呼叫方法名稱' };
  }

  try {
    switch (method) {
      case 'getState':
        return await host.getState();

      case 'configure':
        return await host.sendCommand('configure', params);

      case 'command': {
        const op = typeof params.op === 'string' ? params.op.trim() : '';
        if (!op) {
          return { ok: false, error: '缺少指令名稱（op）' };
        }
        const payload = isPlainObject(params.payload) ? params.payload : undefined;
        return await host.sendCommand(op, payload);
      }

      case 'setSourceDir': {
        const sourceDir = typeof params.sourceDir === 'string' ? params.sourceDir.trim() : '';
        const denied = sourceDir ? sourceDirPolicyError(sourceDir) : '';
        if (denied) return { ok: false, sourceDir, error: denied };
        return await host.setSourceDir(sourceDir);
      }

      case 'checkUpdate': {
        const sourceDir =
          typeof params.sourceDir === 'string' && params.sourceDir.trim() ? params.sourceDir.trim() : undefined;
        const denied = sourceDir ? sourceDirPolicyError(sourceDir) : '';
        if (denied) return { ok: false, sourceDir, installedHash: '', sourceHash: '', changedFiles: [], hasChanges: false, error: denied };
        return await host.checkUpdate(sourceDir);
      }

      case 'hotRestart':
        return await host.hotRestart({ force: Boolean(params.force) });

      case 'hotUpdate':
        // The page never picks the directory here: only the one saved through setSourceDir is used.
        return await host.hotUpdate({ force: Boolean(params.force) });

      case 'rollback':
        return await host.rollback({ force: Boolean(params.force) });

      default:
        return { ok: false, error: `不支援的方法：${method}` };
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function resolveDevToolsPortFile(): string {
  const override = process.env.GEMINI_PET_CDP_PORT_FILE?.trim();
  if (override) return override;
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  return path.join(os.homedir(), '.config', 'Antigravity', 'DevToolsActivePort');
}

function readActiveDevToolsPort(): ParsedDevToolsPort | null {
  const portFile = resolveDevToolsPortFile();
  try {
    const raw = fs.readFileSync(portFile, 'utf8');
    return parseDevToolsActivePort(raw);
  } catch {
    return null;
  }
}

async function fetchLoopbackPageTargets(port: number): Promise<CdpTargetInfo[]> {
  if (typeof globalThis.fetch !== 'function') return [];
  const url = `http://127.0.0.1:${port}/json/list`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    const targets: CdpTargetInfo[] = [];
    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const type = typeof item.type === 'string' ? item.type : '';
      const targetUrl = typeof item.url === 'string' ? item.url : '';
      const wsUrl = typeof item.webSocketDebuggerUrl === 'string' ? item.webSocketDebuggerUrl : '';
      const title = typeof item.title === 'string' ? item.title : '';
      if (!id || type !== 'page') continue;
      if (!isAllowedPageUrl(targetUrl)) continue;
      if (!isLoopbackWsUrl(wsUrl)) continue;
      if (title.includes('DevTools') || title.includes('Launchpad')) continue;
      targets.push({ id, type, title, url: targetUrl, webSocketDebuggerUrl: wsUrl });
    }
    return targets;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function resolveDefaultPluginDir(): string {
  return path.resolve(__dirname, '..');
}

export function startSettingsBridge(
  host: SettingsBridgeHost,
  timingOverrides: Partial<SettingsBridgeTiming> = {}
): SettingsBridgeHandle {
  const timing: SettingsBridgeTiming = { ...DEFAULT_TIMING, ...timingOverrides };
  const sessions = new Map<string, TargetSession>();
  const attaching = new Set<string>();
  const rejectedTargets = new Map<string, { url: string; until: number }>();

  // closing refuses new work while dispose still needs the sockets; stopped also blocks send().
  let closing = false;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  let polling = false;
  let pollSoon = false;
  let lastPort: number | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  async function loadLatestInjectedScript(): Promise<string | null> {
    let pluginDir = resolveDefaultPluginDir();
    let bootId = '';
    let buildHash = '';
    let version = '';
    let glassEngine = '';
    let avatarDataUri = '';

    try {
      const state = await host.getState();
      if (state) {
        if (typeof state.pluginDir === 'string' && state.pluginDir.trim()) {
          pluginDir = state.pluginDir.trim();
        }
        bootId = typeof state.bootId === 'string' ? state.bootId : '';
        buildHash = typeof state.buildHash === 'string' ? state.buildHash : '';
        version = typeof state.version === 'string' ? state.version : '';
        if (typeof state.glassEngine === 'string' && state.glassEngine.trim()) {
          glassEngine = state.glassEngine.trim();
        } else if (isPlainObject(state.uiState) && typeof state.uiState.glassEngine === 'string') {
          glassEngine = state.uiState.glassEngine.trim();
        }
        if (typeof state.avatarDataUri === 'string' && state.avatarDataUri.startsWith('data:image/')) {
          avatarDataUri = state.avatarDataUri;
        } else if (
          isPlainObject(state.uiState) &&
          typeof state.uiState.avatarDataUri === 'string' &&
          state.uiState.avatarDataUri.startsWith('data:image/')
        ) {
          avatarDataUri = state.uiState.avatarDataUri;
        }
      }
    } catch {
      // Fall back to default pluginDir and empty meta so UI still mounts if possible.
    }

    if (!avatarDataUri) {
      avatarDataUri = loadAvatarDataUri(pluginDir) || loadAvatarDataUri(resolveDefaultPluginDir());
    }

    const candidates = [
      path.join(pluginDir, 'ui', 'antigravity-settings-pane.js'),
      path.join(resolveDefaultPluginDir(), 'ui', 'antigravity-settings-pane.js'),
    ];
    for (const filePath of candidates) {
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        if (raw.trim()) {
          return buildInjectedScript(raw, {
            bootId,
            buildHash,
            version,
            glassEngine: glassEngine || undefined,
            avatarDataUri: avatarDataUri || undefined,
          });
        }
      } catch {
        // Try next candidate.
      }
    }
    return null;
  }

  function hasConfirmedSession(): boolean {
    for (const session of sessions.values()) {
      if (session.hostConfirmed && session.ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  function schedulePoll(delayMs: number): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (closing) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollTargets();
    }, delayMs);
    pollTimer.unref?.();
  }

  function requestReattachPoll(): void {
    if (polling) pollSoon = true;
    else schedulePoll(timing.reattachPollMs);
  }

  function closeAllSessions(): void {
    for (const session of sessions.values()) {
      session.close();
    }
    sessions.clear();
  }

  function attachTarget(target: CdpTargetInfo, port: number): void {
    if (closing || !target.webSocketDebuggerUrl) return;
    if (sessions.has(target.id) || attaching.has(target.id)) return;
    if (typeof globalThis.WebSocket !== 'function') return;
    if (!isLoopbackWsUrl(target.webSocketDebuggerUrl)) return;

    const now = Date.now();
    const skipped = rejectedTargets.get(target.id);
    if (skipped && skipped.url === (target.url || '') && now < skipped.until) {
      return;
    }

    attaching.add(target.id);
    let ws: WebSocket;
    try {
      ws = new WebSocket(target.webSocketDebuggerUrl);
    } catch {
      attaching.delete(target.id);
      return;
    }

    const pending = new Map<number, PendingCdpCall>();
    let closed = false;
    let everConfirmed = false;
    let nextMsgId = 1;
    let evalScriptId: string | null = null;
    let mainFrameId = '';
    let navEpoch = 0;
    let installing: Promise<void> = Promise.resolve();
    const defaultContextFrames = new Map<number, string>();

    const clearPending = () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve(null);
      }
      pending.clear();
    };

    const send = (
      method: string,
      params: Record<string, unknown> = {},
      timeoutMs = CDP_CALL_TIMEOUT_MS
    ): Promise<CdpMessage | null> => {
      return new Promise((resolve) => {
        if (closed || stopped || ws.readyState !== WebSocket.OPEN) {
          resolve(null);
          return;
        }
        const id = nextMsgId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve(null);
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, {
          timer,
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          resolve(null);
        }
      });
    };

    const injectScript = async (script: string): Promise<boolean> => {
      if (closed || closing || !session.hostConfirmed || ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      if (evalScriptId) {
        const oldId = evalScriptId;
        evalScriptId = null;
        await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: oldId });
      }
      if (closed || closing || ws.readyState !== WebSocket.OPEN) return false;
      const addRes = await send('Page.addScriptToEvaluateOnNewDocument', { source: script });
      const newId = addRes?.result && typeof addRes.result.identifier === 'string' ? addRes.result.identifier : null;
      if (newId) {
        if (!closed && !closing && ws.readyState === WebSocket.OPEN) {
          evalScriptId = newId;
        } else {
          await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: newId });
        }
      }
      if (closed || closing || ws.readyState !== WebSocket.OPEN) return false;
      const evalRes = await send('Runtime.evaluate', {
        expression: script,
        returnByValue: false,
      });
      if (!evalRes || evalRes.error) return false;
      if (evalRes.result && evalRes.result.exceptionDetails) return false;
      return true;
    };

    const dispose = async (): Promise<void> => {
      if (!session.hostConfirmed && !evalScriptId) return;
      const scriptId = evalScriptId;
      evalScriptId = null;
      await Promise.all([
        scriptId ? send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId }) : null,
        send('Runtime.evaluate', { expression: DISPOSE_PANE_EXPR, returnByValue: false }),
      ]);
    };

    const close = () => {
      if (closed) return;
      closed = true;
      if (everConfirmed && !closing) requestReattachPoll();
      attaching.delete(target.id);
      if (sessions.get(target.id) === session) {
        sessions.delete(target.id);
      }
      clearPending();
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // Ignore close errors.
      }
    };

    const session: TargetSession = {
      targetId: target.id,
      port,
      url: target.url || '',
      ws,
      hostConfirmed: false,
      evalScriptId: null,
      pending,
      nextMsgId,
      send,
      injectScript,
      dispose,
      close,
    };

    sessions.set(target.id, session);

    const loadMainFrameId = async (): Promise<void> => {
      const epoch = navEpoch;
      const res = await send('Page.getFrameTree');
      const tree = res && isPlainObject(res.result) && isPlainObject(res.result.frameTree) ? res.result.frameTree : null;
      const id = tree && isPlainObject(tree.frame) && typeof tree.frame.id === 'string' ? tree.frame.id : '';
      if (id && epoch === navEpoch) mainFrameId = id;
    };

    const isMainFrameContext = (contextId: unknown): boolean =>
      typeof contextId === 'number' && mainFrameId !== '' && defaultContextFrames.get(contextId) === mainFrameId;

    const verifyHost = async (): Promise<boolean> => {
      const epoch = navEpoch;
      const probe = await send('Runtime.evaluate', {
        expression: HOST_FINGERPRINT_EXPR,
        returnByValue: true,
      });
      const probeVal =
        probe &&
        isPlainObject(probe.result) &&
        isPlainObject(probe.result.result) &&
        probe.result.result.value === true;
      if (!probeVal || closed || epoch !== navEpoch || !isAllowedPageUrl(session.url)) return false;
      rejectedTargets.delete(target.id);
      attaching.delete(target.id);
      session.hostConfirmed = true;
      everConfirmed = true;
      return true;
    };

    const rejectTarget = () => {
      everConfirmed = false;
      rejectedTargets.set(target.id, {
        url: session.url,
        until: Date.now() + REJECTED_TARGET_COOLDOWN_MS,
      });
      close();
    };

    const installPane = (): Promise<void> => {
      installing = installing.then(async () => {
        if (closed || closing || !session.hostConfirmed || evalScriptId) return;
        await send('Runtime.addBinding', { name: BRIDGE_BINDING_NAME });
        const script = await loadLatestInjectedScript();
        if (script && !closed && !closing) {
          await injectScript(script);
        }
      });
      return installing;
    };

    // A navigated document has to pass the probe again; its markers may only render some time after commit.
    const reverifyAfterNavigation = async (): Promise<void> => {
      const epoch = navEpoch;
      for (const delayMs of timing.reverifyDelaysMs) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, delayMs).unref?.();
        });
        if (closed || closing || epoch !== navEpoch) return;
        if (session.hostConfirmed || (await verifyHost())) {
          await installPane();
          return;
        }
      }
      if (!closed && !closing && epoch === navEpoch && !session.hostConfirmed) rejectTarget();
    };

    const handleFrameNavigated = (frame: Record<string, unknown>) => {
      if (typeof frame.parentId === 'string' && frame.parentId) return;
      navEpoch += 1;
      session.hostConfirmed = false;
      if (typeof frame.id === 'string') mainFrameId = frame.id;
      session.url = typeof frame.url === 'string' ? frame.url : '';
      if (isAllowedPageUrl(session.url)) void reverifyAfterNavigation().catch(() => close());
    };

    const handleBindingCall = async (rawPayload: string, contextId: unknown) => {
      if (closed || closing) return;
      if (!mainFrameId) await loadMainFrameId();
      if (!isMainFrameContext(contextId)) return;
      if (!session.hostConfirmed && !(await verifyHost())) return;
      if (closed || closing || !session.hostConfirmed || !isMainFrameContext(contextId)) return;
      let parsed: BridgeRpcRequest;
      try {
        const value = JSON.parse(rawPayload);
        if (!isPlainObject(value)) return;
        parsed = value;
      } catch {
        return;
      }
      const reqId = typeof parsed.reqId === 'string' ? parsed.reqId : '';
      if (!reqId) return;

      const reply = await dispatchBridgeRpc(host, parsed);
      if (closed || stopped || ws.readyState !== WebSocket.OPEN) return;

      const expr = `window.${BRIDGE_REPLY_FN}?.(${JSON.stringify(reqId)}, ${serializeForJsEval(reply)});`;
      await send('Runtime.evaluate', {
        expression: expr,
        returnByValue: false,
      });
    };

    ws.addEventListener('message', (event) => {
      if (closed || stopped) return;
      const raw = String(event.data);
      if (isConsoleFrame(raw)) return;
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        entry.resolve(msg);
        return;
      }
      if (msg.method === 'Runtime.executionContextCreated' && msg.params && isPlainObject(msg.params.context)) {
        const { id, auxData } = msg.params.context;
        if (typeof id !== 'number') return;
        if (isPlainObject(auxData) && auxData.isDefault === true && typeof auxData.frameId === 'string') {
          defaultContextFrames.set(id, auxData.frameId);
        } else {
          defaultContextFrames.delete(id);
        }
        return;
      }
      if (msg.method === 'Runtime.executionContextDestroyed') {
        defaultContextFrames.delete(Number(msg.params?.executionContextId));
        return;
      }
      if (msg.method === 'Runtime.executionContextsCleared') {
        defaultContextFrames.clear();
        return;
      }
      if (msg.method === 'Page.frameNavigated' && msg.params && isPlainObject(msg.params.frame)) {
        handleFrameNavigated(msg.params.frame);
        return;
      }
      if (
        !stopped &&
        msg.method === 'Runtime.bindingCalled' &&
        msg.params &&
        msg.params.name === BRIDGE_BINDING_NAME &&
        typeof msg.params.payload === 'string'
      ) {
        void handleBindingCall(msg.params.payload, msg.params.executionContextId).catch(() => {});
      }
    });

    ws.addEventListener('open', () => {
      void (async () => {
        if (closed || closing) {
          close();
          return;
        }
        // Runtime stays enabled: it installs the binding in post-reload contexts and reports which frame owns a context.
        await Promise.all([send('Runtime.enable'), send('Page.enable')]);
        await loadMainFrameId();
        if (closed || closing) {
          close();
          return;
        }
        const epoch = navEpoch;
        if (!(await verifyHost())) {
          if (epoch === navEpoch) rejectTarget();
          return;
        }
        await installPane();
      })().catch(() => {
        close();
      });
    });

    ws.addEventListener('error', () => {
      close();
    });

    ws.addEventListener('close', () => {
      close();
    });
  }

  async function pollTargets(): Promise<void> {
    if (closing || polling) return;
    polling = true;
    pollSoon = false;
    try {
      const parsedPort = readActiveDevToolsPort();
      if (!parsedPort) {
        if (lastPort !== null) {
          lastPort = null;
          closeAllSessions();
        }
        return;
      }
      if (lastPort !== null && lastPort !== parsedPort.port) {
        closeAllSessions();
        rejectedTargets.clear();
      }
      lastPort = parsedPort.port;

      const targets = await fetchLoopbackPageTargets(parsedPort.port);
      if (closing) return;

      const activeIds = new Set(targets.map((t) => t.id));
      for (const [id, session] of sessions.entries()) {
        if (!activeIds.has(id) || session.port !== parsedPort.port) {
          session.close();
        }
      }
      for (const id of rejectedTargets.keys()) {
        if (!activeIds.has(id)) {
          rejectedTargets.delete(id);
        }
      }

      for (const target of targets) {
        const existing = sessions.get(target.id);
        if (existing) {
          existing.url = target.url || existing.url;
          continue;
        }
        attachTarget(target, parsedPort.port);
      }
    } catch {
      // Never throw out of background poll loop.
    } finally {
      polling = false;
      schedulePoll(pollSoon ? timing.reattachPollMs : hasConfirmedSession() ? timing.attachedPollMs : timing.idlePollMs);
    }
  }

  async function reinjectAll(): Promise<void> {
    if (closing) return;
    await pollTargets();
    if (closing) return;
    const script = await loadLatestInjectedScript();
    if (!script || closing) return;
    const tasks: Promise<boolean>[] = [];
    for (const session of sessions.values()) {
      if (session.hostConfirmed && session.ws.readyState === WebSocket.OPEN) {
        tasks.push(session.injectScript(script));
      }
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  function stop(options?: { removePane?: boolean }): Promise<void> {
    stopPromise ??= shutDown(Boolean(options?.removePane));
    return stopPromise;
  }

  async function shutDown(removePane: boolean): Promise<void> {
    closing = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const disposals = removePane ? [...sessions.values()].map((session) => session.dispose()) : [];
    if (disposals.length > 0) {
      let cap: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(disposals),
        new Promise<void>((resolve) => {
          cap = setTimeout(resolve, timing.disposeCapMs);
        }),
      ]);
      clearTimeout(cap);
    }
    stopped = true;
    closeAllSessions();
    attaching.clear();
    rejectedTargets.clear();
  }

  void pollTargets();

  return {
    stop,
    reinjectAll,
  };
}

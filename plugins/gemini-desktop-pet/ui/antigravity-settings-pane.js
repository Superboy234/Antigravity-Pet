/* Gemini Desktop Pet — Antigravity Native Settings Modal Integration
 * Zero external dependencies, DOM-safe, CSP-free via CDP Runtime.addBinding.
 * Styled after Codex native Pets & Settings design language with star-cat avatar branding.
 * Coexists cleanly with native tabs, Codex Theme (#ag-settings-nav-divider), and CLI Sync.
 */
(() => {
  'use strict';

  if (typeof document === 'undefined' || !document.documentElement) {
    return;
  }

  const BINDING_NAME = '__gpSettingsCall';
  const REPLY_FN_NAME = '__gpSettingsReply';
  const STYLE_ID = 'gp-settings-style';
  const DIVIDER_ID = 'gp-settings-nav-divider';
  const NAV_WRAP_ID = 'gp-settings-nav-wrap';
  const NAV_BTN_ID = 'gp-settings-nav-btn';
  const PANE_ID = 'gp-settings-pane';
  const ATTR_OPEN = 'data-gp-settings-open';
  const ATTR_RIGHT = 'data-gp-settings-right-pane';

  const DEFAULT_GLASS_PRESET = 'classic';
  const DEFAULT_GLASS_TRANSPARENCY = 35;
  const MIN_GLASS_TRANSPARENCY = 15;
  const MAX_GLASS_TRANSPARENCY = 100;
  const GLASS_PRESETS = [
    { id: 'classic', label: '經典（舊版）', transparency: 35 },
    { id: 'liquid', label: '清透液態', transparency: 72 },
    { id: 'codex', label: '極致通透', transparency: 84 },
    { id: 'frosted', label: '高對比霧面', transparency: 18 },
  ];
  const DEFAULT_SIZE = 180;
  const MIN_SIZE = 100;
  const MAX_SIZE = 300;
  const MIN_SCALE_PCT = 50;
  const MAX_SCALE_PCT = 180;
  const SLIDER_THROTTLE_MS = 80;
  const SLIDER_REPEAT_MS = 500;
  const CLOSED_SCAN_MS = 150;
  const SELECT_HOLD_MS = 30000;
  const HOT_ACTION_TIMEOUT_MS = 60000;
  // An update waits up to 45 s for the new pet, and stops the old one or rolls back on top of that.
  const HOT_UPDATE_TIMEOUT_MS = 90000;
  // The host waits up to 60 s for the confirmation dialog in the pet window.
  const SOURCE_DIR_TIMEOUT_MS = 65000;
  const OFFLINE_AFTER_FAILURES = 2;

  const FONT_SANS = '"Google Sans", "Noto Sans TC", "Microsoft JhengHei UI", sans-serif';
  const FONT_CODE = '"Cascadia Code", "Noto Sans TC", "Microsoft JhengHei UI", monospace';

  const DEFAULT_SETTINGS = {
    visible: true,
    size: DEFAULT_SIZE,
    notifications: true,
    systemNotifications: true,
    reducedMotion: false,
    clickSquish: true,
    clickParticles: true,
    mini: false,
    font: FONT_SANS,
    mono: '"Cascadia Code", "Microsoft JhengHei UI", monospace',
    fontSize: 14,
    fontOverride: true,
    excluded: [],
    character: 'gemini-purple',
    notificationTypes: ['waiting', 'error', 'done'],
    sendKey: 'enter',
    idleActions: true,
    idleFrequency: 45,
    animationSpeed: 1,
  };

  const ACTION_LABELS = {
    wave: '揮手',
    celebrate: '慶祝',
    stretch: '伸懶腰',
    look: '張望',
  };

  const STATUS_ONLY_ACTIONS = new Set([
    'idle',
    'thinking',
    'working',
    'waiting',
    'done',
    'error',
    'unknown',
    'dragging',
  ]);

  const NOTICE_TYPE_ITEMS = [
    { id: 'waiting', label: '需要處理', desc: '等待權限確認、單選提問或介入操作時提醒' },
    { id: 'error', label: '發生錯誤', desc: '背景任務失敗或異常中斷時提醒' },
    { id: 'done', label: '工作完成', desc: '背景對話執行完成時提醒' },
  ];

  // Preserve open tab & scroll position across hot-reloads before tearing down previous instance
  const prevPaneEl = document.getElementById(PANE_ID);
  const prevTabOpen = Boolean(
    window.__gp_settings_tab_open || document.querySelector(`[${ATTR_OPEN}="1"]`)
  );
  const prevScrollTop = prevPaneEl ? prevPaneEl.scrollTop : Number(window.__gp_settings_scroll_top) || 0;

  if (typeof window.__gpSettingsCleanup === 'function') {
    try {
      window.__gpSettingsCleanup();
    } catch {
      // Ignore cleanup errors from older revisions
    }
  }

  window.__gp_settings_tab_open = prevTabOpen;
  window.__gp_settings_scroll_top = prevScrollTop;

  const meta =
    window.__GP_META__ && typeof window.__GP_META__ === 'object'
      ? window.__GP_META__
      : { bootId: '', buildHash: '', version: '', glassEngine: '', avatarDataUri: '' };

  const state = {
    disposed: false,
    tabOpen: prevTabOpen,
    loading: false,
    busyHotAction: '',
    checkingUpdate: false,
    savingSourceDir: false,
    activeDlg: null,
    activeSidebar: null,
    boundSidebarClick: null,
    scanTimer: null,
    delayedScanTimer: null,
    observerScanTimer: null,
    pollTimer: null,
    pollInFlight: false,
    unreachableCount: 0,
    offline: false,
    selectHoldUntil: 0,
    focusedSelect: null,
    focusedSelectUntil: 0,
    toastTimer: null,
    watchUntil: 0,
    reqSeq: 0,
    pendingReqs: new Map(),
    hostState: null,
    checkResult: null,
    sourceDirDraft: '',
    sourceDirDirty: false,
    pendingForcePrompt: null,
    hotNotice: null,
    toast: null,
    draggingField: '',
    sliderThrottle: new Map(),
    pendingScrollRestore: prevScrollTop,
    lastNavAvatarUri: '',
  };

  // Detect hot-reload completion or restore recent hot-action notice across bridge reinject
  try {
    const pendingHot = window.__gp_pending_hot_action;
    if (pendingHot && typeof pendingHot === 'object') {
      const bootChanged = Boolean(meta.bootId && pendingHot.fromBootId && meta.bootId !== pendingHot.fromBootId);
      const hashChanged = Boolean(
        meta.buildHash && pendingHot.fromBuildHash && meta.buildHash !== pendingHot.fromBuildHash
      );
      if (bootChanged || hashChanged) {
        const label =
          pendingHot.action === 'hotUpdate'
            ? '背景同步並熱更新完成'
            : pendingHot.action === 'rollback'
              ? '已回退上一版並完成背景熱重啟'
              : '背景熱重啟完成';
        state.hotNotice = {
          kind: 'ok',
          title: label,
          detail: `新 Boot ID：${meta.bootId || '—'} · Build Hash：${meta.buildHash || '—'}`,
        };
        window.__gp_last_hot_notice = Object.assign({}, state.hotNotice, { expiresAt: Date.now() + 15000 });
        delete window.__gp_pending_hot_action;
      } else if (Date.now() - Number(pendingHot.at || 0) > 90000) {
        delete window.__gp_pending_hot_action;
      }
    }
    if (!state.hotNotice && window.__gp_last_hot_notice && typeof window.__gp_last_hot_notice === 'object') {
      if (Date.now() < Number(window.__gp_last_hot_notice.expiresAt || 0)) {
        state.hotNotice = {
          kind: window.__gp_last_hot_notice.kind || 'ok',
          title: String(window.__gp_last_hot_notice.title || ''),
          detail: String(window.__gp_last_hot_notice.detail || ''),
        };
      } else {
        delete window.__gp_last_hot_notice;
      }
    }
  } catch {
    // Ignore window marker errors
  }

  function clamp(num, min, max, fallback) {
    const n = Number(num);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function clampGlass(value) {
    return Math.round(clamp(value, MIN_GLASS_TRANSPARENCY, MAX_GLASS_TRANSPARENCY, DEFAULT_GLASS_TRANSPARENCY));
  }

  function clampSize(value) {
    return Math.round(clamp(value, MIN_SIZE, MAX_SIZE, DEFAULT_SIZE));
  }

  function sizeToPercent(size) {
    return Math.round((clampSize(size) / DEFAULT_SIZE) * 100);
  }

  function percentToSize(pct) {
    const safePct = clamp(pct, MIN_SCALE_PCT, MAX_SCALE_PCT, 100);
    return clampSize(Math.round((DEFAULT_SIZE * safePct) / 100));
  }

  function escHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getUiState() {
    const raw = state.hostState && state.hostState.uiState;
    return raw && typeof raw === 'object' ? raw : null;
  }

  function getAvatarDataUri() {
    const hs = state.hostState;
    if (hs && typeof hs.avatarDataUri === 'string' && hs.avatarDataUri.startsWith('data:image/')) {
      return hs.avatarDataUri;
    }
    const ui = getUiState();
    if (ui && typeof ui.avatarDataUri === 'string' && ui.avatarDataUri.startsWith('data:image/')) {
      return ui.avatarDataUri;
    }
    if (typeof meta.avatarDataUri === 'string' && meta.avatarDataUri.startsWith('data:image/')) {
      return meta.avatarDataUri;
    }
    return '';
  }

  function getGlassEngineCode() {
    const hs = state.hostState;
    if (hs && typeof hs.glassEngine === 'string' && hs.glassEngine.trim()) {
      return hs.glassEngine.trim().toLowerCase();
    }
    const ui = getUiState();
    if (ui && typeof ui.glassEngine === 'string' && ui.glassEngine.trim()) {
      return ui.glassEngine.trim().toLowerCase();
    }
    if (typeof meta.glassEngine === 'string' && meta.glassEngine.trim()) {
      return meta.glassEngine.trim().toLowerCase();
    }
    return '';
  }

  function formatGlassEngineLabel(code) {
    switch (code) {
      case 'dcomp':
        return 'DirectComposition 液態玻璃';
      case 'acrylic':
        return 'Win11 Acrylic 液態玻璃';
      case 'css':
        return 'CSS 半透明降級';
      default:
        return code ? code : '自動偵測';
    }
  }

  function getSettings() {
    const ui = getUiState();
    const raw = ui && ui.settings && typeof ui.settings === 'object' ? ui.settings : {};
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw);
    merged.size = clampSize(merged.size);
    merged.fontSize = Math.round(clamp(merged.fontSize, 10, 28, 14));
    merged.idleFrequency = Math.round(clamp(merged.idleFrequency, 15, 180, 45));
    merged.animationSpeed = Number(clamp(merged.animationSpeed, 0.5, 1.5, 1).toFixed(1));
    merged.notificationTypes = Array.isArray(raw.notificationTypes)
      ? raw.notificationTypes.filter((x) => x === 'waiting' || x === 'error' || x === 'done')
      : DEFAULT_SETTINGS.notificationTypes.slice();
    if (ui && typeof ui.compactBar === 'boolean') {
      merged.mini = ui.compactBar;
    }
    if (ui && typeof ui.visible === 'boolean') {
      merged.visible = ui.visible;
    }
    return merged;
  }

  function getGlassTransparency() {
    const ui = getUiState();
    if (ui && typeof ui.glassTransparency === 'number' && Number.isFinite(ui.glassTransparency)) {
      return clampGlass(ui.glassTransparency);
    }
    return DEFAULT_GLASS_TRANSPARENCY;
  }

  function findGlassPresetById(id) {
    return GLASS_PRESETS.find((p) => p.id === id) || null;
  }

  function inferGlassPreset(transparency) {
    const clamped = clampGlass(transparency);
    const matched = GLASS_PRESETS.find((p) => p.transparency === clamped);
    return matched ? matched.id : 'custom';
  }

  function getGlassPreset() {
    const hs = state.hostState;
    const ui = getUiState();
    const raw =
      (hs && typeof hs.glassPreset === 'string' && hs.glassPreset.trim()) ||
      (ui && typeof ui.glassPreset === 'string' && ui.glassPreset.trim()) ||
      '';
    if (raw === 'custom' || findGlassPresetById(raw)) {
      return raw;
    }
    return inferGlassPreset(getGlassTransparency());
  }

  function getGlassPresetLabel(presetId) {
    const preset = findGlassPresetById(presetId);
    return preset ? preset.label : '自訂';
  }

  function formatGlassOutput(transparency, presetId) {
    const clamped = clampGlass(transparency);
    if (clamped === DEFAULT_GLASS_TRANSPARENCY && (!presetId || presetId === DEFAULT_GLASS_PRESET)) {
      return `${DEFAULT_GLASS_TRANSPARENCY}%（經典預設）`;
    }
    return `${clamped}%`;
  }

  function getCharacters(currentId) {
    const ui = getUiState();
    const list = [];
    if (ui && Array.isArray(ui.characters)) {
      for (const item of ui.characters) {
        if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
          list.push({ id: item.id, name: String(item.name || item.id) });
        } else if (typeof item === 'string' && item) {
          list.push({ id: item, name: item });
        }
      }
    }
    if (!list.some((c) => c.id === currentId)) {
      list.unshift({ id: currentId || 'gemini-purple', name: currentId === 'gemini-purple' ? 'Gemini 紫星貓娘' : currentId || 'Gemini 桌寵' });
    }
    return list;
  }

  function getPlayableActions() {
    const ui = getUiState();
    const preferred = ['wave', 'celebrate', 'stretch', 'look'];
    const discovered = [];
    if (ui && Array.isArray(ui.characterActions)) {
      for (const id of ui.characterActions) {
        if (typeof id === 'string' && id && !STATUS_ONLY_ACTIONS.has(id) && !discovered.includes(id)) {
          discovered.push(id);
        }
      }
    } else if (ui && ui.characterActions && typeof ui.characterActions === 'object') {
      for (const id of Object.keys(ui.characterActions)) {
        if (id && !STATUS_ONLY_ACTIONS.has(id) && !discovered.includes(id)) {
          discovered.push(id);
        }
      }
    }
    if (discovered.length === 0) {
      return ['wave', 'celebrate', 'stretch'];
    }
    const ordered = preferred.filter((id) => discovered.includes(id));
    for (const id of discovered) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered.length > 0 ? ordered : ['wave', 'celebrate', 'stretch'];
  }

  function isHostRunning() {
    return Boolean(!state.offline && state.hostState && state.hostState.running && !state.hostState.restarting);
  }

  function isHostRestarting() {
    return Boolean((!state.offline && state.hostState && state.hostState.restarting) || state.busyHotAction);
  }

  // ---------- CDP Binding RPC ----------
  window[REPLY_FN_NAME] = (reqId, payload) => {
    if (state.disposed) return;
    const key = String(reqId || '');
    const entry = state.pendingReqs.get(key);
    if (!entry) return;
    state.pendingReqs.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(payload);
  };

  function callBridge(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve) => {
      if (state.disposed) {
        resolve({ ok: false, error: '設定頁已卸載' });
        return;
      }
      const binding = window[BINDING_NAME];
      if (typeof binding !== 'function') {
        resolve({ ok: false, unreachable: true, error: '尚未連線至 Gemini 桌寵 CDP 橋接器' });
        return;
      }
      state.reqSeq += 1;
      const reqId = `gp-${Date.now()}-${state.reqSeq}`;
      const timer = setTimeout(() => {
        state.pendingReqs.delete(reqId);
        resolve({ ok: false, unreachable: true, error: '橋接請求逾時，請稍後再試' });
      }, timeoutMs);
      state.pendingReqs.set(reqId, { resolve, timer });
      try {
        binding(JSON.stringify({ reqId, method, params }));
      } catch (err) {
        clearTimeout(timer);
        state.pendingReqs.delete(reqId);
        resolve({ ok: false, error: err && err.message ? String(err.message) : String(err) });
      }
    });
  }

  function showToast(text, kind = 'ok', durationMs = 2400) {
    state.toast = { text: String(text || ''), kind };
    if (state.toastTimer) clearTimeout(state.toastTimer);
    updateHeaderFeedback();
    state.toastTimer = setTimeout(() => {
      state.toastTimer = null;
      state.toast = null;
      updateHeaderFeedback();
    }, durationMs);
  }

  // ---------- Scoped Styles (Codex Pets & Settings Design Language + iOS 26 Liquid Glass Selection Lens) ----------
  const MODAL_CSS = `
#${NAV_WRAP_ID},
#${PANE_ID} {
  --gp-lens-bg: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.82), rgba(255, 255, 255, 0.38) 58%, rgba(255, 255, 255, 0.22) 100%);
  --gp-lens-bg-active: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.92), rgba(235, 228, 255, 0.48) 58%, rgba(255, 255, 255, 0.28) 100%);
  --gp-lens-shadow: 0 0 0 0.75px rgba(255, 255, 255, 0.85), 0 4px 12px rgba(15, 23, 42, 0.12), inset 0 1.5px 2px rgba(255, 255, 255, 0.95), inset 0 -1px 2px rgba(124, 108, 255, 0.16);
  --gp-lens-filament: linear-gradient(90deg, transparent 10%, rgba(255, 255, 255, 0.96) 50%, transparent 90%);
  --gp-lens-ease: cubic-bezier(0.22, 1.28, 0.36, 1);
}
@media (prefers-color-scheme: dark) {
  html:not(.light):not([data-ag-theme-mode="light"]):not([data-theme="light"]) :is(#${NAV_WRAP_ID}, #${PANE_ID}) {
    --gp-lens-bg: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.34), rgba(210, 196, 255, 0.10) 56%, rgba(255, 255, 255, 0.04) 100%);
    --gp-lens-bg-active: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.42), rgba(210, 196, 255, 0.16) 56%, rgba(255, 255, 255, 0.08) 100%);
    --gp-lens-shadow: 0 0 0 0.75px rgba(255, 255, 255, 0.34), 0 4px 14px rgba(0, 0, 0, 0.34), inset 0 1.5px 2px rgba(255, 255, 255, 0.48), inset 0 -1px 2px rgba(196, 181, 253, 0.24);
    --gp-lens-filament: linear-gradient(90deg, transparent 10%, rgba(255, 255, 255, 0.82) 50%, transparent 90%);
  }
}
:is(html.dark, html[data-ag-theme-mode="dark"], html[data-theme="dark"], body.dark, body.theme-dark, body[data-agy-theme].dark) :is(#${NAV_WRAP_ID}, #${PANE_ID}) {
  --gp-lens-bg: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.34), rgba(210, 196, 255, 0.10) 56%, rgba(255, 255, 255, 0.04) 100%);
  --gp-lens-bg-active: radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.42), rgba(210, 196, 255, 0.16) 56%, rgba(255, 255, 255, 0.08) 100%);
  --gp-lens-shadow: 0 0 0 0.75px rgba(255, 255, 255, 0.34), 0 4px 14px rgba(0, 0, 0, 0.34), inset 0 1.5px 2px rgba(255, 255, 255, 0.48), inset 0 -1px 2px rgba(196, 181, 253, 0.24);
  --gp-lens-filament: linear-gradient(90deg, transparent 10%, rgba(255, 255, 255, 0.82) 50%, transparent 90%);
}
#${DIVIDER_ID} {
  margin: 6px 16px 6px 16px;
  border-top: 1px solid var(--sidebar-border, var(--border, rgba(128, 128, 128, 0.14)));
}
#${NAV_WRAP_ID} {
  margin: 0 8px;
}
#${NAV_BTN_ID} {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--foreground, inherit);
  font-family: inherit;
  font-size: 14px;
  line-height: 20px;
  font-weight: 400;
  text-align: left;
  cursor: pointer;
  outline: none;
  user-select: none;
  transition: transform 200ms var(--gp-lens-ease), background 180ms ease, box-shadow 180ms ease, color 140ms ease;
}
#${NAV_BTN_ID}::before {
  content: "";
  position: absolute;
  top: 0;
  left: 12%;
  right: 12%;
  height: 1px;
  background: var(--gp-lens-filament);
  opacity: 0;
  pointer-events: none;
  transition: opacity 160ms ease;
}
#${NAV_BTN_ID}:hover {
  background: var(--gp-lens-bg) !important;
  backdrop-filter: blur(12px) saturate(1.4);
  -webkit-backdrop-filter: blur(12px) saturate(1.4);
  box-shadow: var(--gp-lens-shadow) !important;
  transform: scale(1.02);
}
#${NAV_BTN_ID}:hover::before {
  opacity: 1;
}
#${NAV_BTN_ID}:active {
  background: var(--gp-lens-bg-active) !important;
  transform: scale(0.97);
}
#${NAV_BTN_ID}:focus-visible {
  outline: 2px solid var(--primary, #2563eb);
  outline-offset: -2px;
}
#${NAV_BTN_ID} .gp-nav-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
#${NAV_BTN_ID} .gp-nav-avatar-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 0 1px rgba(139, 92, 246, 0.42);
  background: rgba(139, 92, 246, 0.12);
}
#${NAV_BTN_ID} .gp-nav-avatar {
  display: block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: cover;
}
#${NAV_BTN_ID} .gp-nav-icon {
  flex-shrink: 0;
  opacity: 0.9;
}
#${NAV_BTN_ID} .gp-nav-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--muted-foreground, #71717a);
  border: 1.5px solid var(--sidebar, var(--background, #181818));
  transition: background-color 150ms ease;
}
#${NAV_BTN_ID} .gp-nav-dot[data-status="running"] {
  background: var(--success, #10b981);
}
#${NAV_BTN_ID} .gp-nav-dot[data-status="restarting"] {
  background: var(--warning, #d97706);
}
#${NAV_BTN_ID} .gp-nav-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${NAV_BTN_ID} .gp-nav-ver {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 11px;
  color: var(--muted-foreground, #71717a);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
[${ATTR_OPEN}="1"] #${NAV_BTN_ID} {
  background: var(--gp-lens-bg) !important;
  backdrop-filter: blur(14px) saturate(1.45);
  -webkit-backdrop-filter: blur(14px) saturate(1.45);
  box-shadow: var(--gp-lens-shadow) !important;
  color: var(--foreground, inherit) !important;
  font-weight: 500 !important;
}
[${ATTR_OPEN}="1"] #${NAV_BTN_ID}::before {
  opacity: 1;
}
[${ATTR_OPEN}="1"] [data-testid="settings-sidebar"] button:not(#${NAV_BTN_ID}):not(:hover) {
  background-color: transparent !important;
  font-weight: 400 !important;
}
[${ATTR_OPEN}="1"] [${ATTR_RIGHT}="1"] > :not(#${PANE_ID}):not(button):not([data-testid*="close"]) {
  display: none !important;
}
#${PANE_ID} {
  display: none;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  overflow-y: auto;
  padding: 32px 28px 72px 28px;
  background: transparent;
  color: var(--foreground, inherit);
  font-family: var(--font-sans, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft JhengHei UI", sans-serif);
  font-size: 13.5px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
[${ATTR_OPEN}="1"] #${PANE_ID} {
  display: block;
}
#${PANE_ID} *, #${PANE_ID} *::before, #${PANE_ID} *::after {
  box-sizing: border-box;
}
#${PANE_ID} .gp-wrap {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
}
#${PANE_ID} .gp-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}
#${PANE_ID} .gp-page-head-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
#${PANE_ID} .gp-page-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-hero-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
  padding: 20px 22px;
  border-radius: 20px;
  background: var(--card, var(--muted, rgba(128, 128, 128, 0.04)));
  border: 1px solid var(--card-border, var(--border, rgba(128, 128, 128, 0.14)));
  margin-bottom: 24px;
}
#${PANE_ID} .gp-hero-identity {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
  flex: 1 1 280px;
}
#${PANE_ID} .gp-hero-avatar-wrap {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 30% 25%, rgba(167, 139, 250, 0.28), rgba(109, 40, 217, 0.12));
  box-shadow: 0 0 0 2px rgba(139, 92, 246, 0.34), 0 6px 20px rgba(109, 40, 217, 0.16);
}
#${PANE_ID} .gp-hero-avatar {
  display: block;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  object-fit: cover;
}
#${PANE_ID} .gp-hero-dot {
  position: absolute;
  right: 1px;
  bottom: 1px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--muted-foreground, #71717a);
  border: 2px solid var(--card, var(--background, #181818));
}
#${PANE_ID} .gp-hero-dot[data-status="running"] {
  background: var(--success, #10b981);
}
#${PANE_ID} .gp-hero-dot[data-status="restarting"] {
  background: var(--warning, #d97706);
}
#${PANE_ID} .gp-hero-meta {
  min-width: 0;
  flex: 1 1 auto;
}
#${PANE_ID} .gp-hero-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#${PANE_ID} .gp-hero-name {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-hero-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 5px;
  font-size: 12px;
  color: var(--muted-foreground, #71717a);
}
#${PANE_ID} .gp-hero-sep {
  opacity: 0.45;
}
#${PANE_ID} .gp-hero-mono {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
#${PANE_ID} .gp-hero-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
#${PANE_ID} .gp-section {
  margin-bottom: 28px;
}
#${PANE_ID} .gp-section:last-child {
  margin-bottom: 0;
}
#${PANE_ID} .gp-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 0 2px 10px 2px;
}
#${PANE_ID} .gp-section-title {
  margin: 0;
  font-size: 14.5px;
  line-height: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-section-hint {
  font-size: 12px;
  color: var(--muted-foreground, #71717a);
}
#${PANE_ID} .gp-card {
  background: var(--card, var(--muted, rgba(128, 128, 128, 0.035)));
  border: 1px solid var(--card-border, var(--border, rgba(128, 128, 128, 0.14)));
  border-radius: 16px;
  overflow: hidden;
}
#${PANE_ID} .gp-row,
#${PANE_ID} .gp-col {
  position: relative;
  padding: 13px 16px;
}
#${PANE_ID} .gp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
#${PANE_ID} .gp-col {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
#${PANE_ID} .gp-card > .gp-row + .gp-row::before,
#${PANE_ID} .gp-card > .gp-row + .gp-col::before,
#${PANE_ID} .gp-card > .gp-col + .gp-row::before,
#${PANE_ID} .gp-card > .gp-col + .gp-col::before {
  content: "";
  position: absolute;
  top: 0;
  left: 16px;
  right: 16px;
  height: 1px;
  background: var(--border, rgba(128, 128, 128, 0.11));
}
#${PANE_ID} .gp-meta {
  min-width: 0;
  flex: 1 1 auto;
}
#${PANE_ID} .gp-lbl {
  display: block;
  font-size: 13.5px;
  line-height: 19px;
  font-weight: 500;
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-desc {
  display: block;
  font-size: 12px;
  line-height: 17px;
  color: var(--muted-foreground, #71717a);
  margin-top: 2px;
}
#${PANE_ID} .gp-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 500;
  background: var(--secondary, rgba(128, 128, 128, 0.12));
  color: var(--foreground, inherit);
  font-variant-numeric: tabular-nums;
}
#${PANE_ID} .gp-pill-ok {
  background: rgba(16, 185, 129, 0.13);
  color: var(--success, #10b981);
}
#${PANE_ID} .gp-pill-warn {
  background: rgba(217, 119, 6, 0.14);
  color: var(--warning, #d97706);
}
#${PANE_ID} .gp-pill-err {
  background: rgba(220, 38, 38, 0.13);
  color: var(--error, #dc2626);
}
#${PANE_ID} .gp-pill-muted {
  background: var(--secondary, rgba(128, 128, 128, 0.12));
  color: var(--muted-foreground, #71717a);
}
#${PANE_ID} .gp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
#${PANE_ID} .gp-banner {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 15px;
  border-radius: 14px;
  margin-bottom: 18px;
  font-size: 12.5px;
  border: 1px solid var(--border, rgba(128, 128, 128, 0.16));
  background: var(--card, var(--muted, rgba(128, 128, 128, 0.05)));
}
#${PANE_ID} .gp-banner-ok {
  border-color: rgba(16, 185, 129, 0.28);
  background: rgba(16, 185, 129, 0.09);
}
#${PANE_ID} .gp-banner-warn {
  border-color: rgba(217, 119, 6, 0.30);
  background: rgba(217, 119, 6, 0.09);
}
#${PANE_ID} .gp-banner-err {
  border-color: rgba(220, 38, 38, 0.30);
  background: rgba(220, 38, 38, 0.09);
}
#${PANE_ID} .gp-banner-title {
  font-weight: 600;
  color: var(--foreground, inherit);
  margin-bottom: 2px;
}
#${PANE_ID} .gp-banner-desc {
  font-size: 12px;
  color: var(--muted-foreground, #71717a);
  word-break: break-word;
}
#${PANE_ID} .gp-banner-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
#${PANE_ID} .gp-slider-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
#${PANE_ID} .gp-slider-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
#${PANE_ID} .gp-output {
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--foreground, inherit);
}
/* Codex signature ultra-thin 2px slider track + 18px pure white circular thumb */
#${PANE_ID} .gp-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 22px;
  margin: 0;
  background: transparent;
  outline: none;
  cursor: pointer;
}
#${PANE_ID} .gp-range:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
#${PANE_ID} .gp-range::-webkit-slider-runnable-track {
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--primary, #2563eb) 0%,
    var(--primary, #2563eb) var(--gp-pct, 50%),
    var(--border, rgba(128, 128, 128, 0.28)) var(--gp-pct, 50%),
    var(--border, rgba(128, 128, 128, 0.28)) 100%
  );
}
#${PANE_ID} .gp-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  margin-top: -8px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.16);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.24), 0 0 0 0.5px rgba(0, 0, 0, 0.06);
  transition: transform 110ms ease, box-shadow 110ms ease;
}
#${PANE_ID} .gp-range:hover:not(:disabled)::-webkit-slider-thumb {
  transform: scale(1.06);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
}
#${PANE_ID} .gp-range:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.26), 0 1px 3px rgba(0, 0, 0, 0.24);
}
#${PANE_ID} .gp-slider-ticks {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--muted-foreground, #71717a);
  margin-top: -2px;
}
#${PANE_ID} .gp-stepper {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
#${PANE_ID} .gp-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  flex-shrink: 0;
}
#${PANE_ID} .gp-switch input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
}
#${PANE_ID} .gp-track {
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.30);
  position: relative;
  transition: background-color 140ms ease;
}
#${PANE_ID} .gp-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
  transition: transform 140ms ease;
}
#${PANE_ID} .gp-switch input:checked + .gp-track {
  background: var(--primary, #2563eb);
}
#${PANE_ID} .gp-switch input:checked + .gp-track::after {
  transform: translateX(16px);
}
#${PANE_ID} .gp-switch input:disabled + .gp-track {
  opacity: 0.42;
  cursor: not-allowed;
}
#${PANE_ID} .gp-select {
  appearance: none;
  -webkit-appearance: none;
  height: 30px;
  min-width: 164px;
  max-width: 240px;
  padding: 0 28px 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(128, 128, 128, 0.20));
  background-color: var(--background, transparent);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%23888888' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 9px center;
  color: var(--foreground, inherit);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}
#${PANE_ID} .gp-select:hover:not(:disabled),
#${PANE_ID} .gp-select:focus {
  border-color: transparent;
  background-image:
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none' stroke='%23888888' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5'/%3E%3C/svg%3E"),
    var(--gp-lens-bg);
  background-repeat: no-repeat, no-repeat;
  background-position: right 9px center, 0 0;
  box-shadow: var(--gp-lens-shadow);
}
#${PANE_ID} .gp-select:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
#${PANE_ID} .gp-select option {
  background: var(--card, var(--background, #181818));
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-input {
  height: 32px;
  width: 100%;
  min-width: 0;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(128, 128, 128, 0.20));
  background: var(--background, transparent);
  color: var(--foreground, inherit);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  outline: none;
  transition: border-color 120ms ease;
}
#${PANE_ID} .gp-input:focus {
  border-color: var(--primary, #2563eb);
}
#${PANE_ID} .gp-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
#${PANE_ID} .gp-btn {
  position: relative;
  overflow: hidden;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 29px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid var(--border, rgba(128, 128, 128, 0.20));
  background: var(--secondary, rgba(128, 128, 128, 0.08));
  color: var(--foreground, inherit);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: transform 200ms var(--gp-lens-ease), background 170ms ease, box-shadow 170ms ease, border-color 170ms ease, opacity 120ms ease;
}
#${PANE_ID} .gp-btn::before {
  content: "";
  position: absolute;
  top: 0;
  left: 12%;
  right: 12%;
  height: 1px;
  background: var(--gp-lens-filament);
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms ease;
}
#${PANE_ID} .gp-btn:hover:not(:disabled),
#${PANE_ID} .gp-btn[data-gp-active="1"]:not(:disabled) {
  background: var(--gp-lens-bg);
  border-color: transparent;
  backdrop-filter: blur(12px) saturate(1.45);
  -webkit-backdrop-filter: blur(12px) saturate(1.45);
  box-shadow: var(--gp-lens-shadow);
  transform: scale(1.05);
}
#${PANE_ID} .gp-btn:hover:not(:disabled)::before,
#${PANE_ID} .gp-btn[data-gp-active="1"]:not(:disabled)::before {
  opacity: 1;
}
#${PANE_ID} .gp-btn:active:not(:disabled) {
  background: var(--gp-lens-bg-active);
  transform: scale(0.95);
}
#${PANE_ID} .gp-btn:disabled {
  opacity: 0.44;
  cursor: not-allowed;
}
#${PANE_ID} .gp-btn-sm {
  height: 26px;
  padding: 0 9px;
  font-size: 11.5px;
  border-radius: 8px;
}
#${PANE_ID} .gp-btn-pill {
  border-radius: 999px;
  height: 27px;
  padding: 0 12px;
  font-size: 12px;
}
#${PANE_ID} .gp-preset-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
#${PANE_ID} .gp-preset-btn {
  height: auto;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 999px;
  flex-direction: column;
  gap: 1px;
  line-height: 1.25;
}
#${PANE_ID} .gp-preset-name {
  font-size: 12px;
  font-weight: 550;
}
#${PANE_ID} .gp-preset-pct {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}
@media (max-width: 600px) {
  #${PANE_ID} .gp-preset-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
#${PANE_ID} .gp-btn-primary {
  background: linear-gradient(180deg, color-mix(in srgb, var(--primary, #2563eb) 92%, #ffffff 16%) 0%, var(--primary, #2563eb) 100%);
  border-color: transparent;
  color: var(--primary-foreground, #ffffff);
  box-shadow: 0 0 0 0.75px rgba(255, 255, 255, 0.28), 0 3px 10px rgba(37, 99, 235, 0.26), inset 0 1.5px 2px rgba(255, 255, 255, 0.42), inset 0 -1px 2px rgba(15, 23, 42, 0.20);
}
#${PANE_ID} .gp-btn-primary::before {
  opacity: 0.72;
}
#${PANE_ID} .gp-btn-primary:hover:not(:disabled) {
  background:
    radial-gradient(ellipse 88% 58% at 50% 8%, rgba(255, 255, 255, 0.36), rgba(255, 255, 255, 0.04) 62%, transparent 100%),
    var(--primary, #2563eb);
  border-color: transparent;
  box-shadow: 0 0 0 0.75px rgba(255, 255, 255, 0.48), 0 5px 16px rgba(37, 99, 235, 0.34), inset 0 1.5px 2px rgba(255, 255, 255, 0.62), inset 0 -1px 2px rgba(196, 181, 253, 0.28);
  transform: scale(1.05);
}
#${PANE_ID} .gp-btn-primary:active:not(:disabled) {
  transform: scale(0.95);
}
#${PANE_ID} .gp-btn-warn {
  border-color: rgba(217, 119, 6, 0.34);
  background: rgba(217, 119, 6, 0.13);
  color: var(--warning, #d97706);
}
#${PANE_ID} .gp-action-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
#${PANE_ID} .gp-service-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
#${PANE_ID} .gp-service-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 10px;
  background: var(--background, rgba(128, 128, 128, 0.04));
  border: 1px solid var(--border, rgba(128, 128, 128, 0.11));
  font-size: 12px;
}
#${PANE_ID} .gp-kv-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
#${PANE_ID} .gp-kv {
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--background, rgba(128, 128, 128, 0.04));
  border: 1px solid var(--border, rgba(128, 128, 128, 0.11));
  min-width: 0;
}
#${PANE_ID} .gp-kv-full {
  grid-column: 1 / -1;
}
#${PANE_ID} .gp-kv-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
}
#${PANE_ID} .gp-kv-label {
  font-size: 11px;
  color: var(--muted-foreground, #71717a);
  margin-bottom: 2px;
}
#${PANE_ID} .gp-kv-top .gp-kv-label {
  margin-bottom: 0;
}
#${PANE_ID} .gp-kv-val {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  color: var(--foreground, inherit);
  word-break: break-all;
  user-select: text;
}
#${PANE_ID} .gp-kv-val-sans {
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--foreground, inherit);
}
#${PANE_ID} .gp-diff-box {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--background, rgba(128, 128, 128, 0.04));
  border: 1px solid var(--border, rgba(128, 128, 128, 0.12));
  font-size: 12px;
}
#${PANE_ID} .gp-diff-list {
  margin: 8px 0 0;
  padding-left: 16px;
  max-height: 140px;
  overflow-y: auto;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 11.5px;
  color: var(--muted-foreground, #71717a);
}
#${PANE_ID} .gp-diff-list li {
  margin: 2px 0;
  word-break: break-all;
}
#${PANE_ID} .gp-hot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#${PANE_ID} .gp-toast {
  font-size: 11.5px;
  font-weight: 500;
  padding: 2px 9px;
  border-radius: 999px;
}
#${PANE_ID} .gp-toast-ok {
  background: rgba(16, 185, 129, 0.13);
  color: var(--success, #10b981);
}
#${PANE_ID} .gp-toast-err {
  background: rgba(220, 38, 38, 0.13);
  color: var(--error, #dc2626);
}
#${PANE_ID} .gp-toast-info {
  background: var(--secondary, rgba(128, 128, 128, 0.14));
  color: var(--foreground, inherit);
}
@keyframes gp-spin {
  to { transform: rotate(360deg); }
}
#${PANE_ID} .gp-spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: gp-spin 0.75s linear infinite;
}
@media (max-width: 720px) {
  #${PANE_ID} .gp-kv-grid,
  #${PANE_ID} .gp-service-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 520px) {
  #${PANE_ID} .gp-kv-grid,
  #${PANE_ID} .gp-service-grid {
    grid-template-columns: 1fr;
  }
}
`;

  function ensureStyle() {
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = MODAL_CSS;
      (document.head || document.documentElement).appendChild(styleEl);
    }
  }

  function createSparkSvg(size = 14) {
    return (
      `<svg class="gp-nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      '<path d="M12 2.5L14.4 9.6L21.5 12L14.4 14.4L12 21.5L9.6 14.4L2.5 12L9.6 9.6L12 2.5Z"></path>' +
      '</svg>'
    );
  }

  function renderNavAvatarInner(avatarUri) {
    if (avatarUri) {
      return `<img class="gp-nav-avatar" src="${escHtml(avatarUri)}" alt="" width="18" height="18" draggable="false">`;
    }
    return createSparkSvg(13);
  }

  function renderHeroAvatarInner(avatarUri) {
    if (avatarUri) {
      return `<img class="gp-hero-avatar" src="${escHtml(avatarUri)}" alt="Gemini 桌寵" width="56" height="56" draggable="false">`;
    }
    return createSparkSvg(26);
  }

  function updateNavStatusIndicator() {
    const btn = document.getElementById(NAV_BTN_ID);
    if (!btn) return;
    const avatarUri = getAvatarDataUri();
    const avatarWrap = btn.querySelector('.gp-nav-avatar-wrap');
    if (avatarWrap && avatarUri && state.lastNavAvatarUri !== avatarUri) {
      state.lastNavAvatarUri = avatarUri;
      const dot = avatarWrap.querySelector('.gp-nav-dot');
      const prevStatus = dot ? dot.getAttribute('data-status') || 'stopped' : 'stopped';
      avatarWrap.innerHTML =
        renderNavAvatarInner(avatarUri) +
        `<span class="gp-nav-dot" data-status="${escHtml(prevStatus)}"></span>`;
    }
    const dot = btn.querySelector('.gp-nav-dot');
    const verEl = btn.querySelector('.gp-nav-ver');
    const restarting = isHostRestarting();
    const running = isHostRunning();
    if (dot) {
      dot.setAttribute('data-status', restarting ? 'restarting' : running ? 'running' : 'stopped');
      dot.setAttribute('aria-label', restarting ? '背景熱重啟中' : running ? '運行中' : state.offline ? '離線' : '未啟動');
    }
    if (verEl) {
      const version = (state.hostState && state.hostState.version) || meta.version || '';
      verEl.textContent = version ? `v${version}` : '';
    }
  }

  function updateHeaderFeedback() {
    const slot = document.getElementById('gp-toast-slot');
    if (!slot) return;
    if (!state.toast || !state.toast.text) {
      slot.innerHTML = '';
      return;
    }
    const cls =
      state.toast.kind === 'err'
        ? 'gp-toast gp-toast-err'
        : state.toast.kind === 'info'
          ? 'gp-toast gp-toast-info'
          : 'gp-toast gp-toast-ok';
    slot.innerHTML = `<span class="${cls}" role="status">${escHtml(state.toast.text)}</span>`;
  }

  // ---------- Remote Actions ----------
  function updateRefreshButton() {
    const pane = document.getElementById(PANE_ID);
    const btn = pane && pane.querySelector('[data-gp-act="refresh"]');
    if (btn) btn.disabled = state.loading;
  }

  function trackReachability(res) {
    if (!res || !res.unreachable) {
      state.unreachableCount = 0;
      const recovered = state.offline;
      state.offline = false;
      return recovered;
    }
    // A hot action restarts the host side on purpose, so missed replies meanwhile are expected.
    if (state.busyHotAction) return false;
    state.unreachableCount += 1;
    if (state.offline || state.unreachableCount < OFFLINE_AFTER_FAILURES) return false;
    state.offline = true;
    return true;
  }

  async function loadState({ silent = false } = {}) {
    if (state.disposed) return false;
    if (!silent) {
      state.loading = true;
      updateRefreshButton();
    }
    const res = await callBridge('getState', {}, 8000);
    if (!silent) {
      state.loading = false;
      updateRefreshButton();
    }
    if (state.disposed) return false;
    const reachabilityChanged = trackReachability(res);
    if (res && typeof res === 'object' && res.ok) {
      state.hostState = res;
      if (!state.sourceDirDirty && typeof res.sourceDir === 'string') {
        state.sourceDirDraft = res.sourceDir;
      }
      updateNavStatusIndicator();
      if (state.tabOpen && !isEditingSensitiveControl()) {
        renderPane();
      }
      return true;
    }
    if (reachabilityChanged) updateNavStatusIndicator();
    if (!silent) showToast((res && res.error) || '讀取狀態失敗', 'err', 3500);
    if (state.tabOpen && (!silent || !isEditingSensitiveControl())) renderPane();
    return false;
  }

  function isEditingSensitiveControl() {
    if (state.draggingField) return true;
    if (Date.now() < state.selectHoldUntil) return true;
    for (const slot of state.sliderThrottle.values()) {
      if (slot.inFlight || slot.pendingPatch) return true;
    }
    const active = document.activeElement;
    if (active && active.id === 'gp-source-dir-input') return true;
    // Replacing a focused select closes its dropdown. It keeps the focus after closing, hence the time limit.
    if (active && active.tagName === 'SELECT' && active.closest(`#${PANE_ID}`)) {
      if (state.focusedSelect !== active) {
        state.focusedSelect = active;
        state.focusedSelectUntil = Date.now() + SELECT_HOLD_MS;
      }
      return Date.now() < state.focusedSelectUntil;
    }
    return false;
  }

  async function commitConfigure(patch, { silentToast = false, rerender = true, fromSlider = false } = {}) {
    const presetSpec = typeof patch.glassPreset === 'string' ? findGlassPresetById(patch.glassPreset) : null;
    if (state.hostState && typeof state.hostState === 'object') {
      if (presetSpec) {
        state.hostState.glassPreset = presetSpec.id;
      } else if (typeof patch.glassTransparency === 'number') {
        state.hostState.glassPreset = inferGlassPreset(patch.glassTransparency);
      }
      if (state.hostState.uiState && typeof state.hostState.uiState === 'object') {
        const ui = state.hostState.uiState;
        if (presetSpec) {
          ui.glassPreset = presetSpec.id;
          ui.glassTransparency = presetSpec.transparency;
        }
        if (typeof patch.glassTransparency === 'number') {
          const nextGlass = clampGlass(patch.glassTransparency);
          ui.glassTransparency = nextGlass;
          if (!presetSpec) {
            ui.glassPreset = inferGlassPreset(nextGlass);
          }
        }
        if (ui.settings && typeof ui.settings === 'object') {
          for (const [k, v] of Object.entries(patch)) {
            if (k !== 'glassTransparency' && k !== 'glassPreset') {
              ui.settings[k] = v;
            }
          }
          if (typeof patch.mini === 'boolean') ui.compactBar = patch.mini;
        }
      }
    }
    if (rerender && state.tabOpen && !state.draggingField) {
      renderPane();
    }
    const slot = fromSlider ? null : sliderSlotForPatch(patch);
    if (!fromSlider) for (const other of state.sliderThrottle.values()) other.sentKey = '';
    const res = await (slot ? sendInSliderTurn(slot, patch) : callBridge('configure', patch, 8000));
    if (state.disposed || !res) return res;
    if (res && res.ok) {
      if (!silentToast) showToast('已套用設定', 'ok', 1800);
      if (rerender && !state.draggingField && !(slot && (slot.inFlight || slot.pendingPatch))) {
        void loadState({ silent: true });
      }
    } else {
      showToast((res && res.error) || '設定套用失敗', 'err', 3200);
      void loadState({ silent: true });
    }
    return res;
  }

  function sliderSlotForPatch(patch) {
    if ('glassTransparency' in patch || 'glassPreset' in patch) return getSliderSlot('glass');
    return 'size' in patch ? getSliderSlot('scale') : null;
  }

  // A preset, reset or stepper click replaces any unsent slider value, waits its turn in the slot and holds back later
  // slider values until it settles. Of several waiting clicks only the last is sent; the skipped ones resolve to null.
  async function sendInSliderTurn(slot, patch) {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    slot.pendingPatch = null;
    slot.announce = false;
    const previous = slot.inFlight;
    const seq = ++slot.commitSeq;
    const turn = (async () => {
      if (previous) await previous;
      return state.disposed || seq !== slot.commitSeq ? null : callBridge('configure', patch, 8000);
    })();
    slot.inFlight = turn;
    const res = await turn;
    if (slot.inFlight === turn) {
      slot.inFlight = null;
      pumpSliderSlot(slot);
    }
    return res;
  }

  async function sendSliderSlot(slot) {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    const patch = slot.pendingPatch;
    slot.pendingPatch = null;
    slot.urgent = false;
    slot.sentKey = JSON.stringify(patch);
    slot.ackedQuietly = false;
    slot.lastSentAt = Date.now();
    const turn = commitConfigure(patch, { silentToast: true, rerender: false, fromSlider: true });
    slot.inFlight = turn;
    const res = await turn;
    if (state.disposed || slot.inFlight !== turn) return;
    slot.inFlight = null;
    if (!res || !res.ok) {
      slot.sentKey = '';
      if (!slot.pendingPatch) slot.announce = false;
    } else if (!slot.pendingPatch) {
      if (slot.announce) showToast('已套用設定', 'ok', 1800);
      else slot.ackedQuietly = true;
      slot.announce = false;
    }
    slot.ackedAt = Date.now();
    pumpSliderSlot(slot);
  }

  // At most one configure per slider is outstanding: the host applies queued commands in no guaranteed order.
  function pumpSliderSlot(slot) {
    if (state.disposed || slot.inFlight || !slot.pendingPatch) return;
    const elapsed = Date.now() - slot.lastSentAt;
    if (slot.urgent || elapsed >= SLIDER_THROTTLE_MS) {
      void sendSliderSlot(slot);
    } else if (!slot.timer) {
      slot.timer = setTimeout(() => {
        slot.timer = null;
        pumpSliderSlot(slot);
      }, Math.max(16, SLIDER_THROTTLE_MS - elapsed));
    }
  }

  function getSliderSlot(key) {
    let slot = state.sliderThrottle.get(key);
    if (!slot) {
      slot = {
        lastSentAt: 0,
        timer: null,
        pendingPatch: null,
        inFlight: null,
        urgent: false,
        sentKey: '',
        announce: false,
        ackedAt: 0,
        ackedQuietly: false,
        commitSeq: 0,
      };
      state.sliderThrottle.set(key, slot);
    }
    return slot;
  }

  function scheduleThrottledConfigure(key, patch, immediate = false) {
    const slot = getSliderSlot(key);
    // pointerup and change both report the released value; the window stays short because the pet can change it on its own.
    const recentlySent = slot.inFlight || Date.now() - slot.ackedAt < SLIDER_REPEAT_MS;
    if (recentlySent && JSON.stringify(patch) === slot.sentKey) {
      slot.pendingPatch = null;
      if (immediate && slot.inFlight) {
        slot.announce = true;
      } else if (immediate && slot.ackedQuietly) {
        slot.ackedQuietly = false;
        showToast('已套用設定', 'ok', 1800);
      }
      return;
    }
    slot.pendingPatch = patch;
    slot.urgent = immediate;
    slot.announce = immediate;
    pumpSliderSlot(slot);
  }

  async function runPetCommand(op, payload, successMsg) {
    const timeoutMs = op === 'export-diagnostics' ? 35000 : 8000;
    const res = await callBridge('command', { op, payload }, timeoutMs);
    if (state.disposed) return;
    if (res && res.ok) {
      if (successMsg) showToast(successMsg, 'ok', 2000);
      void loadState({ silent: true });
    } else {
      showToast((res && res.error) || `指令失敗 (${op})`, 'err', 3200);
    }
  }

  async function saveSourceDir() {
    const input = document.getElementById('gp-source-dir-input');
    const dir = input ? input.value.trim() : state.sourceDirDraft.trim();
    if (!dir) {
      showToast('請輸入來源更新目錄路徑', 'err', 2600);
      return;
    }
    state.savingSourceDir = true;
    renderPane();
    showToast('請在桌寵的視窗確認來源目錄', 'info', 6000);
    const res = await callBridge('setSourceDir', { sourceDir: dir }, SOURCE_DIR_TIMEOUT_MS);
    state.savingSourceDir = false;
    if (state.disposed) return;
    if (res && res.ok) {
      state.sourceDirDraft = res.sourceDir || dir;
      state.sourceDirDirty = false;
      if (state.hostState) state.hostState.sourceDir = state.sourceDirDraft;
      showToast('已儲存來源更新目錄', 'ok', 2200);
    } else {
      showToast((res && res.error) || '儲存來源目錄失敗', 'err', 3200);
    }
    renderPane();
  }

  async function runCheckUpdate() {
    if (state.checkingUpdate || state.busyHotAction) return;
    const dir = state.sourceDirDraft.trim() || (state.hostState && state.hostState.sourceDir) || '';
    state.checkingUpdate = true;
    state.pendingForcePrompt = null;
    renderPane();
    const res = await callBridge('checkUpdate', dir ? { sourceDir: dir } : {}, 15000);
    state.checkingUpdate = false;
    if (state.disposed) return;
    state.checkResult = res && typeof res === 'object' ? res : { ok: false, error: '檢查更新失敗' };
    if (state.checkResult.ok) {
      showToast(
        state.checkResult.hasChanges
          ? `發現 ${Array.isArray(state.checkResult.changedFiles) ? state.checkResult.changedFiles.length : 0} 個變更檔案`
          : '已是最新版本',
        'ok',
        2600
      );
    } else {
      showToast(state.checkResult.error || '檢查更新失敗', 'err', 3500);
    }
    renderPane();
  }

  async function runHotAction(action, { force = false } = {}) {
    if (state.busyHotAction) return;
    const dir = state.sourceDirDraft.trim() || (state.hostState && state.hostState.sourceDir) || '';
    state.busyHotAction = action;
    state.pendingForcePrompt = null;
    state.hotNotice = null;
    updateNavStatusIndicator();
    renderPane();

    // The bridge only updates from the saved directory, so an unsaved draft is stored first.
    if (action === 'hotUpdate' && dir && dir !== ((state.hostState && state.hostState.sourceDir) || '')) {
      showToast('請在桌寵的視窗確認來源目錄', 'info', 6000);
      const saved = await callBridge('setSourceDir', { sourceDir: dir }, SOURCE_DIR_TIMEOUT_MS);
      if (state.disposed) return;
      if (!saved || !saved.ok) {
        state.busyHotAction = '';
        state.hotNotice = { kind: 'err', title: '操作未完成', detail: (saved && saved.error) || '儲存來源目錄失敗' };
        showToast(state.hotNotice.detail, 'err', 3800);
        updateNavStatusIndicator();
        renderPane();
        return;
      }
      state.sourceDirDraft = saved.sourceDir || dir;
      state.sourceDirDirty = false;
      if (state.hostState) state.hostState.sourceDir = state.sourceDirDraft;
    }

    try {
      window.__gp_pending_hot_action = {
        action,
        fromBootId: (state.hostState && state.hostState.bootId) || meta.bootId || '',
        fromBuildHash: (state.hostState && state.hostState.buildHash) || meta.buildHash || '',
        at: Date.now(),
      };
    } catch {
      // Ignore marker failure
    }

    const res = await callBridge(action, { force }, action === 'hotUpdate' ? HOT_UPDATE_TIMEOUT_MS : HOT_ACTION_TIMEOUT_MS);
    if (state.disposed) return;

    state.busyHotAction = '';
    const formatActionDetail = (r) => {
      const parts = [];
      if (r && r.bootId) parts.push(`Boot ID：${r.bootId}`);
      if (r && r.buildHash) parts.push(`Build Hash：${r.buildHash}`);
      if (r && r.childPid) parts.push(`Electron PID：${r.childPid}`);
      if (r && Array.isArray(r.changedFiles) && r.changedFiles.length > 0) {
        parts.push(`已同步 ${r.changedFiles.length} 個檔案`);
      }
      return parts.join(' · ');
    };

    if (res && res.ok) {
      try {
        delete window.__gp_pending_hot_action;
      } catch {}
      const isAutoRollback = action === 'hotUpdate' && Boolean(res.rolledBack);
      const title = isAutoRollback
        ? '更新啟動異常，已自動回退至上一版'
        : res.noChanges
          ? '已是最新版本，桌寵未重啟'
          : action === 'hotUpdate'
            ? '背景同步並熱更新完成'
            : action === 'rollback'
              ? '已回退至上一版並完成背景熱重啟'
              : '背景熱重啟完成';
      state.hotNotice = {
        kind: isAutoRollback ? 'warn' : 'ok',
        title,
        detail: res.noChanges
          ? '需要重啟時，請使用「背景熱重啟」'
          : [
              res.hostRestartRequired ? '部分更新要重新啟動 Antigravity 後才會生效' : '',
              formatActionDetail(res) || '桌寵與設定頁已在背景重新就緒',
            ].filter(Boolean).join(' · '),
      };
      try {
        window.__gp_last_hot_notice = Object.assign({}, state.hotNotice, { expiresAt: Date.now() + 15000 });
      } catch {}
      if (action === 'hotUpdate' || action === 'rollback') {
        state.checkResult = null;
      }
      showToast(title, isAutoRollback ? 'info' : 'ok', 3500);
      await loadState({ silent: true });
    } else {
      try {
        delete window.__gp_pending_hot_action;
      } catch {}
      const pendingCount = Number(res && res.pendingReceipts) || 0;
      if (pendingCount > 0 && !force) {
        state.pendingForcePrompt = {
          action,
          pendingReceipts: pendingCount,
          message: (res && res.error) || `目前尚有 ${pendingCount} 筆進行中的傳送請求`,
        };
      } else if (action === 'hotUpdate' && res && res.rolledBack) {
        const detailParts = [];
        if (res.error) detailParts.push(res.error);
        const metaStr = formatActionDetail(res);
        if (metaStr) detailParts.push(metaStr);
        state.hotNotice = {
          kind: 'warn',
          title: '新版啟動異常，已自動回退至上一版',
          detail: detailParts.join(' · ') || '已恢復上一版並於背景重啟桌寵',
        };
        try {
          window.__gp_last_hot_notice = Object.assign({}, state.hotNotice, { expiresAt: Date.now() + 15000 });
        } catch {}
        showToast(state.hotNotice.title, 'info', 4000);
        await loadState({ silent: true });
      } else {
        state.hotNotice = {
          kind: 'err',
          title: '操作未完成',
          detail: (res && res.error) || '背景熱重啟／更新過程發生錯誤，請檢查路徑或稍後重試',
        };
        showToast(state.hotNotice.detail, 'err', 3800);
      }
    }
    updateNavStatusIndicator();
    renderPane();
  }

  // ---------- Rendering ----------
  function renderToggleHtml(id, checked, disabled = false) {
    return (
      `<label class="gp-switch">` +
      `<input type="checkbox" id="gp-toggle-${escHtml(id)}" data-gp-toggle="${escHtml(id)}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}>` +
      `<span class="gp-track"></span>` +
      `</label>`
    );
  }

  function captureFocus(pane) {
    const active = document.activeElement;
    if (!active || active === pane || !pane.contains(active)) return null;
    if (active.id) {
      const id = active.id;
      const isText = active.type === 'text';
      const start = isText ? active.selectionStart : null;
      const end = isText ? active.selectionEnd : null;
      return () => {
        const next = document.getElementById(id);
        if (!next) return;
        // The redrawn dropdown is the same one to the user, so a finished choice does not hold redraws again.
        if (state.focusedSelect === active) state.focusedSelect = next;
        next.focus({ preventScroll: true });
        if (isText) next.setSelectionRange(start, end);
      };
    }
    for (const attr of ['data-gp-act', 'data-gp-cmd', 'data-gp-glass-preset', 'data-gp-play-action']) {
      const value = active.getAttribute(attr);
      if (value === null) continue;
      return () => {
        for (const el of pane.querySelectorAll(`[${attr}]`)) {
          if (el.getAttribute(attr) !== value) continue;
          el.focus({ preventScroll: true });
          return;
        }
      };
    }
    return null;
  }

  function renderPane() {
    const pane = document.getElementById(PANE_ID);
    if (!pane || state.disposed) return;

    const prevScroll = state.pendingScrollRestore > 0 ? state.pendingScrollRestore : pane.scrollTop;
    state.pendingScrollRestore = 0;

    const hs = state.hostState || {};
    const ui = getUiState();
    const s = getSettings();
    const glass = getGlassTransparency();
    const glassPreset = getGlassPreset();
    const glassPct = ((glass - MIN_GLASS_TRANSPARENCY) / (MAX_GLASS_TRANSPARENCY - MIN_GLASS_TRANSPARENCY)) * 100;
    const scalePct = sizeToPercent(s.size);
    const scaleSliderVal = clamp(scalePct, MIN_SCALE_PCT, MAX_SCALE_PCT, 100);
    const scaleBarPct = ((scaleSliderVal - MIN_SCALE_PCT) / (MAX_SCALE_PCT - MIN_SCALE_PCT)) * 100;
    const fontSizeBarPct = ((s.fontSize - 10) / (28 - 10)) * 100;
    const idleFreqBarPct = ((s.idleFrequency - 15) / (180 - 15)) * 100;
    const animSpeedBarPct = ((s.animationSpeed - 0.5) / (1.5 - 0.5)) * 100;

    const running = isHostRunning();
    const restarting = isHostRestarting();
    const version = hs.version || (ui && ui.version) || meta.version || '—';
    const buildHash = hs.buildHash || meta.buildHash || '—';
    const bootId = hs.bootId || meta.bootId || '—';
    const hostPid = hs.hostPid || '—';
    const childPid = hs.childPid || (ui && ui.pid) || null;
    const pluginDir = hs.pluginDir || '—';
    const hasRollback = Boolean(hs.hasRollback);
    const pendingReceipts = Number(hs.pendingReceipts) || 0;
    const characters = getCharacters(s.character);
    const activeChar = characters.find((c) => c.id === s.character) || characters[0];
    const activeCharName = activeChar ? activeChar.name : 'Gemini 桌寵';
    const playableActions = getPlayableActions();
    const fontKind = String(s.font || '').startsWith('"Cascadia') ? 'code' : 'sans';
    const capabilities = (ui && ui.capabilities && typeof ui.capabilities === 'object' ? ui.capabilities : {}) || {};
    const health = (ui && ui.health && typeof ui.health === 'object' ? ui.health : {}) || {};
    const bridgeOk = Boolean(health.bridge && health.bridge.ok);
    const avatarUri = getAvatarDataUri();
    const glassEngineCode = getGlassEngineCode();
    const glassEngineLabel = formatGlassEngineLabel(glassEngineCode);
    const busyAnyHot = Boolean(state.busyHotAction) || state.offline;
    const controlsDisabled = busyAnyHot || !running;

    const statusKey = restarting ? 'restarting' : running ? 'running' : 'stopped';
    const statusBadge = restarting
      ? `<span class="gp-pill gp-pill-warn"><span class="gp-spinner"></span>背景熱重啟中…</span>`
      : running
        ? `<span class="gp-pill gp-pill-ok"><span class="gp-dot"></span>運行中 · PID ${escHtml(childPid ?? '—')}</span>`
        : `<span class="gp-pill gp-pill-muted"><span class="gp-dot"></span>${state.offline ? '離線' : '未啟動'}</span>`;

    const cr = state.checkResult;
    const installedHashDisplay = (cr && cr.ok && cr.installedHash) || buildHash;
    let sourceHashSummary = '尚未檢查';
    if (state.checkingUpdate) {
      sourceHashSummary = '比對中…';
    } else if (cr) {
      if (!cr.ok) {
        sourceHashSummary = '檢查失敗';
      } else if (cr.hasChanges) {
        const count = Array.isArray(cr.changedFiles) ? cr.changedFiles.length : 0;
        sourceHashSummary = `${cr.sourceHash || '—'}（${count} 檔變更）`;
      } else {
        sourceHashSummary = `${cr.sourceHash || installedHashDisplay}（一致）`;
      }
    }

    let topNoticeHtml = '';
    if (state.hotNotice) {
      const bCls =
        state.hotNotice.kind === 'err'
          ? 'gp-banner gp-banner-err'
          : state.hotNotice.kind === 'warn'
            ? 'gp-banner gp-banner-warn'
            : 'gp-banner gp-banner-ok';
      topNoticeHtml +=
        `<div class="${bCls}">` +
        `<div><div class="gp-banner-title">${escHtml(state.hotNotice.title)}</div>` +
        `<div class="gp-banner-desc">${escHtml(state.hotNotice.detail)}</div></div>` +
        `<div class="gp-banner-actions"><button type="button" class="gp-btn gp-btn-sm" data-gp-act="dismiss-notice">關閉</button></div>` +
        `</div>`;
    }
    if (state.offline && !restarting) {
      topNoticeHtml +=
        `<div class="gp-banner gp-banner-warn">` +
        `<div><div class="gp-banner-title">桌寵背景服務已離線</div>` +
        `<div class="gp-banner-desc">目前無法連線至桌寵背景服務，以下為最後一次讀取的狀態；恢復連線後會自動更新。</div></div>` +
        `</div>`;
    } else if (!running && !restarting && state.hostState) {
      topNoticeHtml +=
        `<div class="gp-banner gp-banner-warn">` +
        `<div><div class="gp-banner-title">桌寵目前未啟動</div>` +
        `<div class="gp-banner-desc">可點擊右側直接背景啟動桌寵，全程不搶焦點且免重啟 Antigravity。</div></div>` +
        `<div class="gp-banner-actions"><button type="button" class="gp-btn gp-btn-primary gp-btn-sm" data-gp-act="hot-restart">背景啟動桌寵</button></div>` +
        `</div>`;
    }

    let diffBoxHtml = '';
    if (state.checkingUpdate) {
      diffBoxHtml = `<div class="gp-diff-box"><span class="gp-spinner"></span> 正在比對來源工作副本與受管安裝檔案雜湊…</div>`;
    } else if (cr) {
      if (!cr.ok) {
        diffBoxHtml = `<div class="gp-diff-box" style="border-color:rgba(220,38,38,0.28);color:var(--error,#dc2626);">檢查更新失敗：${escHtml(cr.error || '未知錯誤')}</div>`;
      } else if (!cr.hasChanges) {
        diffBoxHtml =
          `<div class="gp-diff-box">` +
          `<span class="gp-pill gp-pill-ok" style="margin-right:6px;">已是最新</span>` +
          `已安裝雜湊 <code>${escHtml(cr.installedHash || buildHash)}</code> 與來源一致，無待同步檔案。` +
          `</div>`;
      } else {
        const files = Array.isArray(cr.changedFiles) ? cr.changedFiles : [];
        const preview = files.slice(0, 12);
        const more = files.length - preview.length;
        diffBoxHtml =
          `<div class="gp-diff-box">` +
          `<div><span class="gp-pill gp-pill-warn" style="margin-right:6px;">待同步 ${files.length} 檔</span>` +
          `<code>${escHtml(cr.installedHash || buildHash)}</code> → <code>${escHtml(cr.sourceHash || '—')}</code></div>` +
          (preview.length
            ? `<ul class="gp-diff-list">${preview.map((f) => `<li>${escHtml(f)}</li>`).join('')}${more > 0 ? `<li>…以及其他 ${more} 個檔案</li>` : ''}</ul>`
            : '') +
          `</div>`;
      }
    } else {
      diffBoxHtml = `<div class="gp-diff-box" style="color:var(--muted-foreground,#71717a);">點擊「檢查更新」比對來源目錄與已安裝版本；背景熱更新會先建立備份再原子同步，並嚴格保護 sidecar.json 與 mcp_config.json。</div>`;
    }

    let pendingForceHtml = '';
    if (state.pendingForcePrompt) {
      const pfp = state.pendingForcePrompt;
      pendingForceHtml =
        `<div class="gp-banner gp-banner-warn" style="margin:0;">` +
        `<div>` +
        `<div class="gp-banner-title">尚有 ${escHtml(pfp.pendingReceipts)} 筆進行中的傳送請求</div>` +
        `<div class="gp-banner-desc">${escHtml(pfp.message)}。建議等待傳送確認，或選擇強制繼續。</div>` +
        `</div>` +
        `<div class="gp-banner-actions">` +
        `<button type="button" class="gp-btn gp-btn-sm" data-gp-act="cancel-force">取消</button>` +
        `<button type="button" class="gp-btn gp-btn-warn gp-btn-sm" data-gp-act="confirm-force">強制繼續</button>` +
        `</div>` +
        `</div>`;
    }

    const html = `
      <div class="gp-wrap">
        <div class="gp-page-head">
          <div class="gp-page-head-left">
            <h2 class="gp-page-title">Gemini 桌寵</h2>
            <div id="gp-toast-slot"></div>
          </div>
          <button type="button" class="gp-btn" data-gp-act="refresh">刷新狀態</button>
        </div>

        <!-- Hero Card (Codex Pets Settings Style + Star-Cat Avatar) -->
        <section class="gp-hero-card">
          <div class="gp-hero-identity">
            <div class="gp-hero-avatar-wrap">
              ${renderHeroAvatarInner(avatarUri)}
              <span class="gp-hero-dot" data-status="${statusKey}"></span>
            </div>
            <div class="gp-hero-meta">
              <div class="gp-hero-name-row">
                <span class="gp-hero-name">${escHtml(activeCharName)}</span>
                ${statusBadge}
                ${pendingReceipts > 0 ? `<span class="gp-pill gp-pill-warn">待確認送訊 ${escHtml(pendingReceipts)}</span>` : ''}
              </div>
              <div class="gp-hero-sub">
                <span class="gp-hero-mono">v${escHtml(version)}</span>
                <span class="gp-hero-sep">·</span>
                <span class="gp-hero-mono" aria-label="目前建置雜湊">#${escHtml(buildHash)}</span>
                <span class="gp-hero-sep">·</span>
                <span>${escHtml(glassEngineLabel)}</span>
              </div>
            </div>
          </div>
          <div class="gp-hero-actions">
            <button type="button" class="gp-btn" data-gp-cmd="toggle-visible"${controlsDisabled ? ' disabled' : ''}>
              ${s.visible ? '隱藏桌寵' : '顯示桌寵'}
            </button>
            <button type="button" class="gp-btn" data-gp-cmd="open-mini"${controlsDisabled ? ' disabled' : ''}>快速聊天</button>
            <button type="button" class="gp-btn" data-gp-cmd="open-companion"${controlsDisabled ? ' disabled' : ''}>碎碎念</button>
            <button type="button" class="gp-btn" data-gp-cmd="open-settings"${controlsDisabled ? ' disabled' : ''}>獨立設定</button>
          </div>
        </section>

        ${topNoticeHtml}

        <!-- Section 1: 液態玻璃質感與外觀 -->
        <section class="gp-section">
          <div class="gp-section-head">
            <h3 class="gp-section-title">液態玻璃質感與外觀</h3>
            <span class="gp-section-hint">即時熱套用至桌寵所有視窗</span>
          </div>
          <div class="gp-card">
            <div class="gp-col">
              <div class="gp-slider-top">
                <div class="gp-meta">
                  <span class="gp-lbl">預設檔</span>
                  <span class="gp-desc">一鍵切換 4 組液態玻璃預設檔，開箱預設為穩重清晰的經典（舊版）</span>
                </div>
                <span id="gp-glass-preset-badge" class="gp-pill">${escHtml(getGlassPresetLabel(glassPreset))}</span>
              </div>
              <div class="gp-preset-grid" role="group" aria-label="液態玻璃預設檔">
                ${GLASS_PRESETS.map(
                  (preset) => `
                <button
                  type="button"
                  class="gp-btn gp-preset-btn"
                  data-gp-glass-preset="${escHtml(preset.id)}"
                  data-gp-active="${glassPreset === preset.id ? '1' : '0'}"
                  aria-pressed="${glassPreset === preset.id ? 'true' : 'false'}"
                  ${controlsDisabled ? 'disabled' : ''}
                >
                  <span class="gp-preset-name">${escHtml(preset.label)}</span>
                  <span class="gp-preset-pct">${preset.transparency}%</span>
                </button>`
                ).join('')}
              </div>
            </div>

            <div class="gp-col">
              <div class="gp-slider-top">
                <div class="gp-meta">
                  <label class="gp-lbl" for="gp-glass-slider">液態玻璃通透度</label>
                  <span class="gp-desc">調整桌寵浮動卡片、快聊藥丸與星軌工具列的液態玻璃通透度</span>
                </div>
                <div class="gp-slider-right">
                  <output id="gp-glass-output" class="gp-output" for="gp-glass-slider">${escHtml(
                    formatGlassOutput(glass, glassPreset)
                  )}</output>
                  <button type="button" id="gp-glass-reset" class="gp-btn gp-btn-sm" data-gp-act="reset-glass"${
                    (glass === DEFAULT_GLASS_TRANSPARENCY && glassPreset === DEFAULT_GLASS_PRESET) || controlsDisabled
                      ? ' disabled'
                      : ''
                  }>經典預設</button>
                </div>
              </div>
              <input
                id="gp-glass-slider"
                class="gp-range"
                type="range"
                min="${MIN_GLASS_TRANSPARENCY}"
                max="${MAX_GLASS_TRANSPARENCY}"
                step="1"
                value="${glass}"
                style="--gp-pct:${glassPct.toFixed(1)}%"
                aria-label="液態玻璃通透度"
                ${controlsDisabled ? 'disabled' : ''}
              >
              <div class="gp-slider-ticks">
                <span>15% 霧透</span>
                <span>柔霧 ← → 液態清澈</span>
                <span>100% 純透</span>
              </div>
            </div>

            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">只顯示控制列（收合角色）</span>
                <span class="gp-desc">隱藏角色本體，只保留桌寵精簡整合藥丸控制列</span>
              </div>
              ${renderToggleHtml('mini', Boolean(s.mini), controlsDisabled)}
            </div>

            <div class="gp-col">
              <div class="gp-slider-top">
                <div class="gp-meta">
                  <label class="gp-lbl" for="gp-scale-slider">角色縮放</label>
                  <span class="gp-desc">50%–180% 自由縮放（亦可於角色上按住 Ctrl＋滾輪調整）</span>
                </div>
                <div class="gp-stepper">
                  <button type="button" class="gp-btn gp-btn-sm" data-gp-act="scale-minus" aria-label="縮小 10%"${
                    s.size <= MIN_SIZE || controlsDisabled ? ' disabled' : ''
                  }>−</button>
                  <output id="gp-scale-output" class="gp-output" style="min-width:74px;text-align:center;" for="gp-scale-slider">${scalePct}% · ${s.size}px</output>
                  <button type="button" class="gp-btn gp-btn-sm" data-gp-act="scale-plus" aria-label="放大 10%"${
                    s.size >= MAX_SIZE || controlsDisabled ? ' disabled' : ''
                  }>＋</button>
                  <button type="button" id="gp-scale-reset" class="gp-btn gp-btn-sm" data-gp-act="scale-reset" aria-label="重設為 100%"${
                    s.size === DEFAULT_SIZE || controlsDisabled ? ' disabled' : ''
                  }>100%</button>
                </div>
              </div>
              <input
                id="gp-scale-slider"
                class="gp-range"
                type="range"
                min="${MIN_SCALE_PCT}"
                max="${MAX_SCALE_PCT}"
                step="1"
                value="${scaleSliderVal}"
                style="--gp-pct:${scaleBarPct.toFixed(1)}%"
                aria-label="角色縮放"
                ${controlsDisabled ? 'disabled' : ''}
              >
            </div>

            <div class="gp-row">
              <div class="gp-meta">
                <label class="gp-lbl" for="gp-character-select">目前角色</label>
                <span class="gp-desc">切換桌寵外觀角色包</span>
              </div>
              <select id="gp-character-select" class="gp-select" data-gp-select="character"${controlsDisabled ? ' disabled' : ''}>
                ${characters
                  .map(
                    (c) =>
                      `<option value="${escHtml(c.id)}"${c.id === s.character ? ' selected' : ''}>${escHtml(c.name)}</option>`
                  )
                  .join('')}
              </select>
            </div>

            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">動作試演</span>
                <span class="gp-desc">立即讓桌面角色示範互動動作</span>
              </div>
              <div class="gp-action-chips">
                ${playableActions
                  .map(
                    (act) =>
                      `<button type="button" class="gp-btn gp-btn-pill" data-gp-play-action="${escHtml(act)}"${
                        controlsDisabled ? ' disabled' : ''
                      }>${escHtml(ACTION_LABELS[act] || act)}</button>`
                  )
                  .join('')}
              </div>
            </div>

            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">跟隨 Antigravity 介面字型</span>
                <span class="gp-desc">自動同步 IDE 字型；關閉後使用下方本機字型</span>
              </div>
              ${renderToggleHtml('followIdeFont', !s.fontOverride, controlsDisabled)}
            </div>

            <div class="gp-row">
              <div class="gp-meta">
                <label class="gp-lbl" for="gp-font-select">本機字型</label>
                <span class="gp-desc">套用於浮動狀態卡與快速聊天視窗</span>
              </div>
              <select id="gp-font-select" class="gp-select" data-gp-select="fontKind"${controlsDisabled ? ' disabled' : ''}>
                <option value="sans"${fontKind === 'sans' ? ' selected' : ''}>Google Sans（無襯線）</option>
                <option value="code"${fontKind === 'code' ? ' selected' : ''}>Cascadia Code（等寬）</option>
              </select>
            </div>

            <div class="gp-col">
              <div class="gp-slider-top">
                <label class="gp-lbl" for="gp-fontsize-slider">介面字級</label>
                <output id="gp-fontsize-output" class="gp-output" for="gp-fontsize-slider">${s.fontSize}px</output>
              </div>
              <input
                id="gp-fontsize-slider"
                class="gp-range"
                type="range"
                min="10"
                max="28"
                step="1"
                value="${s.fontSize}"
                style="--gp-pct:${fontSizeBarPct.toFixed(1)}%"
                aria-label="介面字級"
                ${controlsDisabled ? 'disabled' : ''}
              >
            </div>
          </div>
        </section>

        <!-- Section 2: 互動與通知 -->
        <section class="gp-section">
          <div class="gp-section-head">
            <h3 class="gp-section-title">互動與通知</h3>
            <span class="gp-section-hint">點擊動畫、待機行為、通知篩選與送出鍵</span>
          </div>
          <div class="gp-card">
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">點擊壓扁回彈</span>
                <span class="gp-desc">輕點角色時的彈性回饋動畫</span>
              </div>
              ${renderToggleHtml('clickSquish', Boolean(s.clickSquish), controlsDisabled)}
            </div>
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">點擊星光粒子</span>
                <span class="gp-desc">點擊角色時綻放微粒星光效果</span>
              </div>
              ${renderToggleHtml('clickParticles', Boolean(s.clickParticles), controlsDisabled)}
            </div>
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">減少動畫</span>
                <span class="gp-desc">降低動態效果與過場動畫</span>
              </div>
              ${renderToggleHtml('reducedMotion', Boolean(s.reducedMotion), controlsDisabled)}
            </div>
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">偶發待機動作</span>
                <span class="gp-desc">閒置時偶爾揮手、伸懶腰或張望</span>
              </div>
              ${renderToggleHtml('idleActions', Boolean(s.idleActions), controlsDisabled)}
            </div>
            <div class="gp-col">
              <div class="gp-slider-top">
                <label class="gp-lbl" for="gp-idlefreq-slider">待機動作間隔</label>
                <output id="gp-idlefreq-output" class="gp-output" for="gp-idlefreq-slider">${s.idleFrequency} 秒</output>
              </div>
              <input
                id="gp-idlefreq-slider"
                class="gp-range"
                type="range"
                min="15"
                max="180"
                step="15"
                value="${s.idleFrequency}"
                style="--gp-pct:${idleFreqBarPct.toFixed(1)}%"
                aria-label="待機動作間隔"
                ${controlsDisabled ? 'disabled' : ''}
              >
            </div>
            <div class="gp-col">
              <div class="gp-slider-top">
                <label class="gp-lbl" for="gp-animspeed-slider">動畫速度</label>
                <output id="gp-animspeed-output" class="gp-output" for="gp-animspeed-slider">${s.animationSpeed}×</output>
              </div>
              <input
                id="gp-animspeed-slider"
                class="gp-range"
                type="range"
                min="0.5"
                max="1.5"
                step="0.1"
                value="${s.animationSpeed}"
                style="--gp-pct:${animSpeedBarPct.toFixed(1)}%"
                aria-label="動畫速度"
                ${controlsDisabled ? 'disabled' : ''}
              >
            </div>
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">通知總開關</span>
                <span class="gp-desc">在背景對話完成、出錯或等待處理時提醒</span>
              </div>
              ${renderToggleHtml('notifications', Boolean(s.notifications), controlsDisabled)}
            </div>
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">Windows 系統通知</span>
                <span class="gp-desc">同步推送原生桌面 Toast 通知</span>
              </div>
              ${renderToggleHtml('systemNotifications', Boolean(s.systemNotifications), controlsDisabled)}
            </div>
            ${NOTICE_TYPE_ITEMS.map(
              (item) => `
            <div class="gp-row">
              <div class="gp-meta">
                <span class="gp-lbl">通知類型 · ${escHtml(item.label)}</span>
                <span class="gp-desc">${escHtml(item.desc)}</span>
              </div>
              ${renderToggleHtml(`notice:${item.id}`, s.notificationTypes.includes(item.id), controlsDisabled)}
            </div>`
            ).join('')}
            <div class="gp-row">
              <div class="gp-meta">
                <label class="gp-lbl" for="gp-sendkey-select">快速聊天送出鍵</label>
                <span class="gp-desc">Shift＋Enter 換行；收合快聊藥丸時自動保留草稿</span>
              </div>
              <select id="gp-sendkey-select" class="gp-select" data-gp-select="sendKey"${controlsDisabled ? ' disabled' : ''}>
                <option value="enter"${s.sendKey === 'enter' ? ' selected' : ''}>Enter 送出</option>
                <option value="ctrl-enter"${s.sendKey === 'ctrl-enter' ? ' selected' : ''}>Ctrl＋Enter 送出</option>
              </select>
            </div>
            <div class="gp-col">
              <div class="gp-slider-top">
                <div class="gp-meta">
                  <span class="gp-lbl">服務連線能力與診斷</span>
                  <span class="gp-desc">Bridge 傳輸與去識別診斷紀錄</span>
                </div>
                <button type="button" class="gp-btn gp-btn-sm" data-gp-cmd="export-diagnostics"${controlsDisabled ? ' disabled' : ''}>匯出診斷…</button>
              </div>
              <div class="gp-service-grid">
                <div class="gp-service-item"><span>Bridge</span><span class="gp-pill ${bridgeOk ? 'gp-pill-ok' : 'gp-pill-muted'}">${bridgeOk ? '可用' : '待確認'}</span></div>
                <div class="gp-service-item"><span>背景回覆</span><span class="gp-pill ${capabilities.send ? 'gp-pill-ok' : 'gp-pill-muted'}">${capabilities.send ? '可用' : '停用'}</span></div>
                <div class="gp-service-item"><span>新對話</span><span class="gp-pill ${capabilities.createWithoutProject ? 'gp-pill-ok' : 'gp-pill-muted'}">${capabilities.createWithoutProject ? '可用' : '停用'}</span></div>
                <div class="gp-service-item"><span>活動讀取</span><span class="gp-pill ${capabilities.activityRead ? 'gp-pill-ok' : 'gp-pill-muted'}">${capabilities.activityRead ? '可用' : '停用'}</span></div>
              </div>
            </div>
          </div>
        </section>

        <!-- Section 3: 版本與背景熱重啟更新 -->
        <section class="gp-section">
          <div class="gp-section-head">
            <h3 class="gp-section-title">版本與背景熱重啟更新</h3>
            <span class="gp-section-hint">靜默背景重啟與更新，免重啟 Antigravity</span>
          </div>
          <div class="gp-card">
            <div class="gp-col">
              <div class="gp-kv-grid">
                <div class="gp-kv">
                  <div class="gp-kv-label">目前版本</div>
                  <div class="gp-kv-val">v${escHtml(version)}</div>
                </div>
                <div class="gp-kv">
                  <div class="gp-kv-label">已安裝 Build Hash</div>
                  <div class="gp-kv-val">${escHtml(installedHashDisplay)}</div>
                </div>
                <div class="gp-kv">
                  <div class="gp-kv-label">來源 Build Hash / 差異</div>
                  <div class="gp-kv-val">${escHtml(sourceHashSummary)}</div>
                </div>
                <div class="gp-kv">
                  <div class="gp-kv-label">Boot ID</div>
                  <div class="gp-kv-val">${escHtml(bootId)}</div>
                </div>
                <div class="gp-kv">
                  <div class="gp-kv-label">Host PID / Electron PID</div>
                  <div class="gp-kv-val">${escHtml(hostPid)} / ${escHtml(childPid ?? '未執行')}</div>
                </div>
                <div class="gp-kv">
                  <div class="gp-kv-label">液態玻璃引擎</div>
                  <div class="gp-kv-val-sans">${escHtml(glassEngineLabel)}</div>
                </div>
                <div class="gp-kv gp-kv-full">
                  <div class="gp-kv-top">
                    <span class="gp-kv-label">受管安裝路徑</span>
                    <span class="gp-pill ${hasRollback ? 'gp-pill-ok' : 'gp-pill-muted'}">${hasRollback ? '已備妥上一版備份' : '尚無回退備份'}</span>
                  </div>
                  <div class="gp-kv-val">${escHtml(pluginDir)}</div>
                </div>
              </div>
            </div>

            <div class="gp-col">
              <label class="gp-lbl" for="gp-source-dir-input">來源更新目錄（工作副本）</label>
              <div class="gp-input-row">
                <input
                  id="gp-source-dir-input"
                  class="gp-input"
                  type="text"
                  value="${escHtml(state.sourceDirDraft)}"
                  placeholder="例如 D:\\Projects\\Gemini Pet\\plugins\\gemini-desktop-pet"
                  ${busyAnyHot ? 'disabled' : ''}
                >
                <button type="button" class="gp-btn" data-gp-act="save-source-dir"${
                  state.savingSourceDir || busyAnyHot ? ' disabled' : ''
                }>${state.savingSourceDir ? '儲存中…' : '儲存'}</button>
              </div>
              <span class="gp-desc">指向已建置完成的插件來源目錄；同步更新會先備份舊版再原子替換受控檔案。</span>
            </div>

            <div class="gp-col">
              <span class="gp-lbl">變更差異摘要</span>
              ${diffBoxHtml}
              ${pendingForceHtml}
            </div>

            <div class="gp-col">
              <div class="gp-hot-actions">
                <button type="button" class="gp-btn" data-gp-act="check-update"${
                  state.checkingUpdate || busyAnyHot ? ' disabled' : ''
                }>${state.checkingUpdate ? '<span class="gp-spinner"></span>檢查中…' : '檢查更新'}</button>

                <button type="button" class="gp-btn" data-gp-act="hot-restart"${busyAnyHot ? ' disabled' : ''}>
                  ${state.busyHotAction === 'hotRestart' ? '<span class="gp-spinner"></span>背景熱重啟中…' : '背景熱重啟'}
                </button>

                <button type="button" class="gp-btn gp-btn-primary" data-gp-act="hot-update"${busyAnyHot ? ' disabled' : ''}>
                  ${state.busyHotAction === 'hotUpdate' ? '<span class="gp-spinner"></span>背景同步並更新中…' : '背景同步並熱更新'}
                </button>

                <button type="button" class="gp-btn" data-gp-act="rollback" aria-label="${
                  hasRollback ? '還原上一版並背景熱重啟' : '尚未建立熱更新備份'
                }"${!hasRollback || busyAnyHot ? ' disabled' : ''}>
                  ${state.busyHotAction === 'rollback' ? '<span class="gp-spinner"></span>回退中…' : '回退上一版'}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    // Cached on the element, not in state: a reopened dialog gets a new empty pane.
    if (pane.__gpHtml !== html) {
      const restoreFocus = captureFocus(pane);
      pane.innerHTML = html;
      pane.__gpHtml = html;
      updateRefreshButton();
      if (restoreFocus) restoreFocus();
    }

    updateHeaderFeedback();
    pane.scrollTop = prevScroll;
    window.__gp_settings_scroll_top = pane.scrollTop;
  }

  // ---------- Event Binding on Pane ----------
  function bindPaneEvents(pane) {
    pane.addEventListener('scroll', () => {
      window.__gp_settings_scroll_top = pane.scrollTop;
    });

    pane.addEventListener('pointerdown', (ev) => {
      const target = ev.target;
      if (target && target.matches && target.matches('input[type="range"]')) {
        state.draggingField = target.id || 'range';
      }
      holdForSelect(target);
    });

    // An open dropdown is detached by a re-render, and closing it without a choice fires no event, hence the time limit.
    const holdForSelect = (target) => {
      if (target && target.tagName === 'SELECT') state.selectHoldUntil = Date.now() + SELECT_HOLD_MS;
    };
    pane.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Tab' && ev.key !== 'Shift') holdForSelect(ev.target);
    });
    pane.addEventListener('focusout', () => {
      state.selectHoldUntil = 0;
    });

    const endDragForSlider = (target) => {
      if (!target || !target.id) return;
      if (state.draggingField === target.id) {
        state.draggingField = '';
      }
      if (target.id === 'gp-glass-slider') {
        scheduleThrottledConfigure('glass', { glassTransparency: clampGlass(target.value) }, true);
      } else if (target.id === 'gp-scale-slider') {
        scheduleThrottledConfigure('scale', { size: percentToSize(target.value) }, true);
      } else if (target.id === 'gp-fontsize-slider') {
        scheduleThrottledConfigure('fontSize', { fontSize: Math.round(clamp(target.value, 10, 28, 14)) }, true);
      } else if (target.id === 'gp-idlefreq-slider') {
        scheduleThrottledConfigure('idleFrequency', { idleFrequency: Math.round(clamp(target.value, 15, 180, 45)) }, true);
      } else if (target.id === 'gp-animspeed-slider') {
        scheduleThrottledConfigure(
          'animationSpeed',
          { animationSpeed: Number(clamp(target.value, 0.5, 1.5, 1).toFixed(1)) },
          true
        );
      }
    };

    pane.addEventListener('pointerup', (ev) => endDragForSlider(ev.target));
    pane.addEventListener('pointercancel', (ev) => endDragForSlider(ev.target));
    pane.addEventListener('keyup', (ev) => {
      if (ev.target && ev.target.matches && ev.target.matches('input[type="range"]')) {
        endDragForSlider(ev.target);
      }
    });

    pane.addEventListener('input', (ev) => {
      const target = ev.target;
      if (!target) return;
      pane.__gpHtml = null;

      if (target.id === 'gp-source-dir-input') {
        state.sourceDirDraft = target.value;
        state.sourceDirDirty = true;
        return;
      }

      if (target.id === 'gp-glass-slider') {
        const val = clampGlass(target.value);
        const inferred = inferGlassPreset(val);
        const pct = ((val - MIN_GLASS_TRANSPARENCY) / (MAX_GLASS_TRANSPARENCY - MIN_GLASS_TRANSPARENCY)) * 100;
        target.style.setProperty('--gp-pct', `${pct.toFixed(1)}%`);
        const out = document.getElementById('gp-glass-output');
        if (out) {
          out.textContent = formatGlassOutput(val, inferred);
        }
        const resetBtn = document.getElementById('gp-glass-reset');
        if (resetBtn) resetBtn.disabled = val === DEFAULT_GLASS_TRANSPARENCY && inferred === DEFAULT_GLASS_PRESET;
        const badge = document.getElementById('gp-glass-preset-badge');
        if (badge) badge.textContent = getGlassPresetLabel(inferred);
        pane.querySelectorAll('[data-gp-glass-preset]').forEach((el) => {
          const isMatch = el.getAttribute('data-gp-glass-preset') === inferred;
          el.setAttribute('data-gp-active', isMatch ? '1' : '0');
          el.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
        });
        scheduleThrottledConfigure('glass', { glassTransparency: val }, false);
        return;
      }

      if (target.id === 'gp-scale-slider') {
        const pctVal = clamp(target.value, MIN_SCALE_PCT, MAX_SCALE_PCT, 100);
        const size = percentToSize(pctVal);
        const actualPct = sizeToPercent(size);
        const barPct = ((pctVal - MIN_SCALE_PCT) / (MAX_SCALE_PCT - MIN_SCALE_PCT)) * 100;
        target.style.setProperty('--gp-pct', `${barPct.toFixed(1)}%`);
        const out = document.getElementById('gp-scale-output');
        if (out) out.textContent = `${actualPct}% · ${size}px`;
        const resetBtn = document.getElementById('gp-scale-reset');
        if (resetBtn) resetBtn.disabled = size === DEFAULT_SIZE;
        scheduleThrottledConfigure('scale', { size }, false);
        return;
      }

      if (target.id === 'gp-fontsize-slider') {
        const val = Math.round(clamp(target.value, 10, 28, 14));
        target.style.setProperty('--gp-pct', `${(((val - 10) / (28 - 10)) * 100).toFixed(1)}%`);
        const out = document.getElementById('gp-fontsize-output');
        if (out) out.textContent = `${val}px`;
        scheduleThrottledConfigure('fontSize', { fontSize: val }, false);
        return;
      }

      if (target.id === 'gp-idlefreq-slider') {
        const val = Math.round(clamp(target.value, 15, 180, 45));
        target.style.setProperty('--gp-pct', `${(((val - 15) / (180 - 15)) * 100).toFixed(1)}%`);
        const out = document.getElementById('gp-idlefreq-output');
        if (out) out.textContent = `${val} 秒`;
        scheduleThrottledConfigure('idleFrequency', { idleFrequency: val }, false);
        return;
      }

      if (target.id === 'gp-animspeed-slider') {
        const val = Number(clamp(target.value, 0.5, 1.5, 1).toFixed(1));
        target.style.setProperty('--gp-pct', `${(((val - 0.5) / (1.5 - 0.5)) * 100).toFixed(1)}%`);
        const out = document.getElementById('gp-animspeed-output');
        if (out) out.textContent = `${val}×`;
        scheduleThrottledConfigure('animationSpeed', { animationSpeed: val }, false);
      }
    });

    pane.addEventListener('change', (ev) => {
      const target = ev.target;
      if (!target) return;
      pane.__gpHtml = null;
      state.selectHoldUntil = 0;
      if (target.tagName === 'SELECT') {
        state.focusedSelect = target;
        state.focusedSelectUntil = 0;
      }

      if (target.matches && target.matches('input[type="range"]')) {
        endDragForSlider(target);
        return;
      }

      const toggleKey = target.getAttribute && target.getAttribute('data-gp-toggle');
      if (toggleKey) {
        const checked = Boolean(target.checked);
        if (toggleKey === 'followIdeFont') {
          void commitConfigure({ fontOverride: !checked });
        } else if (toggleKey.startsWith('notice:')) {
          const kind = toggleKey.slice('notice:'.length);
          const cur = getSettings().notificationTypes.slice();
          const next = checked ? Array.from(new Set([...cur, kind])) : cur.filter((x) => x !== kind);
          void commitConfigure({ notificationTypes: next });
        } else {
          void commitConfigure({ [toggleKey]: checked });
        }
        return;
      }

      const selectKey = target.getAttribute && target.getAttribute('data-gp-select');
      if (selectKey) {
        const val = target.value;
        if (selectKey === 'character') {
          void commitConfigure({ character: val });
        } else if (selectKey === 'fontKind') {
          void commitConfigure({ font: val === 'code' ? FONT_CODE : FONT_SANS });
        } else if (selectKey === 'sendKey') {
          void commitConfigure({ sendKey: val === 'ctrl-enter' ? 'ctrl-enter' : 'enter' });
        }
      }
    });

    pane.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!btn || btn.disabled) return;

      const cmd = btn.getAttribute('data-gp-cmd');
      if (cmd) {
        const labels = {
          'toggle-visible': '已切換桌寵顯示狀態',
          'open-mini': '已開啟快速聊天',
          'open-companion': '已開啟碎碎念視窗',
          'open-settings': '已開啟獨立設定視窗',
          'export-diagnostics': '已呼叫匯出診斷視窗',
        };
        void runPetCommand(cmd, undefined, labels[cmd] || '已送出指令');
        return;
      }

      const presetId = btn.getAttribute('data-gp-glass-preset');
      if (presetId) {
        const preset = findGlassPresetById(presetId);
        if (preset) {
          void commitConfigure({ glassPreset: preset.id });
        }
        return;
      }

      const playAct = btn.getAttribute('data-gp-play-action');
      if (playAct) {
        btn.setAttribute('data-gp-active', '1');
        setTimeout(() => {
          try {
            btn.removeAttribute('data-gp-active');
          } catch {}
        }, 700);
        void runPetCommand('play-action', { action: playAct }, `已示範動作：${ACTION_LABELS[playAct] || playAct}`);
        return;
      }

      const act = btn.getAttribute('data-gp-act');
      if (!act) return;

      switch (act) {
        case 'refresh':
          void loadState({ silent: false }).then((ok) => {
            if (ok) showToast('狀態已刷新', 'ok', 1600);
          });
          break;
        case 'dismiss-notice':
          state.hotNotice = null;
          try {
            delete window.__gp_last_hot_notice;
          } catch {}
          renderPane();
          break;
        case 'reset-glass': {
          const slider = document.getElementById('gp-glass-slider');
          if (slider) {
            pane.__gpHtml = null;
            slider.value = String(DEFAULT_GLASS_TRANSPARENCY);
            const pct =
              ((DEFAULT_GLASS_TRANSPARENCY - MIN_GLASS_TRANSPARENCY) /
                (MAX_GLASS_TRANSPARENCY - MIN_GLASS_TRANSPARENCY)) *
              100;
            slider.style.setProperty('--gp-pct', `${pct.toFixed(1)}%`);
          }
          void commitConfigure({ glassPreset: DEFAULT_GLASS_PRESET });
          break;
        }
        case 'scale-minus': {
          const cur = getSettings().size;
          const next = clampSize(cur - 18);
          if (next !== cur) void commitConfigure({ size: next });
          break;
        }
        case 'scale-plus': {
          const cur = getSettings().size;
          const next = clampSize(cur + 18);
          if (next !== cur) void commitConfigure({ size: next });
          break;
        }
        case 'scale-reset':
          void commitConfigure({ size: DEFAULT_SIZE });
          break;
        case 'save-source-dir':
          void saveSourceDir();
          break;
        case 'check-update':
          void runCheckUpdate();
          break;
        case 'hot-restart':
          void runHotAction('hotRestart', { force: false });
          break;
        case 'hot-update':
          void runHotAction('hotUpdate', { force: false });
          break;
        case 'rollback':
          void runHotAction('rollback', { force: false });
          break;
        case 'cancel-force':
          state.pendingForcePrompt = null;
          renderPane();
          break;
        case 'confirm-force': {
          const pending = state.pendingForcePrompt;
          if (pending && pending.action) {
            void runHotAction(pending.action, { force: true });
          }
          break;
        }
        default:
          break;
      }
    });
  }

  // ---------- Modal Mounting & Four-Way Plugin Coexistence ----------
  function setTabOpen(open) {
    state.tabOpen = Boolean(open);
    window.__gp_settings_tab_open = state.tabOpen;
    if (state.activeDlg) {
      if (state.tabOpen) {
        state.activeDlg.setAttribute(ATTR_OPEN, '1');
      } else {
        state.activeDlg.removeAttribute(ATTR_OPEN);
      }
    }
    if (state.tabOpen) {
      renderPane();
      void loadState({ silent: true });
      if (!state.pollTimer) {
        state.pollTimer = setInterval(() => {
          if (state.disposed || !state.tabOpen) return;
          if (state.activeDlg && !state.activeDlg.isConnected) {
            tryMountInSettingsModal();
            if (!state.tabOpen) return;
          }
          if (document.visibilityState === 'visible' && !state.pollInFlight) {
            state.pollInFlight = true;
            void loadState({ silent: true }).finally(() => {
              state.pollInFlight = false;
            });
          }
        }, 5000);
      }
    } else if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function tryMountInSettingsModal() {
    if (state.disposed) return;
    const sidebar = document.querySelector('[data-testid="settings-sidebar"]');
    const dlg = sidebar
      ? sidebar.closest('.settings-modal-container') || sidebar.closest('[role="dialog"]')
      : null;

    if (!dlg || !sidebar) {
      if (state.activeDlg) {
        state.activeDlg = null;
        if (state.activeSidebar && state.boundSidebarClick) {
          try {
            state.activeSidebar.removeEventListener('click', state.boundSidebarClick, true);
          } catch {}
        }
        state.activeSidebar = null;
        state.boundSidebarClick = null;
        setTabOpen(false);
        window.__gp_settings_scroll_top = 0;
      }
      return;
    }

    const listRoot = sidebar.firstElementChild;
    const firstNavGroup =
      listRoot &&
      (Array.from(listRoot.children).find(
        (child) => child.querySelector && child.querySelector('[data-testid^="settings-nav-item-"]')
      ) ||
        listRoot.children[1]);
    const splitRow =
      sidebar.closest('.relative.flex.w-full.h-full') || dlg.querySelector('.relative.flex.w-full.h-full');
    const rightPane = splitRow && splitRow.children && splitRow.children[1];
    if (!firstNavGroup || !rightPane) return;

    ensureStyle();
    const justMounted = state.activeDlg !== dlg;
    state.activeDlg = dlg;
    rightPane.setAttribute(ATTR_RIGHT, '1');

    // Capture-phase click listener on sidebar closes our tab when user switches to ANY other tab
    if (state.activeSidebar !== sidebar) {
      if (state.activeSidebar && state.boundSidebarClick) {
        try {
          state.activeSidebar.removeEventListener('click', state.boundSidebarClick, true);
        } catch {}
      }
      state.activeSidebar = sidebar;
      state.boundSidebarClick = (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if (btn && btn.id !== NAV_BTN_ID && state.tabOpen) {
          setTabOpen(false);
        }
      };
      sidebar.addEventListener('click', state.boundSidebarClick, true);
    }

    // Coexist with Codex Theme / CLI Sync divider: avoid duplicate horizontal dividers
    const hasOtherDivider = Boolean(
      firstNavGroup.querySelector('#ag-settings-nav-divider, #cli-sync-settings-nav-divider')
    );
    let divider = document.getElementById(DIVIDER_ID);
    if (hasOtherDivider) {
      if (divider) divider.remove();
    } else {
      if (!divider) {
        divider = document.createElement('div');
        divider.id = DIVIDER_ID;
      }
      if (divider.parentElement !== firstNavGroup) {
        firstNavGroup.appendChild(divider);
      }
    }

    let navWrap = document.getElementById(NAV_WRAP_ID);
    if (!navWrap) {
      navWrap = document.createElement('div');
      navWrap.id = NAV_WRAP_ID;
      navWrap.className = 'relative group/nav-item';

      const avatarUri = getAvatarDataUri();
      state.lastNavAvatarUri = avatarUri;

      const btn = document.createElement('button');
      btn.id = NAV_BTN_ID;
      btn.type = 'button';
      btn.setAttribute('data-testid', 'settings-nav-item-GeminiPet');
      btn.innerHTML =
        `<span class="gp-nav-left">` +
        `<span class="gp-nav-avatar-wrap">${renderNavAvatarInner(avatarUri)}<span class="gp-nav-dot" data-status="stopped"></span></span>` +
        `<span class="gp-nav-label">Gemini 桌寵</span>` +
        `</span>` +
        `<span class="gp-nav-ver"></span>`;

      // Do NOT stopPropagation here so sibling plugins' sidebar capture listeners cleanly close themselves
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        setTabOpen(true);
      });
      navWrap.appendChild(btn);
    }
    if (navWrap.parentElement !== firstNavGroup) {
      firstNavGroup.appendChild(navWrap);
    }

    let pane = document.getElementById(PANE_ID);
    if (!pane) {
      pane = document.createElement('div');
      pane.id = PANE_ID;
      bindPaneEvents(pane);
    }
    if (pane.parentElement !== rightPane) {
      rightPane.appendChild(pane);
    }

    updateNavStatusIndicator();
    if (justMounted) {
      if (state.tabOpen) {
        setTabOpen(true);
      } else {
        void loadState({ silent: true });
      }
    }
  }

  function scheduleScan(delayMs) {
    if (state.disposed || state.scanTimer) return;
    state.scanTimer = setTimeout(() => {
      state.scanTimer = null;
      tryMountInSettingsModal();
    }, delayMs);
  }

  const onDocClick = (ev) => {
    if (state.disposed) return;
    if (ev.target && ev.target.closest && ev.target.closest('[data-testid="settings-button"]')) {
      state.watchUntil = Date.now() + 2000;
      scheduleScan(40);
      if (state.delayedScanTimer) clearTimeout(state.delayedScanTimer);
      state.delayedScanTimer = setTimeout(() => {
        state.delayedScanTimer = null;
        if (!state.disposed) tryMountInSettingsModal();
      }, 160);
    }
  };

  const onKeyDown = (ev) => {
    if (state.disposed || state.activeDlg || !ev || ev.isComposing || ev.altKey) return;
    if ((ev.metaKey || ev.ctrlKey) && (ev.key === ',' || ev.code === 'Comma')) {
      state.watchUntil = Date.now() + 2000;
      scheduleScan(80);
      if (state.delayedScanTimer) clearTimeout(state.delayedScanTimer);
      state.delayedScanTimer = setTimeout(() => {
        state.delayedScanTimer = null;
        if (!state.disposed) tryMountInSettingsModal();
      }, 220);
    }
  };

  const observer =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (state.disposed) return;
          if (state.activeDlg) {
            const navOk = document.getElementById(NAV_WRAP_ID);
            const paneOk = document.getElementById(PANE_ID);
            const ownDiv = document.getElementById(DIVIDER_ID);
            const otherDiv = document.querySelector('#ag-settings-nav-divider, #cli-sync-settings-nav-divider');
            if (ownDiv && otherDiv) {
              ownDiv.remove();
            }
            if (!state.activeDlg.isConnected || !navOk || !navOk.isConnected || !paneOk || !paneOk.isConnected) {
              scheduleScan(60);
            }
            return;
          }
          if (Date.now() < state.watchUntil) {
            scheduleScan(60);
            return;
          }
          // Separate from scanTimer so it never delays a click scan, and not re-armed so streaming cannot postpone it.
          if (state.observerScanTimer) return;
          state.observerScanTimer = setTimeout(() => {
            state.observerScanTimer = null;
            if (state.disposed || state.activeDlg) return;
            if (document.querySelector('[data-testid="settings-sidebar"]')) tryMountInSettingsModal();
          }, CLOSED_SCAN_MS);
        })
      : null;

  if (observer) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
  document.addEventListener('click', onDocClick, true);
  window.addEventListener('keydown', onKeyDown, true);

  window.__gpSettingsCleanup = () => {
    state.disposed = true;
    if (state.scanTimer) clearTimeout(state.scanTimer);
    if (state.delayedScanTimer) clearTimeout(state.delayedScanTimer);
    if (state.observerScanTimer) clearTimeout(state.observerScanTimer);
    if (state.pollTimer) clearInterval(state.pollTimer);
    if (state.toastTimer) clearTimeout(state.toastTimer);
    for (const slot of state.sliderThrottle.values()) {
      if (slot && slot.timer) clearTimeout(slot.timer);
    }
    state.sliderThrottle.clear();

    for (const entry of state.pendingReqs.values()) {
      if (entry && entry.timer) clearTimeout(entry.timer);
      if (entry && typeof entry.resolve === 'function') {
        try {
          entry.resolve({ ok: false, error: '已卸載' });
        } catch {}
      }
    }
    state.pendingReqs.clear();

    if (observer) observer.disconnect();
    document.removeEventListener('click', onDocClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    if (state.activeSidebar && state.boundSidebarClick) {
      try {
        state.activeSidebar.removeEventListener('click', state.boundSidebarClick, true);
      } catch {}
    }

    for (const id of [STYLE_ID, DIVIDER_ID, NAV_WRAP_ID, NAV_BTN_ID, PANE_ID]) {
      const node = document.getElementById(id);
      if (node) node.remove();
    }
    document.querySelectorAll(`[${ATTR_OPEN}]`).forEach((el) => el.removeAttribute(ATTR_OPEN));
    document.querySelectorAll(`[${ATTR_RIGHT}]`).forEach((el) => el.removeAttribute(ATTR_RIGHT));

    try {
      delete window[REPLY_FN_NAME];
      delete window.__gpSettingsCleanup;
    } catch {
      window[REPLY_FN_NAME] = null;
      window.__gpSettingsCleanup = null;
    }
  };

  tryMountInSettingsModal();
})();

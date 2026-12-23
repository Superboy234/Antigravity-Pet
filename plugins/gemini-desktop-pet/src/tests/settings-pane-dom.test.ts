import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const PANE_SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', 'ui', 'antigravity-settings-pane.js'), 'utf8');

type Handler = (ev: any) => void;

class FakeElement {
  id = '';
  type = '';
  value = '';
  disabled = false;
  isConnected = true;
  scrollTop = 0;
  textContent = '';
  className = '';
  tagName: string;
  htmlWrites = 0;
  parentElement: FakeElement | null = null;
  firstElementChild: FakeElement | null = null;
  children: FakeElement[] = [];
  attrs = new Map<string, string>();
  handlers = new Map<string, Handler[]>();
  style = { setProperty() {} };
  onFocus: () => void = () => {};
  query: (selector: string) => FakeElement | null = () => null;
  private html = '';
  constructor(private doc: FakeDocument, tag = 'div') {
    this.tagName = tag.toUpperCase();
  }
  get innerHTML() { return this.html; }
  set innerHTML(value: string) {
    this.html = value;
    this.htmlWrites += 1;
  }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) || []), fn]); }
  removeEventListener() {}
  fire(type: string, target: unknown, extra: Record<string, unknown> = {}) {
    for (const fn of this.handlers.get(type) || []) fn({ target, preventDefault() {}, ...extra });
  }
  appendChild(child: FakeElement) {
    child.parentElement = this;
    this.children.push(child);
    if (child.id) this.doc.byId.set(child.id, child);
    for (const inner of child.children) if (inner.id) this.doc.byId.set(inner.id, inner);
    return child;
  }
  remove() { this.doc.byId.delete(this.id); }
  contains(el: FakeElement) { return el === this || this.children.includes(el); }
  closest(selector: string): FakeElement | null { return selector === 'button' && this.tagName === 'BUTTON' ? this : null; }
  matches(selector: string) { return selector === 'input[type="range"]' && this.type === 'range'; }
  querySelector(selector: string) { return this.query(selector); }
  querySelectorAll() { return []; }
  focus() {
    this.doc.activeElement = this;
    this.onFocus();
  }
}

class FakeDocument {
  byId = new Map<string, FakeElement>();
  activeElement: FakeElement | null = null;
  visibilityState = 'visible';
  sidebar: FakeElement | null = null;
  sidebarQueries = 0;
  documentElement = new FakeElement(this, 'html');
  head = new FakeElement(this, 'head');
  body = new FakeElement(this, 'body');
  createElement(tag: string) { return new FakeElement(this, tag); }
  getElementById(id: string) { return this.byId.get(id) || null; }
  querySelector(selector: string) {
    if (selector !== '[data-testid="settings-sidebar"]') return null;
    this.sidebarQueries += 1;
    return this.sidebar;
  }
  querySelectorAll() { return []; }
  addEventListener() {}
  removeEventListener() {}
}

const hostState = (over: Record<string, unknown> = {}) => ({
  ok: true, running: true, restarting: false, hostPid: 1, childPid: 2, bootId: 'b', buildHash: 'h', version: '1', pluginDir: 'P',
  sourceDir: 'D:\\saved', hasRollback: true, pendingReceipts: 0,
  uiState: { glassTransparency: 35, glassPreset: 'classic', settings: { size: 180, character: 'gemini-purple' } }, ...over,
});

/** Runs the pane against stub DOM and mocked timers; replies are produced by `respond`, or held when it returns undefined. */
function mountPane(t: { mock: any; after: (fn: () => void) => void }, { mounted = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const doc = new FakeDocument();
  const sent: Array<{ reqId: string; method: string; params: any }> = [];
  const page = {
    doc, sent,
    respond: ((msg) => (msg.method === 'getState' ? hostState() : { ok: true })) as (msg: { method: string; params: any }) => unknown,
    mutate: () => {},
    observed: 0,
    window: {} as Record<string, any>,
  };
  const openDialog = () => {
    const sidebar = new FakeElement(doc), dialog = new FakeElement(doc), list = new FakeElement(doc), group = new FakeElement(doc), split = new FakeElement(doc), right = new FakeElement(doc);
    group.query = (s) => (s.startsWith('[data-testid^=') ? group : null);
    list.children = [group];
    sidebar.firstElementChild = list;
    split.children = [sidebar, right];
    sidebar.closest = (s) => (s === '.settings-modal-container' ? dialog : s.startsWith('.relative') ? split : null);
    doc.sidebar = sidebar;
    return { dialog, right };
  };
  if (mounted) openDialog();
  const win = page.window;
  win.addEventListener = () => {};
  win.removeEventListener = () => {};
  win.__gpSettingsCall = (raw: string) => {
    const msg = JSON.parse(raw);
    sent.push(msg);
    const reply = page.respond(msg);
    if (reply !== undefined) queueMicrotask(() => win.__gpSettingsReply?.(msg.reqId, reply));
  };
  class MutationObserver {
    constructor(fn: () => void) { page.mutate = fn; }
    observe() { page.observed += 1; }
    disconnect() {}
  }
  vm.runInNewContext(PANE_SOURCE, { window: win, document: doc, MutationObserver, setTimeout, clearTimeout, setInterval, clearInterval, Date, queueMicrotask });
  t.after(() => win.__gpSettingsCleanup?.());
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
  const pane = () => doc.getElementById('gp-settings-pane')!;
  const openTab = async () => {
    await flush();
    const slot = new FakeElement(doc);
    slot.id = 'gp-toast-slot';
    doc.byId.set(slot.id, slot);
    const nav = doc.getElementById('gp-settings-nav-btn')!;
    nav.fire('click', nav);
    await flush();
  };
  const button = (act: string) => {
    const el = new FakeElement(doc, 'button');
    el.setAttribute('data-gp-act', act);
    return el;
  };
  const toast = () => doc.getElementById('gp-toast-slot')!.innerHTML;
  const configures = () => sent.filter((m) => m.method === 'configure').map((m) => m.params);
  const reply = async (index: number, payload: unknown) => { win.__gpSettingsReply(sent[index].reqId, payload); await flush(); };
  return { page, doc, sent, flush, tick, pane, openTab, openDialog, button, toast, configures, reply };
}

test('an unchanged poll keeps the pane DOM, a changed one re-renders and restores focus', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const writes = p.pane().htmlWrites;
  await p.tick(5000);
  await p.tick(5000);
  assert.ok(p.sent.filter((m) => m.method === 'getState').length >= 3);
  assert.equal(p.pane().htmlWrites, writes);

  const toggle = new FakeElement(p.doc, 'input');
  toggle.id = 'gp-toggle-mini';
  p.pane().appendChild(toggle);
  toggle.focus();
  let refocused = 0;
  toggle.onFocus = () => { refocused += 1; };
  p.page.respond = () => hostState({ pendingReceipts: 3 });
  await p.tick(5000);
  assert.equal(p.pane().htmlWrites, writes + 1);
  assert.match(p.pane().innerHTML, /待確認送訊 3/);
  assert.equal(refocused, 1);
});

test('a reopened dialog renders its new empty pane', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const oldPane = p.pane();
  oldPane.remove();
  p.openDialog();
  p.page.mutate();
  await p.tick(60);
  assert.notEqual(p.pane(), oldPane);
  assert.ok(p.pane().innerHTML.includes('gp-wrap'));
});

test('a focused dropdown defers changed polls for a bounded time only', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const select = new FakeElement(p.doc, 'select');
  p.pane().fire('pointerdown', select);
  const writes = p.pane().htmlWrites;
  p.page.respond = () => hostState({ pendingReceipts: 1 });
  await p.tick(5000);
  await p.tick(5000);
  assert.equal(p.pane().htmlWrites, writes);
  for (let i = 0; i < 5; i++) await p.tick(5000);
  assert.equal(p.pane().htmlWrites, writes + 1);
});

test('slider patches keep one configure in flight and send the released value once', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = (msg) => (msg.method === 'configure' ? undefined : hostState());
  const slider = new FakeElement(p.doc, 'input');
  slider.id = 'gp-glass-slider';
  slider.type = 'range';
  const input = (value: number) => { slider.value = String(value); p.pane().fire('input', slider); };
  p.pane().fire('pointerdown', slider);
  input(40);
  await p.tick(100);
  input(45);
  await p.tick(100);
  input(50);
  p.pane().fire('pointerup', slider);
  p.pane().fire('change', slider);
  await p.flush();
  assert.deepEqual(p.configures(), [{ glassTransparency: 40 }]);
  const at = (n: number) => p.sent.indexOf(p.sent.filter((m) => m.method === 'configure')[n]);
  await p.reply(at(0), { ok: true });
  assert.deepEqual(p.configures(), [{ glassTransparency: 40 }, { glassTransparency: 50 }]);
  await p.reply(at(1), { ok: true });
  p.pane().fire('change', slider);
  await p.tick(200);
  assert.equal(p.configures().length, 2);
  assert.match(p.toast(), /已套用設定/);

  await p.tick(5000);
  p.pane().fire('change', slider);
  await p.flush();
  assert.equal(p.configures().length, 3, 'the same value is sent again later, the pet may have changed it meanwhile');
});

test('a preset click discards unsent slider values and waits for the one in flight', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = (msg) => (msg.method === 'configure' ? undefined : hostState());
  const slider = new FakeElement(p.doc, 'input');
  slider.id = 'gp-glass-slider';
  slider.type = 'range';
  for (const value of ['60', '70']) { slider.value = value; p.pane().fire('input', slider); }
  const preset = new FakeElement(p.doc, 'button');
  preset.setAttribute('data-gp-glass-preset', 'classic');
  p.pane().fire('click', preset);
  await p.tick(200);
  assert.deepEqual(p.configures(), [{ glassTransparency: 60 }]);
  await p.reply(p.sent.findIndex((m) => m.method === 'configure'), { ok: false, error: 'x' });
  await p.tick(200);
  assert.deepEqual(p.configures(), [{ glassTransparency: 60 }, { glassPreset: 'classic' }]);
});

function glassControls(p: ReturnType<typeof mountPane>) {
  p.page.respond = (msg) => (msg.method === 'configure' ? undefined : hostState());
  const slider = new FakeElement(p.doc, 'input');
  slider.id = 'gp-glass-slider';
  slider.type = 'range';
  return {
    slide: (value: number, type = 'input') => { slider.value = String(value); p.pane().fire(type, slider); },
    preset: (id: string) => {
      const el = new FakeElement(p.doc, 'button');
      el.setAttribute('data-gp-glass-preset', id);
      p.pane().fire('click', el);
    },
    answer: async (n: number, payload: unknown = { ok: true }) => {
      await p.reply(p.sent.indexOf(p.sent.filter((m) => m.method === 'configure')[n]), payload);
      await p.tick(200);
    },
  };
}

for (const outcome of [{ ok: true }, { ok: false, error: 'x' }]) {
  test(`a slider value newer than a waiting preset is sent after it (preset ok: ${outcome.ok})`, async (t) => {
    const p = mountPane(t);
    await p.openTab();
    const g = glassControls(p);
    g.slide(60);
    g.preset('classic');
    g.slide(65);
    g.slide(70, 'change');
    await p.tick(200);
    assert.deepEqual(p.configures(), [{ glassTransparency: 60 }]);
    await g.answer(0);
    assert.deepEqual(p.configures().slice(1), [{ glassPreset: 'classic' }]);
    await g.answer(1, outcome);
    assert.deepEqual(p.configures().slice(2), [{ glassTransparency: 70 }]);
    await g.answer(2);
    assert.equal(p.configures().length, 3);
  });
}

test('a preset in flight without earlier slider use also holds back slider values, and only the last waiting preset is sent', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const g = glassControls(p);
  const presets = [...p.pane().innerHTML.matchAll(/data-gp-glass-preset="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(presets.length >= 3);
  for (const id of presets.slice(0, 3)) g.preset(id);
  g.slide(70, 'change');
  await p.tick(200);
  assert.deepEqual(p.configures(), [{ glassPreset: presets[0] }]);
  await g.answer(0);
  assert.deepEqual(p.configures().slice(1), [{ glassPreset: presets[2] }]);
  await g.answer(1);
  assert.deepEqual(p.configures().slice(2), [{ glassTransparency: 70 }]);
});

test('refresh reports success only when the state was read', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = () => ({ ok: false, error: '讀取失敗原因' });
  p.pane().fire('click', p.button('refresh'));
  await p.flush();
  assert.match(p.toast(), /gp-toast-err.*讀取失敗原因/);
  p.page.respond = () => hostState();
  p.pane().fire('click', p.button('refresh'));
  await p.flush();
  assert.match(p.toast(), /狀態已刷新/);
});

test('two unanswered polls mark the host offline and the next answer clears it', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = () => undefined;
  await p.tick(5000);
  await p.tick(8000);
  assert.doesNotMatch(p.pane().innerHTML, /已離線/);
  await p.tick(5000);
  await p.tick(8000);
  assert.match(p.pane().innerHTML, /桌寵背景服務已離線/);
  assert.doesNotMatch(p.pane().innerHTML, /運行中/);
  p.page.respond = () => hostState();
  await p.tick(5000);
  await p.tick(5000);
  assert.doesNotMatch(p.pane().innerHTML, /已離線/);
  assert.match(p.pane().innerHTML, /運行中/);
});

test('an offline transition missed while the directory input had focus is shown after blur', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const input = new FakeElement(p.doc, 'input');
  input.id = 'gp-source-dir-input';
  input.focus();
  p.page.respond = () => undefined;
  for (let i = 0; i < 8; i++) await p.tick(5000);
  assert.doesNotMatch(p.pane().innerHTML, /已離線/);
  p.doc.activeElement = null;
  for (let i = 0; i < 4; i++) await p.tick(5000);
  assert.match(p.pane().innerHTML, /桌寵背景服務已離線/);
  const writes = p.pane().htmlWrites;
  for (let i = 0; i < 4; i++) await p.tick(5000);
  assert.equal(p.pane().htmlWrites, writes);
});

test('missed polls during a hot action do not mark the host offline', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = () => undefined;
  p.pane().fire('click', p.button('hot-restart'));
  for (let i = 0; i < 5; i++) await p.tick(5000);
  assert.doesNotMatch(p.pane().innerHTML, /已離線/);
});

test('hot update stores an unsaved directory first and never sends one itself', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const input = new FakeElement(p.doc, 'input');
  input.id = 'gp-source-dir-input';
  input.value = 'D:\\draft';
  p.pane().fire('input', input);
  p.page.respond = (msg) => (msg.method === 'setSourceDir' ? { ok: false, error: '來源目錄不存在' } : hostState());
  p.pane().fire('click', p.button('hot-update'));
  await p.flush();
  assert.equal(p.sent.some((m) => m.method === 'hotUpdate'), false);
  assert.match(p.pane().innerHTML, /來源目錄不存在/);

  p.page.respond = (msg) => (msg.method === 'getState' ? hostState({ sourceDir: 'D:\\draft' }) : { ok: true, sourceDir: 'D:\\draft' });
  p.pane().fire('click', p.button('hot-update'));
  await p.flush();
  const methods = p.sent.map((m) => m.method);
  assert.ok(methods.lastIndexOf('setSourceDir') < methods.indexOf('hotUpdate'));
  assert.deepEqual(p.sent.find((m) => m.method === 'hotUpdate')!.params, { force: false });
});

test('an unchanged update and a pending supervisor restart are explained', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  const act = async (result: Record<string, unknown>) => {
    p.page.respond = (msg) => (msg.method === 'getState' ? hostState() : { ok: true, ...result });
    p.pane().fire('click', p.button('hot-update'));
    await p.flush();
    return p.pane().innerHTML;
  };
  assert.match(await act({ noChanges: true, changedFiles: [] }), /已是最新版本，桌寵未重啟/);
  const restarted = await act({ hostRestartRequired: true });
  assert.match(restarted, /背景同步並熱更新完成/);
  assert.match(restarted, /部分更新要重新啟動 Antigravity 後才會生效/);
});

test('a hot action may take 40 seconds before the pane gives up', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.page.respond = (msg) => (msg.method === 'getState' ? hostState() : undefined);
  p.pane().fire('click', p.button('hot-update'));
  await p.tick(40_000);
  assert.doesNotMatch(p.pane().innerHTML, /操作未完成/);
  await p.reply(p.sent.findIndex((m) => m.method === 'hotUpdate'), { ok: true });
  assert.match(p.pane().innerHTML, /背景同步並熱更新完成/);
});

test('closed-pane mutations trigger at most one document scan per window and still mount the pane', async (t) => {
  const p = mountPane(t, { mounted: false });
  const before = p.doc.sidebarQueries;
  for (let i = 0; i < 100; i++) { p.page.mutate(); await p.tick(1); }
  assert.equal(p.doc.sidebarQueries, before);
  await p.tick(50);
  assert.equal(p.doc.sidebarQueries, before + 1);
  p.openDialog();
  p.page.mutate();
  await p.tick(150);
  assert.ok(p.pane());
});

test('the poll notices a dialog that closed without a mutation callback', async (t) => {
  const p = mountPane(t);
  await p.openTab();
  p.pane().parentElement!.isConnected = false;
  const sidebar = p.doc.sidebar!;
  (sidebar.closest('.settings-modal-container') as FakeElement).isConnected = false;
  p.doc.sidebar = null;
  await p.tick(5000);
  const count = p.sent.length;
  await p.tick(20000);
  assert.equal(p.sent.length, count);
  assert.equal(p.page.window.__gp_settings_tab_open, false);
});

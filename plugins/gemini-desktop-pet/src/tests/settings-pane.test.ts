import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { buildInjectedScript, DISPOSE_PANE_EXPR } from '../cdp-settings-bridge';

const PANE_SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', 'ui', 'antigravity-settings-pane.js'), 'utf8');
const SCRIPT = buildInjectedScript(PANE_SOURCE, { bootId: 'boot-1', buildHash: 'hash-1', version: '1.0.0' });

type Listener = (event: any) => void;

class Listeners {
  private readonly byType = new Map<string, Listener[]>();
  add(type: string, listener: Listener) {
    const list = this.byType.get(type) ?? [];
    if (!list.includes(listener)) this.byType.set(type, [...list, listener]);
  }
  remove(type: string, listener: Listener) {
    this.byType.set(type, (this.byType.get(type) ?? []).filter((item) => item !== listener));
  }
  fire(type: string, event: any = {}) {
    for (const listener of this.byType.get(type) ?? []) listener(event);
  }
}

/** Matches one compound selector such as `div.a.b`, `#id` or `[name^="value"]`. Combinators never match. */
function matchesSelector(element: FakeElement, selector: string): boolean {
  return selector.split(',').some((part) => {
    let rest = part.trim();
    while (rest) {
      const token = /^(?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:\^?="[^"]*")?\]|[a-z]+)/i.exec(rest)?.[0];
      if (!token) return false;
      rest = rest.slice(token.length);
      if (token[0] === '#') {
        if (element.id !== token.slice(1)) return false;
      } else if (token[0] === '.') {
        if (!element.className.split(/\s+/).includes(token.slice(1))) return false;
      } else if (token[0] === '[') {
        const [, name, operator, expected] = /^\[([\w-]+)(?:(\^?=)"([^"]*)")?\]$/.exec(token)!;
        const value = element.getAttribute(name);
        if (value === null) return false;
        if (operator === '=' && value !== expected) return false;
        if (operator === '^=' && !value.startsWith(expected)) return false;
      } else if (element.tagName !== token.toUpperCase()) return false;
    }
    return true;
  });
}

/** Just enough DOM for the pane. Assigning innerHTML creates only the controls that the tests look at. */
class FakeElement {
  readonly tagName: string;
  id = '';
  className = '';
  type = '';
  value = '';
  disabled = false;
  scrollTop = 0;
  textContent = '';
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly style = { setProperty() {} };
  readonly listeners = new Listeners();
  writes = 0;
  private readonly attributes = new Map<string, string>();
  private html = '';

  constructor(private readonly page: { activeElement: FakeElement | null }, tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get isConnected(): boolean {
    return this.tagName === 'HTML' || Boolean(this.parentElement?.isConnected);
  }
  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'type') return this.type || null;
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  appendChild(child: FakeElement) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((item) => item !== this);
    this.parentElement = null;
    const active = this.page.activeElement;
    if (active && !active.isConnected) this.page.activeElement = null;
  }
  focus() {
    this.page.activeElement = this;
  }
  matches(selector: string) {
    return matchesSelector(this, selector);
  }
  contains(element: FakeElement | null): boolean {
    return element !== null && (element === this || this.contains(element.parentElement));
  }
  closest(selector: string): FakeElement | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.add(type, listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.remove(type, listener);
  }
  get innerHTML() {
    return this.html;
  }
  set innerHTML(html: string) {
    this.html = html;
    this.writes += 1;
    for (const child of [...this.children]) child.remove();
    for (const [, tag, attributes] of html.matchAll(/<(div|span|select|input)\b([^>]*)>/g)) {
      const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1];
      const id = attribute('id');
      const status = attribute('data-status');
      if (!id && !status) continue;
      const child = new FakeElement(this.page, tag);
      child.id = id ?? '';
      child.className = attribute('class') ?? '';
      child.type = attribute('type') ?? '';
      if (status) child.setAttribute('data-status', status);
      this.appendChild(child);
    }
  }
}

/** The pane script in a page of its own, with a virtual clock and a host that answers through the CDP binding. */
function openPage({ parsed = true, root = parsed }: { parsed?: boolean; root?: boolean } = {}) {
  let now = 1_700_000_000_000;
  let nextTimer = 1;
  let timers: Array<{ id: number; at: number; every: number; run: () => void }> = [];
  const observers: Array<{ active: boolean; notify: () => void }> = [];
  const documentListeners = new Listeners();
  const windowListeners = new Listeners();
  const page = { activeElement: null as FakeElement | null };
  const hostState: Record<string, any> = {
    ok: true,
    running: true,
    hostPid: 1,
    childPid: 777,
    version: '1.0.0',
    buildHash: 'hash-1',
    bootId: 'boot-1',
    sourceDir: '',
    uiState: { settings: { size: 180 }, characters: [{ id: 'gemini-purple', name: 'Gemini' }], visible: true },
  };

  const document: any = {
    documentElement: null,
    head: null,
    body: null,
    visibilityState: 'visible',
    get activeElement() {
      return page.activeElement ?? document.body;
    },
    createElement: (tag: string) => new FakeElement(page, tag),
    getElementById: (id: string) => document.querySelector(`#${id}`),
    querySelector: (selector: string) => document.documentElement?.querySelector(selector) ?? null,
    querySelectorAll: (selector: string) => document.documentElement?.querySelectorAll(selector) ?? [],
    addEventListener: (type: string, listener: Listener) => documentListeners.add(type, listener),
    removeEventListener: (type: string, listener: Listener) => documentListeners.remove(type, listener),
  };
  const addTimer = (run: () => void, delay = 0, every = 0) => {
    timers.push({ id: nextTimer, at: now + delay, every, run });
    return nextTimer++;
  };
  const clearTimer = (id: number) => {
    timers = timers.filter((timer) => timer.id !== id);
  };
  const window: any = {
    document,
    setTimeout: (run: () => void, delay?: number) => addTimer(run, delay),
    setInterval: (run: () => void, delay: number) => addTimer(run, delay, delay),
    clearTimeout: clearTimer,
    clearInterval: clearTimer,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    MutationObserver: class {
      private readonly entry;
      constructor(callback: (records: unknown[]) => void) {
        this.entry = { active: false, notify: () => callback([]) };
        observers.push(this.entry);
      }
      observe() {
        this.entry.active = true;
      }
      disconnect() {
        this.entry.active = false;
      }
    },
    addEventListener: (type: string, listener: Listener) => windowListeners.add(type, listener),
    removeEventListener: (type: string, listener: Listener) => windowListeners.remove(type, listener),
  };
  window.window = window;

  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const mutated = () => {
    for (const observer of observers) if (observer.active) observer.notify();
  };
  const element = (tag: string, className = '', testId = '') => {
    const created = new FakeElement(page, tag);
    created.className = className;
    if (testId) created.setAttribute('data-testid', testId);
    return created;
  };

  const result = {
    window,
    page,
    hostState,
    /** Set to false to act as a host that is gone. */
    answering: true,
    /** Replies to every method except getState. */
    reply: { ok: true } as Record<string, unknown>,
    requests: [] as string[],
    observing: () => observers.filter((observer) => observer.active).length,
    byId: (id: string): FakeElement => document.getElementById(id),
    pane: (): FakeElement => document.getElementById('gp-settings-pane'),
    hasTab: () => Boolean(document.getElementById('gp-settings-nav-btn')),
    navStatus: () => document.querySelector('.gp-nav-dot')?.getAttribute('data-status'),
    toast: () => /role="status">([^<]*)</.exec(document.getElementById('gp-toast-slot')?.innerHTML ?? '')?.[1],
    inject: () => vm.runInContext(SCRIPT, window),
    finishParsing() {
      document.documentElement ??= element('html');
      if (!document.body) {
        document.body = element('body');
        document.documentElement.appendChild(document.body);
      }
      documentListeners.fire('DOMContentLoaded');
    },
    async advance(milliseconds: number) {
      const end = now + milliseconds;
      for (;;) {
        await settle();
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        if (next.every) next.at += next.every;
        else clearTimer(next.id);
        next.run();
      }
      now = end;
      await settle();
    },
    openDialog() {
      const dialog = element('div', 'settings-modal-container');
      const row = dialog.appendChild(element('div', 'relative flex w-full h-full'));
      const sidebar = row.appendChild(element('div', '', 'settings-sidebar'));
      row.appendChild(element('div'));
      const group = sidebar.appendChild(element('div')).appendChild(element('div'));
      group.appendChild(element('button', '', 'settings-nav-item-General'));
      document.body.appendChild(dialog);
      mutated();
      return () => {
        dialog.remove();
        mutated();
      };
    },
    clickSettingsButton: () =>
      documentListeners.fire('click', { target: element('button', '', 'settings-button') }),
    openTab: () => document.getElementById('gp-settings-nav-btn').listeners.fire('click', { preventDefault() {} }),
    act(name: string) {
      const button = element('button');
      button.setAttribute('data-gp-act', name);
      document.getElementById('gp-settings-pane').listeners.fire('click', { target: button });
    },
  };
  window.__gpSettingsCall = (payload: string) => {
    const { reqId, method } = JSON.parse(payload);
    result.requests.push(method);
    if (!result.answering) return;
    const answer = method === 'getState' ? structuredClone(hostState) : result.reply;
    setImmediate(() => window.__gpSettingsReply?.(reqId, answer));
  };
  vm.createContext(window);
  if (root) document.documentElement = element('html');
  if (parsed) result.finishParsing();
  return result;
}

for (const [name, options] of [
  ['before the document has a root element', { parsed: false, root: false }],
  ['before the document has a body', { parsed: false, root: true }],
] as const) {
  test(`the settings tab works when the script runs ${name}, as it does after a page reload`, async () => {
    const page = openPage(options);
    page.inject();
    // The bridge may evaluate the script again while the page is still loading.
    page.inject();
    page.finishParsing();
    assert.equal(page.observing(), 1, 'the page is not observed after it was parsed');

    page.clickSettingsButton();
    await page.advance(1000);
    const closeDialog = page.openDialog();
    await page.advance(1000);
    assert.equal(page.hasTab(), true, 'a dialog that renders late did not get the tab');

    page.openTab();
    await page.advance(100);
    closeDialog();
    await page.advance(1000);
    const polls = page.requests.length;
    await page.advance(20000);
    assert.equal(page.requests.length, polls, 'the pane still polls after the dialog was closed');
  });
}

test('removing the settings pane before the document is parsed leaves nothing behind', () => {
  const page = openPage({ parsed: false });
  page.inject();
  vm.runInContext(DISPOSE_PANE_EXPR, page.window);
  page.finishParsing();
  assert.equal(page.observing(), 0);
  assert.equal(page.window.__gpSettingsReply, undefined);
});

async function openSettingsTab() {
  const page = openPage();
  page.inject();
  page.openDialog();
  await page.advance(200);
  page.openTab();
  await page.advance(200);
  return page;
}

test('polling an unchanged state leaves the open settings tab alone', async () => {
  const page = await openSettingsTab();
  const pane = page.pane();
  const writes = pane.writes;
  const select = page.byId('gp-character-select');
  select.focus();
  await page.advance(15000);
  assert.equal(pane.writes, writes, 'the tab was rebuilt although nothing changed');
  assert.equal(page.page.activeElement, select);
});

test('an open dropdown survives a poll that brings a new state', async () => {
  const page = await openSettingsTab();
  const select = page.byId('gp-character-select');
  select.focus();
  page.hostState.pendingReceipts = 2;
  await page.advance(6000);
  assert.equal(select.isConnected, true, 'the dropdown was replaced while in use');
  page.page.activeElement = null;
  await page.advance(6000);
  assert.match(page.pane().innerHTML, /待確認送訊 2/);
});

test('a finished dropdown choice does not hold back later states', async () => {
  const page = await openSettingsTab();
  const select = page.byId('gp-character-select');
  select.setAttribute('data-gp-select', 'character');
  select.value = 'other';
  select.focus();
  page.reply = { ok: false, error: 'refused' };
  page.pane().listeners.fire('change', { target: select });
  await page.advance(1000);
  assert.equal(page.page.activeElement?.id, 'gp-character-select', 'keyboard focus was lost');
  page.hostState.pendingReceipts = 2;
  await page.advance(6000);
  assert.match(page.pane().innerHTML, /待確認送訊 2/);
});

test('a setting that the host refused is drawn back to its real value', async () => {
  const page = await openSettingsTab();
  const slider = page.byId('gp-scale-slider');
  const writes = page.pane().writes;
  page.reply = { ok: false, error: 'refused' };
  slider.focus();
  slider.value = '150';
  page.pane().listeners.fire('input', { target: slider });
  page.pane().listeners.fire('keyup', { target: slider });
  await page.advance(1000);
  assert.ok(page.pane().writes > writes, 'the slider still shows the refused value');
  assert.equal(page.page.activeElement?.id, 'gp-scale-slider', 'keyboard focus was lost');
});

test('a host that stopped answering is no longer shown as running', async () => {
  const page = await openSettingsTab();
  assert.equal(page.navStatus(), 'running');
  assert.match(page.pane().innerHTML, /運行中 · PID 777/);

  page.answering = false;
  page.act('refresh');
  await page.advance(8000);
  assert.equal(page.toast(), '橋接請求逾時，請稍後再試', 'a refresh without an answer was reported as done');

  await page.advance(20000);
  assert.equal(page.navStatus(), 'stopped');
  assert.doesNotMatch(page.pane().innerHTML, /運行中/);

  page.answering = true;
  page.act('refresh');
  await page.advance(100);
  assert.equal(page.navStatus(), 'running');
  assert.equal(page.toast(), '狀態已刷新');
});

test('one missed answer does not mark the pet as stopped', async () => {
  const page = await openSettingsTab();
  page.answering = false;
  await page.advance(4900);
  page.answering = true;
  await page.advance(20000);
  assert.equal(page.navStatus(), 'running');
});

test('a hot update that waits a minute for the new pet is not reported as failed', async () => {
  const page = await openSettingsTab();
  page.answering = false;
  page.act('hot-update');
  await page.advance(70000);
  assert.ok(page.requests.includes('hotUpdate'));
  assert.doesNotMatch(page.pane().innerHTML, /操作未完成/);
  await page.advance(30000);
  assert.match(page.pane().innerHTML, /操作未完成/);
});

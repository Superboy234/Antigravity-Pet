import {act, type ReactElement} from 'react';
import {fakeDom, FakeElement} from './dom';

type Invoke = (operation: string, value: any) => unknown;
class Observer { observe() {} disconnect() {} }

/** Mounts a view that measures and animates its own window. Every element has size zero,
 * nothing is scheduled for a frame, and `emit` stands for an event from the main process. */
export async function mountWindow(invoke: Invoke) {
  const listeners = new Map<string, Set<(value: any) => void>>();
  const mount = await fakeDom();
  const define = (name: string, get: (this: any) => unknown) =>
    Object.defineProperty(FakeElement.prototype, name, {configurable: true, get});
  define('dataset', () => ({}));
  define('children', function() { return this.childNodes.filter((node: unknown) => node instanceof FakeElement); });
  Object.assign(FakeElement.prototype, {
    focus() {}, setSelectionRange() {}, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}),
  });
  Object.assign(globalThis, {
    HTMLElement: class {}, Element: class {}, ResizeObserver: Observer, innerWidth: 0, innerHeight: 0,
    matchMedia: () => ({matches: true}), getComputedStyle: () => ({}),
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    pet: {
      invoke: async (operation: string, value: unknown) => invoke(operation, value),
      on: (event: string, listener: (value: any) => void) => {
        const all = listeners.get(event) ?? new Set();
        listeners.set(event, all.add(listener));
        return () => all.delete(listener);
      },
      onFileTransfer: () => () => {},
    },
  });
  const view = mount();
  const settle = (change: () => unknown) => act(async () => { await change(); });
  return {
    ...view, settle,
    render: (element: ReactElement) => view.render(element),
    emit: (event: string, value?: unknown) => settle(() => listeners.get(event)?.forEach(listener => listener(value))),
    press: (label: string) => settle(() => view.host.all('BUTTON').find(button => button.props['aria-label'] === label)!.props.onClick({})),
    // Counted, because a failed assertion on an element would print the whole React tree.
    fields: () => view.host.all('TEXTAREA').length,
    field: () => view.host.all('TEXTAREA')[0] as FakeElement | undefined,
    alerts: () => view.host.all('P').filter(node => node.props.role === 'alert').map(node => node.textContent),
  };
}

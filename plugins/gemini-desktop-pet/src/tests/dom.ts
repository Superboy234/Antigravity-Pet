import {act, type ReactElement} from 'react';

/** The few DOM parts that react-dom needs to mount a view in node:test. Events go through the React props. */
class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  nodeValue = '';
  constructor(readonly nodeType: number, readonly ownerDocument: FakeNode | null) {}
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(node => node.textContent).join(''); }
  set textContent(value: string) {
    if (this.nodeType === 3) { this.nodeValue = value; return; }
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (value) this.appendChild(text(value));
  }
  appendChild(child: FakeNode) { return this.insertBefore(child, null); }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  contains(node: FakeNode | null) {
    for (; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  getRootNode() { return this.ownerDocument; }
  addEventListener() {}
  removeEventListener() {}
}
export class FakeElement extends FakeNode {
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  readonly style = {setProperty() {}};
  readonly nodeName: string;
  attributes: Record<string, string> = {};
  scrollHeight = 0;
  scrollTop = 0;
  clientHeight = 0;
  constructor(readonly tagName: string) {
    super(1, fakeDocument);
    this.nodeName = tagName;
  }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  get options() { return this.all('OPTION'); }
  all(tag: string): FakeElement[] {
    return this.childNodes.flatMap(node => node instanceof FakeElement ? [...(node.tagName === tag ? [node] : []), ...node.all(tag)] : []);
  }
  get props(): Record<string, any> {
    return (this as any)[Object.keys(this).find(key => key.startsWith('__reactProps$'))!];
  }
}
const fakeDocument = new FakeNode(9, null);
const text = (value: string) => Object.assign(new FakeNode(3, fakeDocument), {nodeValue: value});
const element = (tag: string) => new FakeElement(tag.toUpperCase());
class Unused {}

/** Installs the globals before react-dom loads, then mounts views into a detached host. */
export async function fakeDom() {
  const body = element('body');
  Object.assign(fakeDocument, {createElement: element, createElementNS: (_: string, tag: string) => element(tag),
    createTextNode: text, defaultView: globalThis, body, documentElement: body, activeElement: body, hasFocus: () => true});
  Object.assign(globalThis, {window: globalThis, document: fakeDocument, IS_REACT_ACT_ENVIRONMENT: true,
    HTMLIFrameElement: Unused, HTMLTextAreaElement: Unused, HTMLInputElement: Unused,
    addEventListener() {}, removeEventListener() {}});
  const {createRoot} = await import('react-dom/client');
  const settle = (change: () => unknown) => act(async () => { await change(); });
  return () => {
    const host = element('div');
    const root = createRoot(host as never);
    return {
      host,
      render: (view: ReactElement) => settle(() => root.render(view)),
      click: (label: string) => settle(() => host.all('BUTTON').find(button => button.textContent === label)!.props.onClick({})),
      type: (field: FakeElement, value: string) => settle(() => field.props.onChange?.({target: {value}})),
      submit: (field: FakeElement) => settle(() => {
        let form: FakeNode | null = field;
        while (form && (form as FakeElement).tagName !== 'FORM') form = form.parentNode;
        return (form as FakeElement).props.onSubmit({preventDefault() {}, currentTarget: form});
      }),
      unmount: () => settle(() => root.unmount()),
    };
  };
}

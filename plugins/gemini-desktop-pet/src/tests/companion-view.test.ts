import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CompanionView} from '../companion-view';
import {initialCompanion, type CompanionView as Snapshot} from '../companion/core';
import {fakeDom, FakeElement} from './dom';

// The chat page anchors its scroll position on the first article and follows size changes.
Object.assign(FakeElement.prototype, {querySelector(this: FakeElement, tag: string) { return this.all(tag.toUpperCase())[0] ?? null; }});
Object.assign(globalThis, {ResizeObserver: class { observe() {} disconnect() {} }});

const snapshot = (extra: Partial<Snapshot> = {}): Snapshot => ({
  settings: initialCompanion().settings, selected: 'chat-a', draft: '', conversationBusy: false, canSend: true, canRemove: true,
  conversations: [{slot: 'chat-a', title: 'A'}], turns: [], hasOlder: false, memories: [], ...extra,
});
const render = (data: Snapshot) => renderToStaticMarkup(createElement(CompanionView, {data, sendKey: 'enter'}));

test('the chat page says where to sync the persona when that is what blocks sending', () => {
  const blocked = snapshot({canSend: false, sendBlocked: 'persona-not-written'});
  assert.match(render(blocked), /角色設定尚未同步.*陪伴設定.*儲存並同步角色指引/);
  assert.doesNotMatch(render(snapshot()), /角色設定尚未同步/);
  assert.doesNotMatch(render({...blocked, selected: undefined}), /角色設定尚未同步/);
});

/** Mounts the real view. `calls` holds what it asked the main process to do; broadcasts only come from `update`. */
async function mountView(data: Snapshot) {
  const calls: Array<{operation: string; value: any}> = [];
  Object.assign(globalThis, {pet: {invoke: async (operation: string, value: unknown) => {
    if (operation !== 'companion-editing') calls.push({operation, value});
  }}});
  const view = (await fakeDom())();
  const update = (change: Partial<Snapshot>) => {
    data = {...data, ...change};
    return view.render(createElement(CompanionView, {data, sendKey: 'enter'}));
  };
  await update({});
  return {...view, calls, update, field: () => view.host.all('TEXTAREA')[0]};
}

test('text typed since the last broadcast survives a tab switch, and a sent message does not come back', async () => {
  const view = await mountView(snapshot());
  await view.type(view.field(), '還沒廣播的草稿');
  await view.click('記憶');
  await view.click('對話');
  assert.equal(view.field().props.value, '還沒廣播的草稿');

  // Another chat starts from its own saved draft.
  await view.update({selected: 'chat-b', draft: 'B 的草稿'});
  assert.equal(view.field().props.value, 'B 的草稿');
  await view.update({selected: 'chat-a', draft: '還沒廣播的草稿'});
  assert.equal(view.field().props.value, '還沒廣播的草稿');

  // The reply is confirmed while another tab is open.
  await view.submit(view.field());
  assert.deepEqual(view.calls.at(-1), {operation: 'companion-send', value: {id: 'chat-a', text: '還沒廣播的草稿'}});
  await view.update({pending: 'sending', canSend: false});
  await view.click('記憶');
  await view.update({pending: undefined, canSend: true, draft: ''});
  await view.click('對話');
  assert.equal(view.field().props.value, '');
  await view.unmount();
});

test('unsaved persona instructions survive a tab switch until they are saved', async () => {
  const settings = {...initialCompanion().settings, instructions: '原本的指引'};
  const view = await mountView(snapshot({settings}));
  await view.click('陪伴設定');
  await view.type(view.field(), '還沒儲存的指引');
  await view.click('對話');
  await view.click('陪伴設定');
  assert.equal(view.field().props.value, '還沒儲存的指引');
  assert.equal(view.calls.length, 0);

  await view.submit(view.field());
  assert.deepEqual(view.calls, [{operation: 'companion-configure', value: {instructions: '還沒儲存的指引'}}]);
  await view.update({settings: {...settings, instructions: '還沒儲存的指引'}});
  assert.equal(view.field().props.value, '還沒儲存的指引');
  // Nothing is unsaved now, so the field follows the settings again.
  await view.update({settings: {...settings, instructions: '另一份指引'}});
  assert.equal(view.field().props.value, '另一份指引');
  await view.unmount();
});

test('an unsaved memory edit survives a tab switch until the memory changes', async () => {
  const memory = {id: 'memory-a', text: '我喜歡雨天', kind: 'preference' as const, revision: 1,
    source: {conversationId: 'conversation-a', turnId: 'turn-a'}};
  const view = await mountView(snapshot({memories: [memory]}));
  const text = () => view.host.all('INPUT').find(input => input.props.name === 'memory')!;
  await view.click('記憶');
  await view.type(text(), '我喜歡聽雨聲');
  await view.click('對話');
  await view.click('記憶');
  assert.equal(text().props.defaultValue, '我喜歡聽雨聲');
  await view.update({memories: [{...memory, text: '我喜歡晴天', revision: 2}]});
  assert.equal(text().props.defaultValue, '我喜歡晴天');
  await view.unmount();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CompanionView} from '../companion-view';
import {initialCompanion, type CompanionView as Snapshot} from '../companion/core';
import {fakeDom} from './dom';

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

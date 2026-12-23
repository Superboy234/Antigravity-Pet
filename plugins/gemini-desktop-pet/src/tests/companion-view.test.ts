import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CompanionView} from '../companion-view';
import {initialCompanion, type CompanionView as Snapshot} from '../companion/core';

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

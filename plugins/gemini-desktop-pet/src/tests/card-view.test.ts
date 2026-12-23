import assert from 'node:assert/strict';
import test from 'node:test';
import {cardStack,dismissedAfter,expandedStackShown,frontCardSwipeAttrs,isDismissed,trackListScroll} from '../card-logic';
import type {ActivityItem} from '../card-view';

const card = (cid:string, extra:Partial<ActivityItem>={}):ActivityItem => ({cid,status:'working',title:cid,...extra});
const permission = (cid:string):ActivityItem => card(cid,{status:'waiting',question:{
  cid,id:'q1',question:'Run this command?',permissionTarget:'npm test',
  options:[{id:'allow',text:'Allow once'},{id:'deny',text:'Deny'}],
}});

test('the expanded list never takes the place of a question or permission card at the front', () => {
  // Its rows have no answer buttons, so a permission prompt would lose Allow / Deny.
  assert.equal(expandedStackShown(true,[permission('a'),card('b')],false), false);
  assert.equal(cardStack([permission('a'),card('b')],[],0).expand, 'none');
  assert.equal(cardStack([permission('a'),card('b')],[],2).expand, 'notifications');
  assert.equal(expandedStackShown(true,[card('a'),permission('b')],false), true);
  assert.equal(expandedStackShown(true,[card('a'),card('b')],true), false);
  assert.equal(expandedStackShown(true,[card('a')],false), false);
  assert.equal(expandedStackShown(false,[card('a'),card('b')],false), false);
});

test('expanding a collapsed card stack opens notifications from the badge count alone', () => {
  // Broadcasts to a collapsed card window carry noticeCount and an empty notice list.
  assert.equal(cardStack([card('a')],[],3).expand, 'notifications');
  assert.equal(cardStack([card('a'),card('b')],[],0).expand, 'stack');
  assert.equal(cardStack([card('a')],[],0).expand, 'none');
});

test('several activities open their list even while notices are unread', () => {
  // The bell opens the notices; only the card stack opens the activity list.
  assert.equal(cardStack([card('a'),card('b')],[],1).expand, 'stack');
  assert.equal(cardStack([card('a'),card('b'),card('c',{status:'done'})],['c'],1).expand, 'stack');
});

test('the stack counts a loaded notice once per conversation that has no card', () => {
  assert.equal(cardStack([card('a'),card('b')],['b','c','c'],3).total, 3);
  assert.equal(cardStack([card('a')],[],3).total, 1);
});

test('swipe state never hides or unregisters a permission front card', () => {
  const leftover = {swiping:true,exiting:true};
  assert.deepEqual(frontCardSwipeAttrs(leftover,true), {
    'data-glass-id':'activity-front','data-swiping':undefined,'data-dismissing':undefined,
  });
  assert.deepEqual(frontCardSwipeAttrs(leftover,false), {
    'data-glass-id':undefined,'data-swiping':'true','data-dismissing':'true',
  });
  assert.deepEqual(frontCardSwipeAttrs({swiping:false,exiting:false},false), {
    'data-glass-id':'activity-front','data-swiping':undefined,'data-dismissing':undefined,
  });
});

test('a list that has just been shown is at the top, whatever the previous list was scrolled to', () => {
  // Wheel up collapses the list only at the top.
  const scrolled = trackListScroll({list:'notices',top:0},'notices',300);
  assert.equal(scrolled.top, 300);
  assert.equal(trackListScroll(scrolled,'notices').top, 300);
  const closed = trackListScroll(scrolled,null);
  assert.equal(trackListScroll(closed,'notices').top, 0);
  assert.equal(trackListScroll(scrolled,'activities').top, 0);
});

test('dismissing a card hides only that alert, not a later one that looks the same', () => {
  const waiting = card('x',{status:'waiting',caption:'needs attention'});
  const dismissed = dismissedAfter({},[waiting],waiting);
  assert.equal(isDismissed(dismissed,waiting), true);
  assert.equal(isDismissed(dismissedAfter(dismissed,[waiting]),waiting), true);
  assert.equal(isDismissed(dismissedAfter(dismissed,[card('x')]),waiting), false);
  assert.equal(isDismissed(dismissedAfter(dismissed,[card('y')]),waiting), false);
  assert.equal(dismissedAfter(dismissed,[waiting,card('y')]), dismissed);
});

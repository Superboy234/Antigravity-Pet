import assert from 'node:assert/strict';
import test from 'node:test';
import {cardStack,expandedStackShown,frontCardSwipeAttrs,type ActivityItem} from '../card-view';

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
  assert.equal(cardStack([card('a'),card('b')],[],1).expand, 'notifications');
  assert.equal(cardStack([card('a'),card('b')],[],0).expand, 'stack');
  assert.equal(cardStack([card('a')],[],0).expand, 'none');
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

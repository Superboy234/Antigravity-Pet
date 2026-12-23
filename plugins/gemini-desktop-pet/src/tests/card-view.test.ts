import assert from 'node:assert/strict';
import test from 'node:test';
import {frontCardSwipeAttrs} from '../card-view';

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

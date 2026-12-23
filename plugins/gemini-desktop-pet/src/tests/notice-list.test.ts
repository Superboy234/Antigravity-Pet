import assert from 'node:assert/strict';
import test from 'node:test';
import {SWIPE_REST,swipeTransition,type SwipeEvent,type SwipeState} from '../notice-list';

const run = (events:SwipeEvent[], from:SwipeState=SWIPE_REST) =>
  events.reduce((state,event) => swipeTransition(state,event), from);

test('a swipe that exits returns to rest once the dismissal has been delivered', () => {
  const exiting = run([{type:'start'},{type:'move',offset:240},{type:'exit',width:330}]);
  assert.deepEqual(exiting, {offset:358,swiping:false,exiting:true});
  assert.deepEqual(swipeTransition(exiting,{type:'dismissed'}), SWIPE_REST);
});

test('replacing the swiped element clears a drag or an exit in progress', () => {
  const dragging = run([{type:'start'},{type:'move',offset:90}]);
  assert.deepEqual(dragging, {offset:90,swiping:true,exiting:false});
  assert.deepEqual(swipeTransition(dragging,{type:'target'}), SWIPE_REST);
  assert.deepEqual(run([{type:'exit',width:330},{type:'target'}]), SWIPE_REST);
});

test('settling keeps an exit hidden until delivery, and events that change nothing keep the state object', () => {
  const exiting = run([{type:'exit',width:120}]);
  assert.deepEqual(swipeTransition(exiting,{type:'settle'}), {offset:0,swiping:false,exiting:true});
  assert.equal(swipeTransition(SWIPE_REST,{type:'settle'}), SWIPE_REST);
  assert.equal(swipeTransition(SWIPE_REST,{type:'dismissed'}), SWIPE_REST);
  const moved = run([{type:'start'},{type:'move',offset:12}]);
  assert.equal(swipeTransition(moved,{type:'move',offset:12}), moved);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {PetClicks} from '../pet-click';

test('a single touch settles once and a nearby double click opens Antigravity without a touch', context => {
  context.mock.timers.enable({apis:['setTimeout']});
  const gestures = new PetClicks();
  const actions: string[] = [];
  const release = (press:number, at:number, clientX=10) => gestures.accept(press, {
    at, clientX, clientY:10, point:{x:0.1,y:0.1},
  }, () => actions.push('touch'), () => actions.push('open'));

  release(gestures.begin(), 0);
  context.mock.timers.tick(259);
  assert.deepEqual(actions, []);
  context.mock.timers.tick(1);
  assert.deepEqual(actions, ['touch']);

  release(gestures.begin(), 1000);
  context.mock.timers.tick(200);
  release(gestures.begin(), 1200, 12);
  context.mock.timers.tick(260);
  assert.deepEqual(actions, ['touch', 'open']);

  release(gestures.begin(), 2000);
  release(gestures.begin(), 2150, 22);
  context.mock.timers.tick(260);
  assert.deepEqual(actions, ['touch', 'open', 'touch', 'touch']);

  // Clicks spaced beyond 260ms settle independently as two touches.
  release(gestures.begin(), 3000);
  context.mock.timers.tick(260);
  release(gestures.begin(), 3300, 10);
  context.mock.timers.tick(260);
  assert.deepEqual(actions, ['touch', 'open', 'touch', 'touch', 'touch', 'touch']);
});

test('drag or capture cancellation clears a pending touch and rejects stale releases', context => {
  context.mock.timers.enable({apis:['setTimeout']});
  const gestures = new PetClicks();
  let actions = 0;
  const release = (press:number, at:number) => gestures.accept(press, {
    at, clientX:10, clientY:10, point:{x:0.1,y:0.1},
  }, () => actions++, () => actions++);

  release(gestures.begin(), 0);
  const drag = gestures.begin();
  context.mock.timers.tick(400);
  gestures.reject(drag);
  release(drag, 300);
  context.mock.timers.tick(260);
  assert.equal(actions, 0);

  const first = gestures.begin();
  const second = gestures.begin();
  release(first, 1000);
  context.mock.timers.tick(400);
  release(second, 1200);
  context.mock.timers.tick(260);
  assert.equal(actions, 1);
});

for (const middle of ['click', 'drag']) {
  test(`a delayed ${middle} result settles only presses through its own release`, context => {
    context.mock.timers.enable({apis:['setTimeout']});
    const gestures = new PetClicks();
    const actions: string[] = [];
    const release = (press:number, at:number) => gestures.accept(press, {
      at, clientX:10, clientY:10, point:{x:0.1,y:0.1},
    }, () => actions.push('touch'), () => actions.push('open'));

    release(gestures.begin(), 0);
    const second = gestures.begin();
    // Main-process drag-end replies can arrive after another pointerdown.
    const third = gestures.begin();
    if (middle === 'click') release(second, 100);
    else gestures.reject(second);
    assert.equal(release(third, 200), true);
    context.mock.timers.tick(260);
    assert.deepEqual(actions, middle === 'click' ? ['open', 'touch'] : ['touch']);
  });
}

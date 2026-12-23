'use strict';
// GEMINI_PET_QA_TIMEOUT_SCALE stretches watchdogs and waits on a busy machine.
// Assertions, budgets and measured limits must not use it.
const scale = Number(process.env.GEMINI_PET_QA_TIMEOUT_SCALE || 1);
if (!(scale >= 1 && scale <= 100)) throw Error('GEMINI_PET_QA_TIMEOUT_SCALE must be a number from 1 to 100');
let running = 'start';
const scaled = ms => ms * scale;
const step = name => { running = name; };
const timeout = what => Error('Timeout waiting for ' + what + ' during: ' + running);

function watchdog(ms, expire) {
  const timer = setTimeout(() => expire('Timed out after ' + scaled(ms) + ' ms during: ' + running), scaled(ms));
  timer.unref();
  return timer;
}
module.exports = {scale, scaled, step, timeout, watchdog};

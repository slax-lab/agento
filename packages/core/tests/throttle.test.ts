import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { leadingThrottle, type ThrottleState } from '../src/throttle';

test('first call runs immediately, later calls coalesce into one trailing run', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  try {
    let calls = 0; const run = leadingThrottle(() => calls++, 40);
    run(); assert.equal(calls, 1);
    mock.timers.tick(10); run(); run(); run(); assert.equal(calls, 1);
    mock.timers.tick(29); assert.equal(calls, 1);
    mock.timers.tick(1); assert.equal(calls, 2);
    mock.timers.tick(100); assert.equal(calls, 2);
    run(); assert.equal(calls, 3);
  } finally { mock.timers.reset(); }
});

test('continuous stream publishes at most once per window', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    let calls = 0; const run = leadingThrottle(() => calls++, 40);
    for (let i = 0; i < 200; i++) { run(); mock.timers.tick(1); }
    mock.timers.tick(40);
    assert.ok(calls >= 5 && calls <= 6, String(calls));
  } finally { mock.timers.reset(); }
});

test('shared state lets the owner cancel the trailing run and records external publishes', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000 });
  try {
    let calls = 0; const state: ThrottleState = { last: 0 }, run = leadingThrottle(() => calls++, 40, Date.now, state);
    run(); run(); assert.ok(state.timer);
    clearTimeout(state.timer); state.timer = undefined;
    mock.timers.tick(100); assert.equal(calls, 1);
    state.last = Date.now(); run(); assert.equal(calls, 1);
    mock.timers.tick(40); assert.equal(calls, 2);
  } finally { mock.timers.reset(); }
});

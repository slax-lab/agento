import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Board } from '../src/store.mjs';
import { followRuns } from '../src/tracking.mjs';
import { sourceRegistry, sourceOf, binding } from '../src/rule-sources.mjs';

const wait = async (test: () => boolean) => {
  for (let n = 0; n < 120; n++) {
    if (test()) return;
    await sleep(20);
  }
  assert.fail('event never arrived');
};
function feed() {
  const queue: any[] = [];
  let wake: (() => void) | undefined;
  return {
    push(value: unknown) {
      queue.push(value);
      wake?.();
    },
    async *read(signal: AbortSignal) {
      const stop = () => wake?.();
      signal.addEventListener('abort', stop);
      try {
        while (!signal.aborted) {
          if (queue.length) yield queue.shift();
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      } finally {
        signal.removeEventListener('abort', stop);
      }
    },
  };
}
const sid = 'agent-connect-' + '1'.repeat(64);
const msg = { type: 'user/message', seq: 1, data: { source: { rpcId: 'request' }, content: [] } };
const snapshot = { type: 'snapshot', cursor: 1, records: [{ event: msg }], projections: { values: {} } };
function setup(t: any) {
  const b = new Board(':memory:');
  const life = new AbortController(),
    log = feed(),
    ctrl = feed();
  let opened = 0,
    closed = 0,
    native: any;
  const routes = {
    async *follow(_: unknown, req: any, sig: AbortSignal) {
      opened++;
      try {
        assert.equal(req.address.sessionId, sid);
        yield snapshot;
        yield* log.read(sig);
      } finally {
        closed++;
      }
    },
    control: (_: unknown, sig: AbortSignal) => ctrl.read(sig),
  };
  const ctx: any = {
    on: (_: string, fn: any) => {
      native = fn;
    },
    get: () => ({ session: { routes } }),
    sessionController: { control: () => {} },
    logger: { warn: () => {} },
  };
  const tick = followRuns(ctx, b, life.signal);
  t.after(() => {
    life.abort();
    b.db.close();
  });
  b.edit({ title: 'test', stage: 'todo' });
  const start = (remote = true) =>
    b.tx(() => {
      const c = b.card(1);
      c.run = {
        sessionId: remote ? sid : 'local',
        key: 'request',
        live: true,
        deviceId: remote ? 'dev' : '',
        status: '已入队',
        at: Date.now(),
      };
      b.save(c, 'start');
    });
  return { ctx, b, life, tick, log, ctrl, start, native, stats: () => [opened, closed] };
}
test('Kanban consumes hidden remote turns once, receives pending controls and leaves acceptance to the owner', async (t) => {
  const { b, ctrl, log, start, stats, tick } = setup(t);
  start();
  await wait(() => b.card(1).run.status === '执行中');
  for (let i = 0; i < 5; i++) tick();
  ctrl.push({
    type: 'projection',
    sessionId: sid,
    changes: [{ key: 'agentConnectPending', val: 'approval' }],
  });
  await wait(() => b.card(1).run.status === '待回答');
  assert.deepEqual(stats(), [1, 0]);
  log.push({ type: 'event', event: { type: 'step/start', seq: 2, data: {} } });
  log.push({ type: 'event', event: { type: 'turn/end', seq: 2, data: { reason: { kind: 'failed' } } } });
  log.push({ type: 'event', event: { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } } });
  await wait(() => b.card(1).run.status === 'Agent 已回复' && stats()[1] === 1);
  assert.equal(b.card(1).stage, 'todo');
  assert.equal(b.card(1).run.live, false);
  assert.deepEqual(stats(), [1, 1]);
  assert.equal(b.listeners.size, 1);
});
test('an interrupted sequence recovers from a snapshot and releases on detach', async (t) => {
  const { b, log, stats, tick, start } = setup(t);
  start();
  await wait(() => b.card(1).run.status === '执行中');
  log.push({ type: 'event', event: { type: 'turn/end', seq: 4, data: { reason: { kind: 'completed' } } } });
  await wait(() => stats()[1] === 1);
  tick();
  await wait(() => stats()[0] === 2);
  assert.notEqual(b.card(1).stage, 'review');
  b.tx(() => {
    const c = b.card(1);
    c.run.live = false;
    b.save(c, 'stop');
  });
  await wait(() => stats()[1] === 2);
});
test('DSH native events update a running board even without the legacy page API', async (t) => {
  const { ctx, b, start, native, stats } = setup(t);
  let pending = false;
  ctx.sessionController.state = () => ({ pendingInput: pending ? ['pending'] : [] });
  ctx.sessionController.events = () => snapshot;
  start(false);
  await wait(() => b.card(1).run.status === '执行中');
  pending = true;
  native({ id: 'local' }, { type: 'step/start' });
  await wait(() => b.card(1).run.status === '待回答');
  assert.deepEqual(stats(), [0, 0]);
});
test('board waiters only wake on committed transactions and release on cancellation', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const life = new AbortController();
  const first = b.wait(b.revision, life.signal);
  assert.throws(() =>
    b.tx(() => {
      throw Error('no');
    }),
  );
  assert.equal(b.listeners.size, 1);
  b.edit({ title: 'commit', stage: 'todo' });
  await first;
  assert.equal(b.listeners.size, 0);
  const second = b.wait(b.revision, life.signal);
  life.abort();
  await second;
  assert.equal(b.listeners.size, 0);
});
test('source registry rejects ambiguous sources and never classifies private bot sessions as rules', () => {
  const def = { id: 'next', label: 'Next', match: () => true, binding: () => 'read' };
  assert.throws(() => sourceRegistry([def, def]));
  assert.equal(sourceRegistry([def, { ...def, id: 'other' }]).sourceOf({}), undefined);
  assert.equal(sourceOf({ kind: 'message', shared: true }), undefined);
  assert.equal(sourceOf({ kind: 'github', pr: true }), 'pr');
  assert.equal(binding({}, 'unknown', {}), undefined);
});

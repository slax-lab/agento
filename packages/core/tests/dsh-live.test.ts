import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DSHLive } from '../src/dsh-live';
function setup() {
  const calls: any[] = [],
    frames: any[] = [];
  const live = new DSHLive({ rpc: async (_method: string, p: any) => calls.push(p) } as any);
  const stop = live.watch('s', (v) => frames.push(v));
  live.event({ type: 'ready', clientId: 'c' });
  return { calls, live, frames, stop };
}
const ask = {
  type: 'waterfall',
  event: 'approval/request',
  agentId: 's',
  eventId: 'e',
  request: { toolName: 'Bash', reason: 'test' },
};
test('DSH binds approval to the actual event, stream and subscribed session', async () => {
  const { live, calls, frames, stop } = setup();
  live.event(ask);
  live.event(ask);
  assert.equal(frames.length, 1);
  await assert.rejects(live.answer('else', 'e', { decision: 'approved' }));
  await assert.rejects(live.answer('s', 'e', { decision: 'approved', scope: 'session' }));
  assert.equal(calls.length, 0);
  await live.answer('s', 'e', { decision: 'approved' });
  assert.deepEqual(calls, [
    {
      endpoint: '$events/result',
      args: { clientId: 'c', eventId: 'e', outcome: { kind: 'result', value: 'allowed-once' } },
    },
  ]);
  assert.equal(frames.at(-1).status, 'answered');
  await assert.rejects(live.answer('s', 'e', { decision: 'approved' }));
  live.event(ask);
  live.event({ type: 'cancel', eventId: 'e' });
  await assert.rejects(live.answer('s', 'e', { decision: 'approved' }));
  live.event(ask);
  live.resetEvents();
  await assert.rejects(live.answer('s', 'e', { decision: 'approved' }));
  live.event({ type: 'ready', clientId: 'next' });
  live.event(ask);
  stop();
  await assert.rejects(live.answer('s', 'e', { decision: 'approved' }));
  assert.equal(calls.length, 1);
});
test('DSH maps multiple answers and free text to native labels', async () => {
  const { live, calls } = setup();
  live.event({
    ...ask,
    event: 'user-questions/request',
    request: { questions: [{ id: 'q', question: 'Q', options: [{ label: 'A' }], multiSelect: true }] },
  });
  await live.answer('s', 'e', { answers: { q: { option_ids: ['A'], other_text: 'other' } } });
  assert.deepEqual(calls[0].args.outcome.value, { answers: [{ id: 'q', selected: ['A'], custom: 'other' }] });
});
test('DSH queue mutations only address visible pending items and jobs stay scoped', async () => {
  const { live, calls, frames } = setup();
  live.control({
    type: 'baseline',
    value: {
      queues: {
        s: [{ id: 'u', placement: 'queued', message: { content: [{ type: 'text', text: 'hello' }] } }],
      },
      jobs: { s: [{ id: 'j', label: 'run', status: 'running' }] },
    },
  });
  assert.equal(frames.at(-1).tasks[0].task_id, 'j');
  assert.equal((await live.queue('s', { op: 'queue' })).rows[0].text, 'hello');
  await live.queue('s', { op: 'promote', id: 'u' });
  assert.equal(calls[0].args.request.action.kind, 'steer');
  live.control({ type: 'queue', sessionId: 's', items: [] });
  await assert.rejects(live.queue('s', { op: 'remove', id: 'u' }));
  assert.equal(calls.length, 1);
});

test('remote DSH keeps the next model and measured usage when a late snapshot arrives', () => {
  const { live, frames } = setup();
  const old = { provider: 'p', model: 'old' };
  const next = { provider: 'p', model: 'new', reasoningEffort: 'high' };
  live.control({
    type: 'baseline',
    value: { projections: { s: { asOfSeq: 5, values: { modelSelection: { lastUsed: old } } } } },
  });
  live.control({
    type: 'projection',
    sessionId: 's',
    key: 'modelSelection',
    seq: 7,
    value: { lastUsed: old, next },
  });
  live.snapshot('s', {
    asOfSeq: 6,
    values: {
      modelSelection: { lastUsed: old },
      contextPressure: { pressureTokens: 10, contextWindow: 100 },
      tokenUsage: { uncachedInputTokens: 3, cacheReadTokens: 5, cacheWriteTokens: 2, outputTokens: 8 },
    },
  });
  assert.equal(frames.filter((f) => f.type === 'model').at(-1).model, JSON.stringify(['p', 'new']));
  assert.equal(frames.filter((f) => f.type === 'model').at(-1).effort, 'high');
  assert.equal(frames.find((f) => f.type === 'context').context_tokens, 10);
  assert.equal(frames.find((f) => f.type === 'usage').usage.total.totalTokens, 18);
  live.resetControl();
  const again: any[] = [];
  live.watch('s', (v) => again.push(v));
  assert.deepEqual(again, []);
});

test('resumeQueue wakes the existing native inbox only if the head still matches', async () => {
  const { live, calls } = setup();
  live.control({ type: 'baseline', value: { queues: { s: [{ id: 'first' }, { id: 'second' }] } } });
  await assert.rejects(live.queue('s', { op: 'resumeQueue', id: 'second' }));
  await live.queue('s', { op: 'resumeQueue', id: 'first' });
  assert.deepEqual(calls, [{ endpoint: 'session/resumeQueue', args: { request: { sessionId: 's' } } }]);
});

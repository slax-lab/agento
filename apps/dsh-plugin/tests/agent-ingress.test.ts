import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { streamAgentApi } from '../src/runtime/agent-ingress';
import { bridge } from '../src/management.mjs';

const request = { method: 'POST', path: '/v1/chat/completions', query: '', headers: {}, body: '{}' };
const reply = { status: 200, stream: 'stream' };

test('long Agent streams send progress in order without accumulating abort listeners', async () => {
  const { signal } = new AbortController();
  const chunks: string[] = [];
  await streamAgentApi(async (method, input) => {
    if (method === 'agentApi') return reply;
    assert.equal(method, 'agentApiPoll');
    assert.equal(input.cursor, chunks.length);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    const cursor = input.cursor + 1;
    return { cursor, chunks: ['data: ' + cursor], done: cursor === 20 };
  }, request, frame => {
    if (frame.type === 'http.data') chunks.push(frame.chunk!);
  }, signal, 1);
  assert.equal(chunks.length, 20);
  assert.equal(chunks.at(-1), 'data: 20');
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('aborting an in-process Agent cancels the stream once and discards late frames', async () => {
  const controller = new AbortController();
  const cancelled: string[] = [], writes: string[] = [];
  const source = {
    agentApi: {
      request: () => reply,
      poll() {
        controller.abort();
        return { chunks: ['late'], cursor: 1, done: false };
      },
      cancel(input: { stream: string }) { cancelled.push(input.stream); },
    },
  };
  await streamAgentApi((method, input) => bridge(source, method, input, assert.fail),
    request, frame => writes.push(frame.type), controller.signal);
  assert.deepEqual(writes, ['http.head']);
  assert.deepEqual(cancelled, ['stream']);
});

test('a failed poll or missing plugin interrupts the response and releases the job', async () => {
  for (const poll of [() => { throw Error('poll failed'); }, () => ({ chunks: [], done: true })]) {
    const calls: string[] = [];
    await assert.rejects(streamAgentApi(async method => {
      calls.push(method);
      if (method === 'agentApi') return reply;
      if (method === 'agentApiPoll') return poll();
    }, request, () => {}, new AbortController().signal), /poll failed|共享 Agent 响应已中断/);
    assert.deepEqual(calls, ['agentApi', 'agentApiPoll', 'agentApiCancel']);
  }
});

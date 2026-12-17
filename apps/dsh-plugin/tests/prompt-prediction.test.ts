import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { PromptPrediction } from '../src/prompt-prediction';
import { CodexClient, type CodexIO } from '@agento/core/codex';
import { KimiClient, type Runtime } from '@agento/core/kimi';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { ConversationPool } from '@agento/core/conversation-pool';
import type { ChatAgent } from '@agento/core/agent';

const turn = { turn_id: 't_abc', turn_number: 0, ordinal: 1, status: 'ended', outcome: 'completed', items: [] };

test('Codex only uses the existing stream and correlates the asynchronous result to both IDs', async () => {
  const sent: any[] = [];
  const transport: ProcessTransport = { write: async msg => { sent.push(msg); }, close() {} };
  const stream = new StdioRPC(transport);
  const client = new CodexClient({} as CodexIO);
  const call = () => client.predictPrompt('mac', 'chat', turn, new AbortController().signal);
  assert.equal(await call(), null);
  client['connections'].set('mac', Promise.resolve(stream));
  const result = call();
  await tick();
  assert.deepEqual(sent.map(m => m.method), ['thread/prediction/request']);
  assert.deepEqual(sent[0].params, { threadId: 'chat', sourceTurnId: 't_abc' });
  const notify = (threadId: string, sourceTurnId: string, text: string) => transport.onMessage!({
    method: 'thread/prediction/updated', params: { threadId, sourceTurnId, result: { type: 'completed', text } },
  });
  notify('other', 't_abc', 'wrong chat');
  notify('chat', 'old', 'wrong turn');
  notify('chat', 't_abc', 'Run the tests');
  transport.onMessage!({ id: sent[0].id, result: {} });
  assert.equal(await result, 'Run the tests');
  const failed = call();
  await tick();
  transport.onMessage!({ id: sent[1].id, error: { code: -32601, message: 'unknown method' } });
  assert.equal(await failed, null);
  assert.equal(await call(), null);
  assert.equal(sent.length, 2);
  stream.close();
});

test('Kimi uses numeric KAP turn number, supports cancellation and skips unsupported hosts', async () => {
  const calls: any[] = [];
  let finish!: (value: string) => void;
  const client = new KimiClient({
    uuid: () => 'p1',
    load: async () => ({ accessToken: 'test', expiresAt: Date.now() + 3600000 }),
    request: async (url: string, options: any) => {
      if (url.endsWith('openapi.json')) return { status: 200, text: JSON.stringify({
        info: { title: 'Kimi Code Server API', version: url.includes('/old/') ? '2.8.0' : '2.10.1' },
      }) };
      calls.push([new URL(url).pathname, JSON.parse(options.body)]);
      if (url.endsWith(':cancel-prompt-prediction')) return { status: 200, text: '{}' };
      return { status: 200, text: JSON.stringify({ prediction: await new Promise<string>(r => { finish = r; }) }) };
    },
  } as unknown as Runtime);
  await client.restore();
  const controller = new AbortController();
  const call = (host: string) => client.predictPrompt(host, 'a/b', turn, controller.signal);
  assert.equal(await call('old'), null);
  const first = call('mac');
  await tick();
  finish('继续测试');
  assert.equal(await first, '继续测试');
  assert.deepEqual(calls, [['/devices/mac/api/v1/sessions/a%2Fb:predict-prompt', { prediction_id: 'p1', expected_turn_id: 0 }]]);
  const next = call('mac');
  await tick();
  controller.abort();
  finish('late');
  assert.equal(await next, null);
  assert.deepEqual(calls[2], ['/devices/mac/api/v1/sessions/a%2Fb:cancel-prompt-prediction', { prediction_id: 'p1', reason: 'session' }]);
});

test('only live main completions produce suggestions and a new turn invalidates delayed results', async () => {
  let emit!: (frame: any) => void, updates = 0;
  const pending: ((value: string) => void)[] = [];
  const pool = new ConversationPool(() => {});
  const client: Partial<ChatAgent> = {
    watch(_device, _session, send, status) { emit = send; status('已连接'); return () => {}; },
    predictPrompt() { return new Promise<string>(r => pending.push(r)); },
  };
  pool.open('k', client as ChatAgent, 'd', 's', '/');
  const predictor = new PromptPrediction();
  pool.observe('k', f => predictor.observe(pool.get('k'), f, () => updates++));
  emit({ type: 'turns', turns: [turn] });
  const done = { type: 'turn.ended', turn };
  emit({ ...done, history_replay: true });
  emit({ ...done, agent_id: 'child' });
  emit({ ...done, turn: { ...turn, outcome: 'interrupted' } });
  assert.equal(pending.length, 0);
  emit(done);
  emit(done);
  assert.equal(pending.length, 1);
  pending[0]('  next  ');
  await tick();
  assert.deepEqual(predictor.value, { turnId: 't_abc', text: 'next' });
  const second = { ...turn, turn_id: 't_two', ordinal: 2 };
  emit({ type: 'turn.started', turn: { ...second, status: 'running' } });
  assert.equal(predictor.value, undefined);
  emit({ type: 'turn.ended', turn: second });
  pool.closeAll();
  pending[1]('late');
  await tick();
  assert.equal(updates, 1);
  assert.equal(predictor.value, undefined);
});

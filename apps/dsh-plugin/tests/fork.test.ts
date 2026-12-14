import assert from 'node:assert/strict';
import test from 'node:test';
import { trackFork } from '../src/fork-progress.mjs';
import { CodexClient } from '@agento/core/codex';
import { KimiClient } from '@agento/core/kimi';

test('Codex takes the last closed turn of a running thread without resuming or stopping it', async () => {
  const client = new CodexClient({} as any);
  const methods: string[] = [];
  const data: any[] = [{ id: 'pending', status: 'inProgress' }, { id: 'done', status: 'completed' }];
  (client as any).stream = async () => ({ rpc: async (method: string, params: any) => {
    methods.push(method);
    assert.equal(params.threadId, 'parent');
    if (method === 'thread/turns/list') {
      assert.equal(params.sortDirection, 'desc');
      return { data };
    }
    assert.equal(params.lastTurnId, 'done');
    return { thread: { id: 'child' } };
  } });
  const cutoff = await client.lastCompletedTurn('mac', 'parent');
  assert.equal((await client.sessionAction('mac', 'parent', 'fork', cutoff))?.id, 'child');
  assert.deepEqual(methods, ['thread/turns/list', 'thread/fork']);
  data.pop();
  await assert.rejects(client.lastCompletedTurn('mac', 'parent'), /没有已结束/);
});

test('Kimi uses turn_index zero, checks server support and keeps legacy full forks available', async () => {
  const client = new KimiClient({} as any);
  const schema: any = { paths: { '/api/v1/sessions/{session_id}:fork': { post: {
    requestBody: { content: { 'application/json': { schema: { properties: { turn_index: { type: 'integer' } } } } } },
  } } } };
  const requests: any[] = [];
  (client as any).request = async (path: string, body: any) => {
    if (path.endsWith('/openapi.json')) return schema;
    if (path.includes('/agents/main/turns')) return { turns: [
      { ordinal: 41, turn_number: 0, status: 'ended' }, { ordinal: 42, turn_number: 1, status: 'running' },
    ] };
    assert.equal(path, '/devices/mac/api/v1/sessions/a%2Fb:fork');
    requests.push(body);
    return { session: { id: 'new' } };
  };
  const cutoff = await client.lastCompletedTurn('mac','a/b');
  assert.equal((await client.sessionAction('mac','a/b','fork',cutoff))?.id, 'new');
  assert.deepEqual(requests, [{ turn_index: 0 }]);
  schema.paths['/api/v1/sessions/{session_id}:fork'].post = {};
  await assert.rejects(client.sessionAction('mac','a/b','fork','3'), /完整分叉/);
  await client.sessionAction('mac','a/b','fork');
  assert.deepEqual(requests, [{ turn_index: 0 }, {}]);
});

test('sidebar opens on creation once, a failed rename still lets DSH open an inline child', async () => {
  const notices: any[] = [], opened: string[] = [];
  const fork = trackFork(async (req: any) => {
    req.onCreated('child');
    await Promise.resolve();
    assert.deepEqual(opened, ['child']);
    throw Error('fork child rename failed: offline');
  }, (id: string) => opened.push(id), (v: any) => notices.push(v));
  const req = { sessionId: 'agent-connect-1' };
  const result = fork(req);
  assert.equal(fork(req), result);
  assert.equal(await result, 'child');
  assert.match(notices.at(-1).message, /标题/);
  assert.equal(await fork({ ...req, atSeq: 0 }), 'child');
  assert.deepEqual(opened, ['child']);
  assert.match(notices.at(-1).message, /标题/);
});

test('a rejected fork is visible and does not prevent a later retry or intercept native DSH sessions', async () => {
  let n = 0;
  const notices: any[] = [];
  const fork = trackFork(async () => {
    if (++n === 1) throw Object.assign(Error('gateway'), { rpcError: { message: '连接中断' } });
    return 'child';
  }, () => {}, (v: any) => notices.push(v));
  const req = { sessionId: 'agent-connect-1', atSeq: 0 };
  await assert.rejects(fork(req), /gateway/);
  assert.match(notices.at(-1).message, /分叉未完成.*连接中断/);
  assert.equal(await fork(req), 'child');
  assert.equal(notices.at(-1).done, true);
  notices.length = 0;
  await fork({ sessionId: 'native' });
  await fork({ ...req, origin: 'side' });
  assert.deepEqual(notices, []);
});

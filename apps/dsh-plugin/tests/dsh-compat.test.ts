import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSessions } from '../src/session-search.mjs';
import { localDSH } from '../src/native-desktop.mjs';
import { SessionSource } from '../src/host.mjs';
import { permittedNative } from '@agento/core/operations';

const task = (id: string, row: object) => [id, { row }];
const source = {
  preferences: { ready: Promise.resolve() },
  threads: new Map(),
  waitForIndex() {},
  hidden: (id: string) => id === 'hidden',
  archives: { rows: new Map([['archived', {}]]) },
  *listed() {
    yield task('current', { title: '改进 Web', preview: '🔎 检查 [WEB] 标题' });
    yield task('archived', { title: '[web] 历史' });
    yield task('other', { title: 'web' });
  },
};
const done = { type: 'done', complete: false, hasMore: false, available: true, progress: { state: 'building' } };
async function* native() {
  yield { type: 'matches', items: [{ sessionId: 'hidden' }, { sessionId: 'local' }] };
  yield done;
}

test('DSH streaming search preserves native coverage, hides delegated hits and respects archives and seen ids', async () => {
  const search = (opts: object) => Array.fromAsync(searchSessions(source, native, { query: ' [web] ', ...opts }, new AbortController().signal));
  assert.deepEqual(await search({}), [
    { type: 'matches', items: [{ sessionId: 'local' }] },
    { type: 'matches', items: [{ sessionId: 'current', field: 'prompt', title: '改进 Web', snippet: '🔎 检查 [WEB] 标题', highlights: [{ start: 6, end: 11 }] }] },
    done,
  ]);
  for (const archived of ['only', 'include']) {
    const frames = await search({ archived, seen: ['local', 'current'] });
    assert.equal(frames.length, 2);
    assert.equal(frames[0].items[0].sessionId, 'archived');
  }
});

test('DSH search bounds pages, handles an unavailable local index and stops when the user changes the query', async () => {
  const many = { ...source, *listed() { for (let i = 0; i < 21; i++) yield task(String(i), { title: 'match' }); } };
  const empty = async function* () { yield { ...done, available: false }; };
  const controller = new AbortController();
  const search = () => searchSessions(many, empty, { query: 'match' }, controller.signal);
  const [batch, end] = await Array.fromAsync(search());
  assert.equal(batch.items.length, 20);
  assert.deepEqual(end, { ...done, hasMore: true });
  const pending = search();
  await pending.next();
  controller.abort();
  await assert.rejects(pending.next(), { name: 'AbortError' });
});

test('DSH history and queue calls preserve the controller and reject unshared subagents', async () => {
  const sessionController = {
    events(request: any) {
      assert.equal(this, sessionController);
      return request.address;
    },
    resumeQueue(request: any) {
      assert.equal(this, sessionController);
      return request.sessionId;
    },
  };
  const call = (endpoint: string, request: object) => localDSH({ ...source, ctx: { sessionController } },
    { endpoint: 'session/' + endpoint, args: { request }, signal: new AbortController().signal, emit() {} });
  const address = { kind: 'session', sessionId: 'chat' };
  assert.deepEqual(await call('events', { address }), address);
  const child = { kind: 'subagent', parentSessionId: 'chat', childSessionId: 'child' };
  assert.deepEqual(await call('events', { address: child }), child);
  await assert.rejects(call('events', { address: { ...child, parentSessionId: 'hidden' } }));
  await assert.rejects(call('events', { address: { ...child, childSessionId: 'agent-connect-local' } }));
  assert.equal(await call('resumeQueue', { sessionId: 'chat' }), 'chat');
  await assert.rejects(call('resumeQueue', { sessionId: 'hidden' }));
  assert.equal(permittedNative('resumeQueue', false, true, true), false);
});

test('resuming a failed imported queue cannot resubmit its prompt', async () => {
  const peer = {
    rows: new Map([['s', { row: {}, summary: { agentAvailable: true } }]]),
    threads: new Map(),
    queues: new Map([['s', { items: [{ failed: 'lost' }] }]]),
    reconnecting: () => false,
    flushQueue: () => assert.fail('must never resend'),
  };
  await assert.rejects(SessionSource.prototype.resumeQueue.call(peer, 's'), /避免重复发送/);
});

test('a new session is searchable before the agent provides a preview, without indexing tool data', async () => {
  const records = [
    { type: 'user/message', data: { content: [{ type: 'text', text: 'new question' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'new reply' }] } } },
    { type: 'tool/result', data: { content: [{ type: 'text', text: 'private' }] } },
  ];
  const live = { ...source, threads: new Map([['current', { history: { records } }]]) };
  const results = async (query: string) => {
    const frames = await Array.fromAsync(searchSessions(live, native, { query }, new AbortController().signal));
    return frames.flatMap(frame => frame.items || []).find(hit => hit.sessionId === 'current');
  };
  assert.equal((await results('question')).field, 'prompt');
  assert.equal((await results('reply')).field, 'response');
  assert.equal(await results('private'), undefined);
});

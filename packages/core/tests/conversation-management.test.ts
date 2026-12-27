import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient } from '../src/codex';
import { KimiClient } from '../src/kimi';
import { ClaudeClient } from '../src/claude';

const mcp = { name: 'agent-connect', type: 'http' as const, url: 'http://127.0.0.1:47823/mcp', headers: [{ name: 'Authorization', value: 'Bearer fixture' }] };
test('Codex uses revision-guarded read receipts and never retries a conflict', async () => {
  const calls: any[] = [];
  const stream: any = { subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => {
    calls.push({ method, params });
    if (method === 'thread/list') return { data: [{ id: 's', updatedAt: 10 }], readStates: { s: { revision: 'seen-revision', firstUnread: { type: 'turn' } } } };
    if (method === 'thread/readState/update') throw new Error('Revision conflict');
  } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  assert.equal((await client.sessions('local')).items[0].unread, true);
  await assert.rejects(client.setRead('local', 's', true), /conflict/);
  assert.deepEqual(calls[1].params, { threadId: 's', expectedRevision: 'seen-revision', operation: { type: 'read' } });
  assert.equal(calls.length, 2); assert.equal(await client.setRead('local', 'unavailable', true), false);
});
test('Codex creates a workspace, forks without auto-running a goal, and injects scoped MCP only into new local threads', async () => {
  const calls: any[] = [];
  const stream: any = { subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => { calls.push({ method, params }); return { thread: { id: 'new', updatedAt: 10 } }; } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  await client.createWorkspace('local', '/fixture/project');
  await client.sessionAction('local', 'old', 'fork');
  await client.createSession('local', '/fixture/project', { model: 'model-one', mcpServers: [mcp] });
  assert.deepEqual(calls[0], { method: 'fs/createDirectory', params: { path: '/fixture/project', recursive: true } });
  assert.equal(calls[1].params.deferGoalContinuation, true);
  assert.equal(calls[2].params.model, 'model-one');
  assert.equal(calls[2].params.config.mcp_servers['agent-connect'].http_headers.Authorization, 'Bearer fixture');
  assert.match(calls[2].params.developerInstructions, /lead Agent/);
});
test('Kimi management reflects the host schema, uses the action endpoints and registers a new workspace', async () => {
  const calls: any[] = [];
  const client = new KimiClient({ uuid: () => 'key', load: async () => ({ accessToken: 'fixture', refreshToken: 'r', deviceId: 'd', expiresAt: Date.now() + 100000 }), save: async () => {}, socket: () => { throw new Error('unused'); }, request: async (url, options) => {
    calls.push({ url, options });
    return { status: 200, text: JSON.stringify(url.endsWith('/openapi.json') ? { paths: { '/api/v1/sessions/{session_id}:archive': { post: {} }, '/api/v1/sessions/{session_id}:delete': { post: {} }, '/api/v1/fs:mkdir': { post: {} } } } : url.endsWith('/models') ? { items: [{ model: 'kimi-model', display_name: 'Kimi' }] } : {}) };
  } });
  await client.restore(); const features = await client.deviceOptions('d');
  assert.deepEqual(features.actions, ['archive', 'delete']); assert.equal(features.models[0].id, 'kimi-model');
  await assert.rejects(client.sessionAction('d', 's', 'fork'), /没有提供/);
  await client.sessionAction('d', 's', 'archive'); await client.createWorkspace('d', '/fixture/project');
  assert.ok(calls.some(c => c.url.endsWith('/sessions/s:archive')));
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { root: '/fixture/project', idempotency_key: 'key' });
});
test('Kimi 2.7/2.8 missing OpenAPI fork stays usable when model discovery fails and can refresh after an upgrade', async () => {
  const calls: any[] = []; let modelsAvailable = false, version = '2.7.3';
  const client = new KimiClient({ uuid: () => 'key', load: async () => ({ accessToken: 'fixture', refreshToken: 'r', deviceId: 'd', expiresAt: Date.now() + 100000 }), save: async () => {}, socket: () => { throw new Error('unused'); }, request: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/models') && !modelsAvailable) return { status: 503, text: '{"msg":"models unavailable"}' };
    if (url.endsWith(':archive')) return { status: 204, text: '' };
    return { status: 200, text: JSON.stringify(url.endsWith('/openapi.json') ? { info: { title: 'Kimi Code Server API', version }, paths: { '/api/v1/sessions/{session_id}:archive': { post: { operationId: 'runSessionArchiveAction' } } } } : url.endsWith('/models') ? { items: [{ model: 'kimi' }] } : { id: 'copy', title: 'Copy', updated_at: '' }) };
  } });
  await client.restore();
  assert.deepEqual((await client.deviceOptions('d')).actions, ['archive', 'fork']);
  assert.equal((await client.sessionAction('d', 'source', 'fork'))?.id, 'copy');
  assert.deepEqual(JSON.parse(calls.find(c => c.url.endsWith('/source:fork')).options.body), {});
  await client.sessionAction('d', 'source', 'archive');
  modelsAvailable = true;
  assert.equal((await client.deviceOptions('d')).models[0].id, 'kimi');
  version = '2.8.1';
  assert.ok((await client.deviceOptions('d', true)).actions.includes('fork'));
  version = '3.0.0';
  assert.deepEqual((await client.deviceOptions('d', true)).actions, ['archive']);
  await assert.rejects(client.sessionAction('d', 'source', 'fork'), /没有提供/);
});
test('Claude enables native lifecycle only with a host implementation and preserves failed operations', async () => {
  const calls: any[] = []; let fail = true;
  const io = { available: async () => true, uuid: () => 'new', sessions: async () => [{ id: 'saved', title: 'Saved', updated_at: '' }], history: async () => [], process: async () => { throw new Error('must not start a process'); } };
  assert.deepEqual((await new ClaudeClient(io).deviceOptions()).actions, []);
  const client = new ClaudeClient({ ...io, manage: async (id, action) => { calls.push({ id, action }); if (fail) throw new Error('filesystem unavailable'); } });
  await client.sessions('localhost');
  assert.deepEqual((await client.deviceOptions()).actions, ['archive', 'delete']);
  await assert.rejects(client.sessionAction('localhost', 'saved', 'fork'), /未提供/);
  await assert.rejects(client.sessionAction('localhost', 'saved', 'archive'), /filesystem/);
  fail = false; await client.sessionAction('localhost', 'saved', 'archive');
  assert.equal(calls.length, 2);
  await client.createSession('localhost', '/fixture');
  await client.sessionAction('localhost', 'new', 'delete');
  assert.equal(calls.length, 2); // An unsent draft has no CLI transcript to delete.
});

test('Codex read revisions update in device subscriptions and while a chat is loading', async () => {
  const listeners = new Set<(message: any) => void>(), writes: any[] = [];
  const changed = (revision: string) => { for (const listener of listeners) listener({ method: 'thread/readState/changed', params: { threadId: 's', readState: { revision, firstUnread: { type: 'turn' } } } }); };
  const stream: any = { subscribe(fn: any) { listeners.add(fn); return () => listeners.delete(fn); }, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => {
    if (method === 'thread/resume') { changed('during-load'); return {}; }
    if (method === 'thread/turns/list') return { data: [], nextCursor: null };
    if (method === 'thread/readState/update') { writes.push(params); return { readState: { revision: 'after-read', firstUnread: null } }; }
    return {};
  } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  const notices: any[] = [];
  client.onReading = (device, frame) => notices.push([device, frame]);
  let stopDevice = () => {}, stopChat = () => {};
  await new Promise<void>(resolve => { stopDevice = client.watch('local', undefined, () => {}, status => { if (status === '已连接') resolve(); }); });
  changed('background'); await client.setRead('local', 's', true);
  assert.equal(writes[0].expectedRevision, 'background');
  for (const listener of listeners) listener({ method: 'turn/completed', params: { threadId: 'other', turn: { id: 'done', status: 'completed' } } });
  assert.deepEqual(notices.map(([device, f]) => [device, f.type, f.session_id]), [
    ['local', 'read_state', 's'], ['local', 'turn.ended', 'other'],
  ]);
  await new Promise<void>(resolve => { stopChat = client.watch('local', 's', () => {}, status => { if (status === '已连接') resolve(); }); });
  await client.setRead('local', 's', true); assert.equal(writes[1].expectedRevision, 'during-load');
  await client.setRead('local', 's', true); assert.equal(writes.length, 2);
  stopDevice(); stopChat();
});

test('Codex reconnect applies only offline marks for the same device and the same receipt', async () => {
  let revision = 'seen';
  const writes: any[] = [];
  const stream: any = { subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, p: any) => {
    if (method === 'thread/list') return { data: [{ id: 's', updatedAt: 10 }], readStates: { s: { revision, firstUnread: { type: 'turn' } } } };
    assert.equal(method, 'thread/readState/update');
    writes.push(p); return { readState: { revision: 'acked', firstUnread: null } };
  } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  await client.sessions('one');
  client.deferRead('one','s',true);
  await client.sessions('two');
  assert.equal(writes.length, 0);
  assert.equal((await client.sessions('one')).items[0].unread,false);
  assert.equal(writes[0].expectedRevision,'seen');
  client.deferRead('one','s',true);
  revision='new';
  assert.equal((await client.sessions('one')).items[0].unread,true);
  assert.equal(writes.length,1);
});

test('Codex ignores only the revision replaced by a confirmed read or manual reminder', async () => {
  const old = { revision: 'old', firstUnread: { type: 'turn', turnId: 'first' } };
  const read = { revision: 'read', firstUnread: null };
  const manual = { revision: 'manual', firstUnread: { type: 'threadStart' } };
  let listed: any = old;
  const writes: string[] = [];
  const stream: any = {
    subscribe: () => () => {}, subscribeClose: () => () => {}, close() {},
    async rpc(method: string, params: any) {
      if (method === 'thread/list') return { data: [{ id: 's', updatedAt: 10 }], readStates: { s: { ...listed } } };
      assert.equal(method, 'thread/readState/update');
      writes.push(params.expectedRevision);
      return { readState: params.operation.type === 'read' ? read : manual };
    },
  };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  const unread = async (device = 'one') => (await client.sessions(device)).items[0].unread;
  assert.equal(await unread(), true);
  await client.setRead('one', 's', true);
  assert.equal(await unread(), false);
  assert.equal(await unread('two'), true);
  listed = read;
  assert.equal(await unread(), false);
  listed = old;
  assert.equal(await unread(), false);
  await client.setRead('one', 's', false);
  listed = read;
  assert.equal(await unread(), true);
  listed = { revision: 'a-new-read', firstUnread: null };
  assert.equal(await unread(), false);
  listed = { ...old, revision: 'a-new-unread' };
  assert.equal(await unread(), true);
  assert.deepEqual(writes, ['old', 'read']);
  await client.setRead('one', 's', true);
  client.suspend();
  assert.equal(await unread(), true);
});

test('Codex keeps newer live receipts when update replies and callbacks arrive out of order', async () => {
  const old = { revision: 'old', firstUnread: { type: 'turn', turnId: 'one' } };
  const read = { revision: 'confirmed', firstUnread: null };
  const next = { revision: 'next', firstUnread: { type: 'turn', turnId: 'two' } };
  for (const during of [read, next]) {
    const listeners = new Set<(value: any) => void>();
    const notify = (readState: any) => listeners.forEach(fn => fn({
      method: 'thread/readState/changed', params: { threadId: 's', readState },
    }));
    const writes: string[] = [];
    const stream: any = {
      subscribe(fn: any) { listeners.add(fn); return () => listeners.delete(fn); }, subscribeClose: () => () => {},
      async rpc(method: string, params: any) {
        if (method === 'thread/list') return { data: [{ id: 's', updatedAt: 10 }], readStates: { s: { ...old } } };
        assert.equal(method, 'thread/readState/update');
        writes.push(params.expectedRevision);
        if (writes.length === 1) notify({ ...during });
        return { readState: read };
      },
    };
    const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
    const notices: boolean[] = [];
    client.onReading = (_device, frame) => notices.push(frame.unread);
    await client.sessions('one');
    await client.setRead('one', 's', true);
    if (during === read) {
      notify(old);
      assert.deepEqual(notices, [false]);
      assert.equal((await client.sessions('one')).items[0].unread, false);
      listeners.forEach(fn => fn({ method: 'thread/deleted', params: { threadId: 's' } }));
      assert.equal((await client.sessions('one')).items[0].unread, true);
      notify(next);
    }
    await client.setRead('one', 's', true);
    assert.deepEqual(writes, ['old', 'next']);
  }
});

test('Codex title notices use the device stream without opening the named thread', () => {
  const client = new CodexClient({} as any);
  const titles: string[][] = [];
  client.onTitle = (...values) => titles.push(values);
  let notify: any;
  (client as any).observeUsage('mac', { subscribe(fn: any) { notify = fn; }, subscribeClose() {} });
  for (const threadName of [undefined, ' ', ' 服务器生成的标题 '])
    notify({ method: 'thread/name/updated', params: { threadId: 'remote', threadName } });
  assert.deepEqual(titles, [['mac', 'remote', '服务器生成的标题']]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { once } from 'node:events';
import { CloudAgent } from '../src/runtime/cloud';
import { ClawHistory, clawTurns } from '../src/runtime/openclaw-history';

const sessionKey = 'agent:main:history';
const messages = ['user', 'assistant', 'user', 'assistant'].map((role, i) => ({
  role,
  id: 'model-' + i,
  __openclaw: { id: 'entry-' + i },
  content: 'text-' + i,
}));

test('OpenClaw uses transcript ids, cuts after the selected answer and never rewinds stale or ambiguous messages', async () => {
  const mutations: any[] = [];
  let rows: any[] = messages,
    busy = false;
  const history = new ClawHistory(
    {
      allows: () => true,
      supports: () => true,
      call: async (method, params) => {
        if (method === 'chat.history') return { sessionKey, messages: rows };
        mutations.push([method, params]);
        return { sessionKey: 'new-fork', key: 'new-full' };
      },
    },
    () => busy,
  );
  assert.deepEqual(
    clawTurns(messages, false).map((t) => t.turn_id),
    ['entry-0', 'entry-2'],
  );
  assert.equal(await history.fork(sessionKey, 'entry-0'), 'new-fork');
  assert.equal(await history.fork(sessionKey, 'entry-2'), 'new-full');
  await history.rewind(sessionKey, 'entry-0', 'entry-2');
  assert.deepEqual(mutations, [
    ['sessions.fork', { sessionKey, entryId: 'entry-2' }],
    ['sessions.create', { parentSessionKey: sessionKey, fork: true, forkFrom: 'last-completed' }],
    ['sessions.rewind', { sessionKey, entryId: 'entry-0' }],
  ]);
  await assert.rejects(history.rewind(sessionKey, 'entry-0', 'entry-0'), /变化/);
  busy = true;
  await assert.rejects(history.rewind(sessionKey, 'entry-0', 'entry-2'), /审批/);
  busy = false;
  rows = [...messages, messages[0]];
  await assert.rejects(history.rewind(sessionKey, 'entry-2', 'entry-0'), /变化/);
  rows = [{ role: 'user', id: 'entry-0' }];
  await assert.rejects(history.rewind(sessionKey, 'entry-0', 'entry-0'), /原始/);
  assert.equal(mutations.length, 3);
});

test('OpenClaw requests admin only on opt-in and respects actual grants over WebSocket', async (t) => {
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let grant = false;
  const calls: any[] = [];
  const client = new CloudAgent('openclaw', {
    async load() {
      return null;
    },
    async save() {},
  });
  t.after(() => {
    client.suspend();
    for (const s of ws.clients) s.terminate();
    ws.close();
  });
  await once(ws, 'listening');
  ws.on('connection', (socket) => {
    socket.on('message', (data) => {
      const req = JSON.parse(data.toString());
      calls.push(req);
      const scopes = grant ? req.params.scopes : ['operator.read', 'operator.write'];
      const payload: Record<string, unknown> = {
        connect: {
          type: 'hello-ok',
          auth: { scopes },
          features: { methods: ['sessions.create', 'sessions.fork', 'sessions.rewind', 'chat.history'] },
        },
        'sessions.list': { sessions: [{ key: sessionKey }] },
        'chat.history': { sessionKey, messages },
        'sessions.fork': { sessionKey: 'agent:main:new' },
        'sessions.rewind': {},
      };
      socket.send(JSON.stringify({ type: 'res', id: req.id, ok: true, payload: payload[req.method] || {} }));
    });
    socket.send(
      JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'a', ts: Date.now() } }),
    );
  });
  const address = ws.address();
  assert.ok(address && typeof address !== 'string');
  for (const [admin, allowed] of [
    [false, false],
    [true, false],
    [true, true],
  ]) {
    grant = allowed;
    await client.configure({ url: 'ws://127.0.0.1:' + address.port, token: 'fake', admin });
    const device = (await client.devices()).devices[0].device_id;
    assert.equal(
      calls.findLast((c) => c.method === 'connect').params.scopes.includes('operator.admin'),
      admin,
    );
    assert.equal((await client.capabilities(device)).rollback, allowed);
    assert.ok((await client.deviceOptions(device)).actions.includes('fork'));
    if (!allowed) await assert.rejects(client.revert(device, sessionKey, 'entry-0', 'entry-2'), /管理权限/);
    else {
      assert.equal((await client.sessionAction(device, sessionKey, 'fork', 'entry-0'))?.id, 'agent:main:new');
      await client.revert(device, sessionKey, 'entry-0', 'entry-2');
    }
  }
  assert.equal(calls.filter((c) => c.method === 'sessions.rewind').length, 1);
});

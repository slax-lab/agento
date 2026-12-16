import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createPublicKey, verify } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { Endpoints } from '../src/runtime/endpoints';
import { events, profile, type View } from '../src/runtime/endpoints/base';
import { OpenCode, Qwen, Hermes } from '../src/runtime/endpoints/rest';
import { WorkBuddy, WorkBuddyPC } from '../src/runtime/endpoints/workbuddy';
import { AHP, OpenClaw } from '../src/runtime/endpoints/socket';
import { localAgentSettings } from '@agento/core/local-launch';
import { draftTargets } from '../src/draft-routing.mjs';

function watch() {
  const frames: any[] = [],
    status: string[] = [];
  const controller = new AbortController();
  const view: View = { frame: (v) => frames.push(v), status: (s) => status.push(s), signal: controller.signal };
  return { frames, status, view, stop: () => controller.abort() };
}
async function server(t: TestContext, answer: (url: string, body: any, headers: any) => any) {
  const s = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const result = answer(req.url!, text ? JSON.parse(text) : undefined, req.headers);
    if (typeof result === 'number') {
      res.writeHead(result).end();
      return;
    }
    if (typeof result === 'string') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(result);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  });
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return 'http://127.0.0.1:' + (s.address() as any).port;
}
async function socket(t: TestContext, fn: (request: any, reply: (v: any) => void) => void, challenge = false) {
  const s = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(s, 'listening');
  s.on('connection', (ws) => {
    const send = (v: any) => ws.send(JSON.stringify(v));
    if (challenge) send({ type: 'event', event: 'connect.challenge', payload: { nonce: 'abc', ts: 12345 } });
    ws.on('message', (raw) => fn(JSON.parse(raw.toString()), send));
  });
  t.after(() => {
    for (const c of s.clients) c.terminate();
    s.close();
  });
  return 'ws://127.0.0.1:' + (s.address() as any).port;
}

test('service addresses are explicit and WorkBuddy tokens never go to a supplied host', () => {
  for (const url of [
    'http://example.org',
    'https://user:password@example.org',
    'https://host/#token',
    'https://host/?token=x',
    'file:///tmp/test',
    'ws://localhost',
  ])
    assert.throws(() => profile({ kind: 'hermes', url }));
  assert.throws(() => profile({ kind: 'other', url: 'https://example.org' }));
  assert.equal(
    profile({ kind: 'workbuddy', url: 'https://example.org', token: 'secret' }).url,
    'https://www.workbuddy.cn/openapi/v2',
  );
  for (const id of ['hermes-local', 'qwen-local'] as const)
    assert.equal(localAgentSettings(id, {}).fullAccess, false);
});

test('concurrent profile changes persist independent identities, never return credentials, isolate outages and disable removed devices', async (t) => {
  let saved: any[] = [],
    hits = 0;
  const url = await server(t, (path, _, headers) => {
    hits++;
    assert.match(path, /^\/api\/sessions\?/);
    if (headers.authorization !== 'Bearer abc') return 401;
    return { data: [{ id: 'same', title: 'one', started_at: 1700000000 }] };
  });
  const store = {
    load: async () => saved,
    save: async (_: string, p: any[]) => {
      saved = p;
    },
  };
  const endpoints = new Endpoints(store),
    changed = async () => {};
  await Promise.all(
    ['abc', 'def'].map((token, i) =>
      endpoints.configure({ op: 'add', name: 'agent' + i, url, kind: 'hermes', token }, changed),
    ),
  );
  const records = await endpoints.configure({}, changed);
  assert.equal(records.length, 2);
  assert.doesNotMatch(JSON.stringify(records), /abc|def|"token"|"key"/);
  const restored = new Endpoints(store);
  await restored.restore();
  const group = restored.groups.hermes;
  const { devices } = await group.devices();
  assert.deepEqual(
    devices.map((d) => d.status),
    ['online', 'offline'],
  );
  const list = await group.sessions(records[0].id);
  assert.equal(list.items[0].updated_at, '2023-11-14T22:13:20.000Z');
  assert.equal(hits, 2);
  await restored.configure({ op: 'remove', id: records[0].id }, changed);
  await assert.rejects(group.sessions(records[0].id));
  assert.equal(restored.configured('hermes', records[1].id), true);
  assert.equal(saved.length, 1);
  group.suspend();
});

test('OpenCode routes the selected project and provider and confines approvals to the open session', async (t) => {
  let sent: any;
  const url = await server(t, (path, b, h) => {
    assert.equal(h.authorization, 'Basic ' + Buffer.from('opencode:test').toString('base64'));
    if (path === '/session?directory=%2Fwork') return { id: 's', directory: '/work', title: 'test' };
    if (path === '/provider')
      return { connected: ['p'], all: [{ id: 'p', models: { x: { id: 'org/m' } } }, { id: 'other' }] };
    if (path.startsWith('/permission?'))
      return [
        { id: 'blocked', sessionID: 'other' },
        { id: 'allowed', permission: 'bash', sessionID: 's', patterns: ['ls'] },
      ];
    if (path === '/permission/allowed/reply?directory=%2Fwork') {
      assert.equal(b.reply, 'once');
      return true;
    }
    if (path === '/session/s/prompt_async?directory=%2Fwork') {
      sent = b;
      return 204;
    }
    return [];
  });
  const service = new OpenCode(profile({ kind: 'opencode-server', token: 'test', url }));
  const s = await service.create('/work'),
    v = watch();
  t.after(() => {
    v.stop();
    service.close();
  });
  await service.open(s.id, v.view);
  assert.equal(v.frames.filter((f) => f.type === 'interaction').length, 1);
  await assert.rejects(service.answer('s', 'blocked', { decision: 'approved' }));
  await service.answer('s', 'allowed', { decision: 'approved' });
  await service.send('s', 'hello', 'mid', { model: (await service.options()).models[0].id });
  assert.deepEqual(sent.model, { providerID: 'p', modelID: 'org/m' });
});

test('Qwen reads paginated history without attaching and resumes only on a prompt, tracking the SSE cursor', async (t) => {
  const calls: string[] = [];
  const url = await server(t, (path, b, h) => {
    calls.push(path);
    if (path === '/capabilities') return { features: ['session_status'], workspaces: [] };
    if (path === '/sessions/catalog')
      return { workspaces: [{ cwd: '/repo', sessions: [{ sessionId: 's', displayName: 'q' }] }] };
    if (path.includes('/transcript?')) {
      const last = path.includes('cursor=next');
      return {
        events: [
          {
            data: {
              sessionUpdate: (last ? 'agent' : 'user') + '_message_chunk',
              content: { text: last ? 'old answer' : 'old question' },
            },
          },
        ],
        nextCursor: last ? undefined : 'next',
      };
    }
    if (path.endsWith('/status')) return 404;
    if (path.endsWith('/resume')) {
      assert.equal(b.cwd, '/repo');
      return { sessionId: 's' };
    }
    if (path.endsWith('/prompt')) return { promptId: 'p', lastEventId: 225 };
    if (path.endsWith('/events')) {
      assert.equal(h['last-event-id'], '225');
      return (
        ['user', 'agent']
          .map(
            (x) =>
              'event: session_update\ndata: ' +
              JSON.stringify({
                promptId: 'p',
                data: { update: { sessionUpdate: x + '_message_chunk', content: { text: x } } },
              }) +
              '\n\n',
          )
          .join('') + 'event: turn_complete\ndata: {"promptId":"p"}\n\n'
      );
    }
    if (path === '/session') {
      assert.equal(b.sessionScope, 'thread');
      return { sessionId: 's', attached: true };
    }
    return 404;
  });
  const q = new Qwen(profile({ url, kind: 'qwen' })),
    v = watch();
  t.after(() => {
    v.stop();
    q.close();
  });
  await q.list();
  await q.open('s', v.view);
  assert.equal(
    calls.some((c) => c.includes('/resume') || c.includes('/load')),
    false,
  );
  assert.equal(v.frames[0].turns[0].items[1].text, 'old answer');
  await assert.rejects(q.create('/repo'), /已有会话/);
  await q.send('s', 'user');
  for (let i = 0; i < 50 && v.frames.length < 2; i++) await delay(10);
  assert.equal(v.frames[1].turns[1].items[1].text, 'agent');
  assert.equal(calls.filter((c) => c.includes('/prompt')).length, 1);
});

test('Hermes streams user and assistant messages and keeps server timestamps', async (t) => {
  const url = await server(t, (path, b) => {
    if (path === '/api/sessions') return { session: { id: 'session', started_at: 1720000123 } };
    if (path.includes('/messages')) return { data: [] };
    assert.equal(b.input, 'test');
    return 'event: assistant.delta\ndata: {"delta":"answer"}\n\nevent: done\ndata: {}\n\n';
  });
  const h = new Hermes(profile({ kind: 'hermes', url })),
    v = watch();
  t.after(() => {
    v.stop();
    h.close();
  });
  const s = await h.create();
  assert.equal(s.updated_at, new Date(1720000123000).toISOString());
  await h.open(s.id, v.view);
  await h.send(s.id, 'test', 'm');
  for (let i = 0; i < 50 && v.frames.length < 3; i++) await delay(10);
  assert.equal(v.frames[2].turns[0].items[1].text, 'answer');
});

test('WorkBuddy uses the account assistant, creates cloud tasks once and rejects untrusted ACP links', async (t) => {
  const requests: any[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: any) => {
    assert.match(url, /^https:\/\/www\.workbuddy\.cn\/openapi\/v2\//);
    assert.equal(options.redirect, 'error');
    const path = new URL(url).pathname.split('/v2')[1];
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push([path, body]);
    if (path === '/localassistant') return Response.json({ code: 0, data: { online: true } });
    if (path === '/localassistant/message')
      return Response.json({
        code: 0,
        data: { message_id: 'm', messages: [{ message_id: 'x', role: 'assistant', content: ['PC reply'] }] },
      });
    if (path === '/tasks')
      return Response.json(body ? { task_id: '1', status: 'working' } : { tasks: [], total: 0 });
    return Response.json({ task_id: '1', token: 'private', link: 'https://acp.workbuddy.cn.other.example/x' });
  });
  const pc = new WorkBuddyPC(profile({ kind: 'workbuddy-pc', token: 'user' })),
    v = watch();
  t.after(() => {
    v.stop();
    pc.close();
  });
  assert.equal((await pc.list()).items[0].id, (await pc.create()).id);
  await pc.open('assistant', v.view);
  assert.equal(v.frames[0].turns[0].items[0].text, 'PC reply');
  await pc.send('assistant', 'hey');
  const cloud = new WorkBuddy(profile({ kind: 'workbuddy', token: 'user' }));
  const draft = await cloud.create();
  await cloud.open(draft.id, v.view);
  const result = await cloud.send(draft.id, 'hello', 'mid');
  assert.equal(result.session.id, '1');
  await assert.rejects(cloud.send(draft.id, 'hello', 'mid'));
  assert.deepEqual(
    requests.filter(([p]) => p === '/tasks'),
    [['/tasks', { prompt: 'hello' }]],
  );
  await assert.rejects((cloud as any).connect('1', v.view.signal), /未受信任/);
  cloud.close();
});

test('OpenClaw proves the same Ed25519 identity against the server nonce, reads, sends and stops', async (t) => {
  const methods: string[] = [];
  const url = await socket(
    t,
    (m, send) => {
      methods.push(m.method);
      const p = m.params,
        d = p.device;
      if (m.method === 'connect') {
        const key = createPublicKey({
          type: 'spki',
          format: 'der',
          key: Buffer.concat([
            Buffer.from('302a300506032b6570032100', 'hex'),
            Buffer.from(d.publicKey, 'base64url'),
          ]),
        });
        const data = [
          'v3',
          d.id,
          'gateway-client',
          'backend',
          'operator',
          p.scopes.join(','),
          '12345',
          'token',
          'abc',
          process.platform,
          '',
        ].join('|');
        assert.ok(verify(null, Buffer.from(data), key, Buffer.from(d.signature, 'base64url')));
      }
      send({
        type: 'res',
        id: m.id,
        ok: true,
        payload: {
          features: { methods: ['sessions.create'] },
          sessions: [{ key: 's' }],
          messages: [],
          runId: 'run',
          key: 's',
        },
      });
    },
    true,
  );
  const g = new OpenClaw(profile({ kind: 'openclaw', url, token: 'token' })),
    v = watch();
  t.after(() => {
    v.stop();
    g.close();
  });
  assert.equal((await g.list()).items[0].id, 's');
  await g.open('s', v.view);
  await g.send('s', 'hello', 'key');
  await g.abort('s');
  assert.deepEqual(methods, ['connect', 'sessions.list', 'chat.history', 'chat.send', 'chat.abort']);
});

test('AHP follows the default chat and waits for host acknowledgement before accepting a send', async (t) => {
  let clientId = '';
  const url = await socket(t, (m, send) => {
    const p = m.params;
    if (m.method === 'initialize') clientId = p.clientId;
    if (m.method === 'unsubscribe') return;
    if (m.method === 'dispatchAction') {
      send({
        jsonrpc: '2.0',
        method: 'action',
        params: {
          ...p,
          serverSeq: 2,
          origin: { clientId, clientSeq: p.clientSeq },
          ...(p.action.type === 'chat/turnCancelled' && { rejectionReason: 'unavailable' }),
        },
      });
      return;
    }
    const state = p.channel === 's' ? { defaultChat: 'chat' } : { resource: 'chat', turns: [] };
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: '1.0.0',
        snapshots: [],
        snapshot: { state },
        items: [{ resource: 's', title: 'chat' }],
      },
    });
  });
  const g = new AHP(profile({ kind: 'ahp', url })),
    v = watch();
  t.after(() => {
    v.stop();
    g.close();
  });
  await g.list();
  await g.open('s', v.view);
  await g.send('s', 'hello', 'k');
  assert.equal(v.frames.at(-1).turns[0].items[0].text, 'hello');
  await assert.rejects(g.abort('s'), /拒绝/);
});

test('SSE decoding preserves split Chinese text and service drafts skip project controls only for managed workspaces', async () => {
  const bytes = new TextEncoder().encode('event: test\r\ndata: {"text":"你好"}\r\n\r\n');
  const body = new ReadableStream({
    start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  const eventsSeen: any[] = [];
  await events(new Response(body, { headers: { 'content-type': 'text/event-stream' } }), (type, data) =>
    eventsSeen.push([type, data]),
  );
  assert.deepEqual(eventsSeen, [['test', { text: '你好' }]]);
  const devices = ['workbuddy-pc', 'hermes', 'ahp', 'qwen'].map((provider) => ({
    provider,
    id: provider,
    access: 'ready',
    status: 'online',
  }));
  assert.deepEqual(
    draftTargets({ index: { devices, sessions: [] }, rows: new Map() }, '').devices.map(
      (d: any) => !!d.projectless,
    ),
    [true, true, false, false],
  );
});

test('WorkBuddy opens a scoped ACP channel only after selection and posts a follow-up exactly once', async (t) => {
  const sent: string[] = [];
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const channel = new ReadableStream<Uint8Array>({
    start(c) {
      stream = c;
    },
  });
  const emit = (data: any) =>
    stream.enqueue(encoder.encode('data: ' + JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n\n'));
  t.mock.method(globalThis, 'fetch', async (url: string, opts: any) => {
    if (url.includes('www.workbuddy.cn')) {
      assert.equal(opts.headers.Authorization, 'Bearer account');
      if (url.includes('?page=')) return Response.json({ tasks: [{ task_id: 'task', name: 'One' }], total: 1 });
      return Response.json({
        task_id: 'task',
        status: 'completed',
        link: 'https://acp.workbuddy.cn/sessions/task',
        token: 'session-only',
      });
    }
    assert.equal(opts.headers.Authorization, 'Bearer session-only');
    if (opts.method === 'GET')
      return new Response(channel, {
        headers: { 'Content-Type': 'text/event-stream', 'Acp-Connection-Id': 'stream' },
      });
    assert.equal(opts.headers['Acp-Connection-Id'], 'stream');
    const { method, id, params } = JSON.parse(opts.body);
    sent.push(method);
    if (method === 'session/load') {
      assert.equal(params.sessionId, 'task');
      emit({
        method: 'session/update',
        params: {
          sessionId: 'task',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'prior' } },
        },
      });
    }
    emit({
      id,
      result:
        method === 'initialize'
          ? { protocolVersion: 1, agentCapabilities: { loadSession: true } }
          : { stopReason: 'end_turn' },
    });
    return new Response(null, { status: 202 });
  });
  const w = new WorkBuddy(profile({ kind: 'workbuddy', token: 'account' })),
    v = watch();
  t.after(() => {
    v.stop();
    w.close();
    stream.close();
  });
  assert.equal((await w.list()).items.length, 1);
  assert.deepEqual(sent, []);
  await w.open('task', v.view);
  for (let n = 0; n < 50 && !v.status.length; n++) await delay(10);
  assert.equal(v.status.at(-1), '已连接');
  assert.equal(v.frames.find((f) => f.type === 'turns').turns[0].items[0].text, 'prior');
  assert.deepEqual(await w.result('task', () => {}), { status: 'completed', summary: 'prior' });
  await w.send('task', 'next', 'mid');
  await delay(10);
  assert.deepEqual(sent, ['initialize', 'session/load', 'session/prompt']);
});

test('WorkBuddy reads only replies after the returned message and rejects ambiguous or mixed conversation results', async t => {
  const pc = new WorkBuddyPC(profile({ kind: 'workbuddy-pc', token: 'test' }));
  const cloud = new WorkBuddy(profile({ kind: 'workbuddy', token: 'test' }));
  t.after(() => { pc.close(); cloud.close(); });
  let other = false;
  t.mock.method(globalThis, 'fetch', async (url: string, options: any) => {
    if (url.endsWith('/tasks/x')) return Response.json({ task_id: 'x', status: 'failed' });
    if (url.endsWith('/tasks/y')) return Response.json({ task_id: 'wrong', status: 'completed' });
    if (options.body) return Response.json({ message_id: 'user-1' });
    assert.equal(new URL(url).searchParams.get('message_id'), 'user-1');
    return Response.json({ messages: [
      ...(other ? [{ message_id: 'user-2', role: 'user', content: ['other task'] }] : []),
      { message_id: 'a', role: 'assistant', msg_type: 'text', content: ['reply'] },
    ] });
  });
  const { prompt_id } = await pc.send('assistant', 'demo');
  assert.equal((await pc.result(prompt_id, () => {})).summary, 'reply');
  other = true;
  const uncertain = await pc.result(prompt_id, () => {});
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.summary, undefined);
  assert.equal((await cloud.result('x', () => {})).status, 'failed');
  await assert.rejects(cloud.result('y', () => {}), /不匹配/);
});

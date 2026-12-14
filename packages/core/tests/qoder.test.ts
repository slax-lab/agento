import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProcessTransport } from '../src/stdio';
import { ClaudeClient } from '../src/claude';
import { parseSSE, QoderClient, QoderTranscript, type QoderIO } from '../src/qoder';
import { qoderQuota } from '../src/quota';

// Qoder CLI runs through the same stream protocol client as Claude Code; only
// its label, launch arguments and session store differ.
const id = '11111111-1111-4111-8111-111111111111';
const stored = [{ id, title: 'Refactor login', last_prompt: 'Refactor login', cwd: '/tmp', updated_at: '2026-12-02T00:00:00Z' }];
function qoder(transport: ProcessTransport) {
  let serial = 0;
  return new ClaudeClient({
    label: 'Qoder', alias: 'Qoder', sessionArgs: (fresh, session) => [fresh ? '--session-id' : '--resume', session],
    available: async () => true, uuid: () => String(++serial), sessions: async () => stored, history: async () => [], process: async () => transport,
  });
}

test('Qoder resumes with the Agent SDK flags and names its local device', async () => {
  const launched: string[][] = []; let serial = 0;
  const transport: ProcessTransport = { close: () => {}, write: async m => { if (m.type === 'control_request') queueMicrotask(() => transport.onMessage?.({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })); } };
  const client = new ClaudeClient({ label: 'Qoder', alias: 'Qoder', sessionArgs: (fresh, session) => [fresh ? '--session-id' : '--resume', session], available: async () => true, uuid: () => String(++serial),
    sessions: async () => stored, history: async () => [], process: async (_cwd, args) => { launched.push(args); return transport; } });
  assert.deepEqual(await client.devices(), { devices: [{ device_id: 'localhost', alias: '本机 · Qoder', status: 'online' }] });
  await client.sessions('localhost'); await client.watch('localhost', id, () => {}, () => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(launched.at(-1), ['--resume', id]);
  client.suspend();
});

test('Qoder init exposes slash commands and skills; a signed-out CLI fails the turn instead of hanging', async () => {
  const frames: any[] = [];
  const transport: ProcessTransport = { close: () => {}, write: async m => { if (m.type === 'control_request') queueMicrotask(() => transport.onMessage?.({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })); } };
  const client = qoder(transport);
  await client.sessions('localhost');
  const caps = client.watch('localhost', id, f => frames.push(f), () => {});
  await new Promise(resolve => setTimeout(resolve, 20));
  transport.onMessage?.({ type: 'system', subtype: 'init', model: 'auto', session_id: id, slash_commands: ['compact', 'new'], skills: [{ name: 'verify', description: 'Run checks' }, 'simplify'] });
  const capabilities = await client.capabilities('localhost', id);
  assert.deepEqual(capabilities.skills.map(s => s.name), ['compact', 'new', 'verify', 'simplify']);
  assert.equal(capabilities.models[0].id, 'auto');
  transport.onMessage?.({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in' }] } });
  assert.match(frames.find(f => f.type === 'turns.failed')?.msg ?? '', /Qoder CLI 未登录/);
  caps(); client.suspend();
});

const ok = (data: any) => ({ status: 200, text: JSON.stringify({ data }) });
const raw = (data: any) => ({ status: 200, text: JSON.stringify(data) });
function mockQoder(request: QoderIO['request'], saved: any = {}, canRegister?: QoderIO['canRegister']) {
  const calls: { method: string; path: string; body: any; deviceId?: string }[] = [];
  const streams: { path: string; event: (chunk: string) => void; close: (message: string) => void; closed: boolean; open(): void }[] = [];
  let serial = 0;
  const io: QoderIO = {
    request: async (method, path, body, deviceId) => { calls.push({ method, path, body, deviceId }); return request(method, path, body, deviceId); },
    stream: (path, _deviceId, onEvent, onClose, onOpen) => {
      const stream = { path, event: onEvent, close: onClose, open: onOpen, closed: false };
      streams.push(stream);
      return { close: () => { stream.closed = true; } };
    },
    canRegister,
    load: async () => saved,
    save: async value => { saved = value; },
    uuid: () => `uuid-${++serial}`,
    logout: async () => {},
  };
  return { client: new QoderClient(io), calls, streams, saved: () => saved };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('Qoder labels cloud environments explicitly and preserves custom names and device names', async () => {
  const { client } = mockQoder(async (_method, path) => ok(path.includes('legacy-devices') ? [] : [
    { id: 'desktop', type: 'qoder', name: 'default', connection_status: 'connected' },
    { id: 'cloud', type: 'cloud', name: 'default', is_default: true, connection_status: 'connected' },
    { id: 'custom', type: 'cloud', name: '研发', connection_status: 'connected' },
  ]));
  assert.deepEqual((await client.devices()).devices.map(d => d.alias), ['default', 'Qoder 云端（默认）', 'Qoder 云端 · 研发']);
});

test('Qoder reloads backfilled history after a metadata-only stream and paginates through status pages', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const event = (sequence_num: number, payload: any) => ({ sequence_num, event_type: payload.type, payload });
  const marker = event(50, { type: 'system', subtype: 'history_sync', scope: 'vm', state: 'complete' });
  const message = event(40, { type: 'user', uuid: 'u', message: { content: 'question' } });
  const answer = event(41, { type: 'assistant', uuid: 'a', message: { content: [{ type: 'text', text: 'answer' }] } });
  let synced = false;
  const { client, streams, calls } = mockQoder(async (_method, path) => {
    if (path.endsWith('after_sequence_num=50')) return raw({ data: [message, answer], has_more: true, next_after_sequence_num: 40 });
    if (path.endsWith('after_sequence_num=40')) return ok([event(1, { type: 'user', uuid: 'old', message: { content: 'earlier' } })]);
    if (path.includes('/events?')) return synced ? raw({ data: [marker], has_more: true, next_after_sequence_num: 50 }) : ok([]);
    return raw({ session_id: 's', session_status: 'idle' });
  });
  const frames: any[] = [];
  const stop = client.watch('env', 's', f => frames.push(f), () => {});
  await flush();
  const snapshot = () => frames.filter(f => f.type === 'turns').at(-1);
  assert.deepEqual(snapshot().turns, []);
  synced = true;
  streams[0].event('data: ' + JSON.stringify(marker) + '\n\n');
  streams[0].event('data: ' + JSON.stringify(marker) + '\n\n');
  t.mock.timers.tick(200); await flush();
  assert.deepEqual(snapshot().turns.flatMap((v: any) => v.items.map((i: any) => i.text)), ['question', 'answer']);
  assert.equal(snapshot().has_more, true);
  assert.equal(calls.filter(c => c.path.endsWith('after_sequence_num=50')).length, 1);
  const older = await client.older('env', 's', 'main', 0);
  assert.deepEqual(older.turns.map(turn => turn.turn_id), ['old']);
  assert.equal(older.has_more, false);
  stop(); client.suspend();
});

test('Qoder Web SSE keeps partial frames and joins multiple data lines', () => {
  const carry = { buffer: '' };
  assert.deepEqual(parseSSE('event: message\ndata: {"type":"user",\r', carry), []);
  const events = parseSSE('\ndata: "sequence_num":7}\r\n\r\ndata: {"type":"result"}\n\n', carry);
  assert.deepEqual(events, [{ type: 'user', sequence_num: 7 }, { type: 'result' }]);
  assert.equal(carry.buffer, '');
});

test('Qoder Web transcript retains stream slots across events and resolves controls', () => {
  const reducer = new QoderTranscript();
  const envelope = (payload: any) => ({ event_type: payload.type, payload });
  const stream = (event: any) => envelope({ type: 'stream_event', uuid: 'a', event });
  const events = [
    envelope({ type: 'assistant', uuid: 'a', message: { role: 'assistant', content: [] } }),
    stream({ type: 'message_start', message: { id: 'a' } }),
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '计划' } }),
    stream({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '你好' } }),
    stream({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tool', name: 'Read', input: {} } }),
    stream({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":' } }),
    stream({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"a.ts"}' } }),
    envelope({ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Read', input: { path: 'a.ts' } } }),
  ];
  for (const event of events) reducer.push(event);
  const turn = reducer.turns[0];
  assert.equal(turn.items[0].text, '计划');
  assert.equal(turn.items[1].text, '你好');
  assert.equal(turn.items[2].name, 'Read');
  assert.equal(turn.items[2].input_text, '{"path":"a.ts"}');
  assert.equal(reducer.interactions[0].id, 'r');
  reducer.push(envelope({ type: 'assistant', uuid: 'a', message: { id: 'm', content: [
    { type: 'thinking', thinking: '计划' }, { type: 'text', text: '你好' }, { type: 'tool_use', id: 'tool', name: 'Read', input: { path: 'a.ts' } },
  ] } }));
  assert.equal(reducer.turns.length, 1); assert.equal(reducer.turns[0].items.length, 3); assert.equal(reducer.running, true);
  reducer.push(envelope({ type: 'result' })); assert.equal(reducer.running, false);
  reducer.push(envelope({ type: 'control_response', response: { request_id: 'r' } }));
  assert.deepEqual(reducer.interactions, []);
});

test('Qoder Web lists only the active environment and exposes real running state and capabilities', async () => {
  const remote = {
    session_id: 's', title: 'qodercli: hidden', environment_id: 'env',
    session_context: { cwd: '/work' }, session_status: 'working', worker_status: 'idle',
    last_end_turn_at: '2026-12-02T00:00:00Z', unread: true, pinned: false,
    external_metadata: {
      available_models: [{ modelId: 'auto', name: 'Auto' }], current_model_info: { modelId: 'auto' },
      available_permission_modes: [{ id: 'default', name: 'Default' }], current_permission_mode: 'default',
    },
  };
  const { client, calls } = mockQoder(async (_method, path) => {
    if (path.startsWith('/api/v1/remote/sessions?')) {
      assert.match(path, /exclude_status=archived/); assert.match(path, /pinned=false/); assert.match(path, /sort_by=last_end_turn_at/);
      return ok([remote, { ...remote, session_id: 'other', employee_id: 'someone-else' }, { ...remote, session_id: 'wrong-env', environment_id: 'other-env' }]);
    }
    return path.includes('/events?') ? ok([]) : raw(remote);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  const { items: sessions } = await client.sessions('env');
  assert.deepEqual(sessions.map(s => s.id), ['s']);
  assert.equal(sessions[0].activity, 'turn'); assert.equal(sessions[0].title, 'Qoder 对话');
  const frames: any[] = []; client.watch('env', 's', frame => frames.push(frame), () => {}); await flush();
  assert.equal(frames.find(f => f.type === 'model')?.permission, 'default');
  assert.deepEqual((await client.capabilities('env', 's')).models, [{ id: 'auto', name: 'Auto' }]);
  assert.equal(calls.filter(c => c.path.startsWith('/api/v1/remote/sessions?')).length, 1);
  client.suspend();
});

test('DSH registers a Qoder device only during login and reuses it after restart', async () => {
  let login = false;
  const handler: QoderIO['request'] = async (_method, path) => path === '/api/v1/me'
    ? raw({ id: 'me' }) : raw({ mobile_device_id: '22222222-2222-4222-8222-222222222222' });
  const first = mockQoder(handler, null, () => login);
  assert.equal(await first.client.restore(), false);
  assert.deepEqual(first.calls, []);
  login = true;
  assert.equal(await first.client.restore(), true);
  login = false;
  const next = mockQoder(handler, first.saved(), () => login);
  assert.equal(await next.client.restore(), true);
  assert.deepEqual(next.calls.map(c => c.method), ['GET']);
});

test('Qoder Web registers a valid mobile device once without requiring notification binding', async () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const paths: string[] = [];
  const { client, calls } = mockQoder(async (method, path) => {
    paths.push(`${method} ${path}`);
    if (path === '/api/v1/me') return raw({ id: 'me' });
    if (path === '/api/v1/mobile/devices') return raw({ mobile_device_id: id });
    if (path.endsWith('/bind')) return raw({});
    return ok({ environments: [] });
  });
  await client.restore(); await client.restore();
  assert.equal(calls.filter(c => c.path === '/api/v1/mobile/devices').length, 1);
  assert.equal(calls.filter(c => c.path.endsWith('/bind')).length, 0);
  assert.ok(calls.filter(c => c.path === '/api/v1/me').every(c => c.deviceId === id || c.deviceId === undefined));
  assert.ok(!paths.some(path => path.endsWith('/bind')));
});

test('Qoder Web distinguishes signed-out accounts, API errors in HTTP 200, and transport failures', async () => {
  const signedOut = mockQoder(async () => ({ status: 401, text: JSON.stringify({ errorMessage: 'Sign in required' }) }));
  assert.equal(await signedOut.client.restore(), false);
  const apiError = mockQoder(async () => raw({ errorCode: 'UNAUTHENTICATED', errorMessage: 'Sign in required' }));
  await assert.rejects(apiError.client.restore(), /Sign in required/);
  const offline = mockQoder(async () => { throw new Error('network offline'); });
  await assert.rejects(offline.client.restore(), /network offline/);
});

test('Qoder Web creates a remote session on the first message and returns its real ID', async () => {
  const remote = { session_id: 'remote-1', title: 'Investigate', environment_id: 'env', session_context: { cwd: '/tmp' }, session_status: 'running' };
  const { client } = mockQoder(async (method, path, body: any) => {
    if (method === 'POST' && path === '/api/v1/remote/sessions') {
      assert.equal(body.environment_id, 'env'); assert.equal(body.session_context.cwd, '/tmp');
      assert.equal(body.events[0].payload.type, 'user');
      assert.equal(body.events[0].payload.message.content[0].text, 'Investigate');
      return raw(remote);
    }
    if (path.endsWith('/events')) return ok([]);
    return ok(remote);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  const draft = await client.createSession('env', '/tmp');
  const frames: any[] = []; client.watch('env', draft.id, frame => frames.push(frame), () => {});
  const result = await client.send('env', draft.id, 'Investigate', 'message-1');
  assert.equal(result.accepted, true); assert.equal(result.session.id, 'remote-1');
  assert.equal(frames.find(f => f.type === 'turn.started')?.turn.turn_id, 'message-1');
  client.suspend();
});

test('Qoder Web approval uses web outcomes and control responses clear pending interactions', async () => {
  const control = { sequence_num: 1, event_type: 'control_request', payload: { type: 'control_request', request_id: 'req', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } } };
  const detail = { session_id: 's', environment_id: 'env', session_context: {}, session_status: 'idle' };
  const { client, calls } = mockQoder(async (_method, path) => {
    if (path.startsWith('/api/v1/remote/sessions?')) return ok([detail]);
    if (path.endsWith('/events?order=desc&limit=200')) return ok([control]);
    return path.includes('/events?') ? ok([]) : raw(detail);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  await client.sessions('env');
  const frames: any[] = [];
  client.watch('env', 's', frame => frames.push(frame), () => {});
  await flush();
  assert.equal(frames.find(f => f.type === 'interaction')?.interaction_id, 'req');
  await client.answer('env', 's', 'req', { decision: 'denied', feedback: 'Use a safe command' });
  const post = calls.find(c => c.method === 'POST' && c.path === '/api/v1/remote/sessions/s/events');
  assert.ok(post, JSON.stringify(calls));
  assert.deepEqual(post.body.events[0].payload.response, { subtype: 'success', request_id: 'req', response: { outcome: 'proceed_once', allowed: true, payload: { approved: false, feedback: 'Use a safe command' } } });
  client.suspend();
});

test('Qoder Web older pages prepend only new turns and preserve sequence boundaries', async () => {
  const detail = { session_id: 's', environment_id: 'env', session_context: {}, session_status: 'idle' };
  const event = (sequence_num: number, payload: any) => ({ sequence_num, event_type: payload.type, payload });
  const latest = [
    event(3, { type: 'assistant', uuid: 'new-a', message: { content: [{ type: 'text', text: 'new answer' }] } }),
    event(2, { type: 'user', uuid: 'new-u', message: { content: 'new question' } }),
  ];
  const older = [
    event(1, { type: 'assistant', uuid: 'old-a', message: { content: [{ type: 'text', text: 'old answer' }] } }),
    event(0, { type: 'user', uuid: 'old-u', message: { content: 'old question' } }),
  ];
  const { client, calls } = mockQoder(async (_method, path) => {
    if (path.startsWith('/api/v1/remote/sessions?')) return ok([detail]);
    if (path.includes('after_sequence_num=2')) return { status: 200, text: JSON.stringify({ data: older, has_more: false }) };
    if (path.includes('/events?')) return { status: 200, text: JSON.stringify({ data: latest, has_more: true }) };
    return raw(detail);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  await client.sessions('env'); client.watch('env', 's', () => {}, () => {}); await flush();
  const page = await client.older('env', 's', 'main', 0);
  assert.deepEqual(page.turns.map(t => t.turn_id), ['old-u']);
  assert.deepEqual(page.turns.map(t => t.ordinal), [-1]); assert.equal(page.has_more, false);
  assert.deepEqual(page.turns[0].items.map(i => i.type), ['user_message', 'assistant_message']);
  assert.ok(calls.some(c => c.path.endsWith('after_sequence_num=2')));
  assert.deepEqual((await client.older('env', 's', 'main', -1)).turns, []);
  client.suspend();
});

test('Qoder Web live events deduplicate usage and advance the reconnect boundary', async () => {
  const detail = { session_id: 's', environment_id: 'env', session_context: {}, session_status: 'idle' };
  const { client, streams } = mockQoder(async (_method, path) => {
    if (path.startsWith('/api/v1/remote/sessions?')) return ok([detail]);
    return path.includes('/events?') ? ok([]) : raw(detail);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  await client.sessions('env'); const frames: any[] = [];
  client.watch('env', 's', frame => frames.push(frame), () => {}); await flush();
  const user = { sequence_num: 5, event_type: 'user', payload: { type: 'user', uuid: 'u', message: { content: 'question' } } };
  const start = { sequence_num: 6, event_type: 'stream_event', payload: { type: 'stream_event', uuid: 'a', event: { type: 'message_start', message: { id: 'm', model: 'auto', usage: { input_tokens: 1, output_tokens: 0 } } } } };
  const event = { sequence_num: 7, event_type: 'assistant', created_at: '2026-12-02T00:00:00Z', payload: { type: 'assistant', uuid: 'a', message: { id: 'm', model: 'auto', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 10, output_tokens: 3 } } } };
  streams[0].event(`data: ${JSON.stringify(user)}\n\ndata: ${JSON.stringify(start)}\n\n`);
  const chunk = `data: ${JSON.stringify(event)}\n\n`;
  streams[0].event(chunk); streams[0].event(chunk);
  const usage = frames.filter(f => f.type === 'message.usage');
  assert.equal(usage.length, 1); assert.equal(usage[0].message_id, 'm'); assert.equal(usage[0].usage.input_tokens, 10); assert.equal(usage[0].usage.output_tokens, 3);
  const snapshot = frames.filter(f => f.type === 'turns').at(-1);
  assert.equal(snapshot.turns.length, 1); assert.equal(snapshot.turns[0].turn_id, 'u'); assert.equal(snapshot.turns[0].status, 'ended');
  assert.deepEqual(snapshot.turns[0].items.map((i: any) => i.type), ['user_message', 'assistant_message']);
  assert.equal(frames.find(f => f.type === 'turn.ended')?.turn.turn_id, 'u');
  assert.ok(frames.filter(f => f.type === 'turn.started' || f.type === 'turn.ended').every(f => !f.turn.turn_id.startsWith('run:s')));
  client.suspend();
});

test('Qoder Web reconnects from the last sequence with bounded backoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const detail = { session_id: 's', environment_id: 'env', session_context: {}, session_status: 'idle' };
  const { client, streams } = mockQoder(async (_method, path) => {
    if (path.startsWith('/api/v1/remote/sessions?')) return ok([detail]);
    return path.includes('/events?') ? ok([]) : raw(detail);
  }, { deviceId: '11111111-1111-4111-8111-111111111111' });
  await client.sessions('env');
  const statuses: string[] = [];
  client.watch('env', 's', () => {}, s => statuses.push(s));
  await flush();
  assert.equal(streams.length, 1); assert.match(streams[0].path, /from_sequence_num=0/);
  streams[0].event(`data: ${JSON.stringify({ sequence_num: 7, event_type: 'result', payload: { type: 'result' } })}\n\n`);
  streams[0].close('offline');
  t.mock.timers.tick(999); assert.equal(streams.length, 1);
  t.mock.timers.tick(1); await flush();
  assert.equal(streams.length, 2); assert.match(streams[1].path, /from_sequence_num=7/);
  assert.equal(statuses.at(-1), '正在重连');
  streams[0].open(); assert.equal(statuses.at(-1), '正在重连');
  streams[1].open(); assert.equal(statuses.at(-1), '已连接');
  client.suspend();
});

test('Qoder Credits requests deduplicate across environments sharing one account', async () => {
  const { client, calls } = mockQoder(async (_method, path) => {
    if (path === '/api/v2/me/usages/big_model_credits') return raw({ plan_quota: { remaining_value: 8, limit_value: 10, used_value: 2 } });
    if (path === '/api/v1/me/userplan') return raw({ plan_name: 'Pro' });
    throw new Error(path);
  });
  const rows = await Promise.all([client.quota(), client.quota(), client.quota()]);
  assert.equal(rows[0].balances[0].amount, '8'); assert.equal(rows[0].plan, 'Pro');
  assert.equal(calls.filter(c => c.path === '/api/v2/me/usages/big_model_credits').length, 1);
  assert.equal(calls.filter(c => c.path === '/api/v1/me/userplan').length, 1);
});
test('Qoder Credits preserve numeric strings, separate plan and add-on quotas, and leave missing data unknown', () => {
  const quota = qoderQuota({
    next_reset_at: 1800000000,
    plan_quota: { quota_summary: { used_value: '25', limit_value: '100', remaining_value: '75', usage_percentage: 25 } },
    resource_package_quota: { quota_summary: { used_value: 0, limit_value: 20, remaining_value: 20, usage_percentage: 0 } },
  }, { plan_name: 'Pro' });
  assert.equal(quota.plan, 'Pro'); assert.equal(quota.windows.length, 2); assert.equal(quota.balances.length, 2);
  assert.equal(quota.windows[0].remainingPercent, 75); assert.equal(quota.balances[0].amount, '75');
  assert.ok(quota.windows[0].resetsAt?.endsWith('Z'));
  assert.deepEqual(qoderQuota({}, null).windows, []);
  assert.deepEqual(qoderQuota({}, null).balances, []);
});

test('Qoder keeps child calls, progress and nested output together in history and live replay', () => {
  const reducer = new QoderTranscript();
  const push = (payload: any) => reducer.push({ event_type: payload.type, payload });
  push({ type: 'user', uuid: 'question', message: { content: 'Review this change' } });
  push({ type: 'system', subtype: 'task_started', task_type: 'local_agent', tool_use_id: 'parent', task_id: 'task', subagent_type: 'reviewer', description: 'Review' });
  push({ type: 'assistant', uuid: 'owner', message: { content: [{ type: 'tool_use', name: 'Agent', id: 'parent', input: { subagent_type: 'reviewer' } }] } });
  push({ type: 'system', subtype: 'task_progress', task_id: 'task', description: 'Reading', last_tool_name: 'Read' });
  push({ type: 'assistant', parent_tool_use_id: 'parent', message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] } });
  push({ type: 'user', parent_tool_use_id: 'parent', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: [{ type: 'text', text: 'contents' }] }] } });
  push({ type: 'system', subtype: 'task_notification', task_id: 'task', status: 'completed', summary: 'Done' });
  const items = reducer.turns.flatMap(turn => turn.items);
  assert.deepEqual(items.map(i => i.type), ['user_message', 'subagent']);
  assert.equal(items[1].name, 'reviewer'); assert.equal(items[1].agent_description, 'Review');
  assert.equal(items[1].status, 'completed'); assert.equal(items[1].output, 'Done');
  assert.deepEqual(items[1].agent_steps, [{ id: 'read', role: 'tool', title: 'Read', text: 'contents' }]);
});

test('Qoder retains each child conversation’s speakers and tool arguments when only remote history is available', () => {
  const transcript = new QoderTranscript();
  const record = (id: string, parent: string, role: 'assistant' | 'user', content: any) =>
    transcript.push({ event_id: id, event_type: role, payload: { type: role, parent_tool_use_id: parent, message: { content } } });
  record('first', 'a', 'user', 'Investigate');
  record('second', 'b', 'assistant', [{ type: 'text', text: 'Separate thread' }]);
  record('third', 'a', 'assistant', [{ type: 'tool_use', id: 'read-a', name: 'Read', input: { path: 'file.txt' } }]);
  record('fourth', 'a', 'user', [{ type: 'tool_result', tool_use_id: 'read-a', content: 'File contents' }]);
  record('fifth', 'a', 'assistant', [{ type: 'text', text: 'Finished' }]);
  const [a, b] = transcript.turns.flatMap(t => t.items);
  assert.deepEqual(a.agent_steps.map((step: any) => [step.role, step.text]), [
    ['user', 'Investigate'], ['tool', 'File contents'], ['assistant', 'Finished'],
  ]);
  assert.deepEqual(JSON.parse(a.agent_steps[1].input), { path: 'file.txt' });
  assert.deepEqual(b.agent_steps.map((step: any) => [step.role, step.text]), [['assistant', 'Separate thread']]);
});

test('Qoder archived metadata is scoped to the selected environment even when the server ignores filters', async () => {
  const { client } = mockQoder(async (_method, path) => {
    assert.match(path, /[?&]status=archived/);
    return raw({ data: [
      { session_id: 'live', environment_id: 'a', status: 'active' },
      { session_id: 'other', environment_id: 'b', status: 'archived' },
      { session_id: 'match', environment_id: 'a', status: 'archived' },
    ] });
  });
  assert.deepEqual((await client.archivePage('a')).items.map(s => s.id), ['match']);
});

test('Qoder retries an interrupted saved login without a second registration or looping on sign-out', async () => {
  const saved = { deviceId: '22222222-2222-4222-8222-222222222222' };
  let attempt = 0;
  const { client, calls } = mockQoder(async () => {
    if (!attempt++) throw Error('offline');
    if (attempt === 2) return raw({ id: 'me' });
    return { text: '{}', status: 401 };
  }, saved, () => false);
  await assert.rejects(client.restore(), /offline/);
  assert.equal(client.retryRestore, true);
  assert.equal(await client.restore(), true);
  assert.equal(client.retryRestore, false);
  assert.equal(await client.restore(), false);
  assert.equal(client.retryRestore, false);
  assert.ok(calls.every(c => c.path === '/api/v1/me' && c.deviceId === saved.deviceId));
});

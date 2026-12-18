import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { CodexAccounts } from '../src/codex-accounts';
import { CodexRemoteStream, base64, decode64, unutf8, type Enrollment, type KeyIdentity } from '../src/codex-stream';
import { CodexClient, codexTurn, codexInteraction, codexPermissionLines, codexAutomaticReply, type CodexIO } from '../src/codex';
import { emptyConversation, reduceFrame, type Socket } from '../src/kimi';
const hash = async (text: string) => crypto.createHash('sha256').update(text).digest('base64url');
const key: KeyIdentity = { keyId: 'test-key', algorithm: 'ecdsa_p256_sha256', protectionClass: 'hardware_secure_enclave', publicKeySpkiDerBase64: 'test-public' };
const enrollment: Enrollment = { client_id: 'controller', account_user_id: 'account-user', remote_control_token: 'test-only-token', expires_at: new Date(Date.now() + 3600000).toISOString(), scopes: ['remote_control_controller_websocket'] };
async function fixture(overrides: Record<string, unknown> = {}, initializeError?: string, defer = false) {
  const sent: any[] = [], signed: any[] = []; let serverSeq = 0, closed = false;
  const socket: Socket = { onopen: null, onmessage: null, onerror: null, onclose: null, close() { closed = true; }, send(raw) {
    const e = JSON.parse(raw); sent.push(e);
    if (!defer && e.message?.method === 'initialize') queueMicrotask(() => receive({ ...e, type: 'server_message', seq_id: ++serverSeq, message: { id: e.message.id, ...(initializeError ? { error: { message: initializeError } } : { result: {} }) } }));
  } };
  const receive = (data: unknown) => socket.onmessage?.({ data: JSON.stringify(data) });
  const stream = new CodexRemoteStream({ socket: () => socket, uuid: () => 'stream', sha256: hash, sign: async (_key, payload) => { signed.push(JSON.parse(decode64(payload))); return { signatureDerBase64: 'sig', algorithm: 'ecdsa_p256_sha256' }; } }, 'host', key, enrollment, {});
  const opening = stream.open();
  receive({ type: 'device_key_challenge', purpose: 'remote_control_client_websocket', audience: 'remote_control_client_websocket', clientId: 'controller', accountUserId: 'account-user', targetOrigin: 'https://chatgpt.com', targetPath: '/backend-api/codex/remote/control/client', tokenSha256Base64url: await hash(enrollment.remote_control_token), tokenExpiresAt: Math.floor(Date.parse(enrollment.expires_at) / 1000), scopes: enrollment.scopes, nonce: 'a'.repeat(43), sessionId: 'connection', ...overrides });
  const envelope = (message: any) => ({ type: 'server_message', client_id: 'controller', env_id: 'host', stream_id: 'stream', seq_id: ++serverSeq, message });
  return { stream, sent, signed, receive, opening, socket, envelope, closed: () => closed };
}
test('remote Codex records the serving OS from initialize', async () => {
  const f = await fixture({}, undefined, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const request = f.sent.find(e => e.message?.method === 'initialize');
  f.receive(f.envelope({ id: request.message.id, result: { platformOs: 'macos' } }));
  await f.opening;
  assert.equal(f.stream.platformOs, 'macos');
  f.stream.close();
});
test('a draining Codex history queue can delay initialization but never refreshes this stream heartbeat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const f = await fixture({}, undefined, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  const request = f.sent[1];
  assert.equal(request.message.method, 'initialize');
  const other = { ...request, type: 'server_message_chunk', stream_id: 'sibling' };
  t.mock.timers.tick(80000);
  f.receive(other);
  t.mock.timers.tick(20000);
  f.receive(f.envelope({ id: request.message.id, result: {} }));
  await f.opening;
  t.mock.timers.tick(61000);
  f.receive(other);
  f.stream.wake();
  assert.equal(f.stream.isClosed, true);
});

test('an endless sibling backlog cannot keep a Codex handshake pending indefinitely', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const f = await fixture({}, undefined, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let n = 0; n < 5; n++) {
    t.mock.timers.tick(60000);
    f.receive({ ...f.sent[1], type: 'server_message_chunk', stream_id: 'old' });
  }
  await assert.rejects(f.opening, /initialize.*超时/);
  assert.equal(f.closed(), true);
});

test('Rejected initialization closes the authenticated socket before retry', async () => {
  const f = await fixture({}, 'initialization rejected');
  await assert.rejects(f.opening, /initialization rejected/);
  assert.equal(f.closed(), true); assert.equal(f.stream.isClosed, true);
  assert.equal(f.sent.at(-1).type, 'client_closed');
});
test('Codex signs a session-bound challenge and initializes only after proof', async () => {
  const f = await fixture(); await f.opening;
  assert.equal(f.signed[0].domain, 'codex-device-key-sign-payload/v1');
  assert.equal(f.signed[0].payload.type, 'remoteControlClientConnection');
  assert.equal(f.signed[0].payload.tokenSha256Base64url, await hash(enrollment.remote_control_token));
  assert.equal(f.sent[0].type, 'device_key_proof');
  assert.equal(f.sent[1].message.method, 'initialize'); f.stream.close();
});
test('Codex rejects a challenge for another account before signing', async () => {
  const f = await fixture({ accountUserId: 'different-account' });
  await assert.rejects(f.opening, /不匹配/); assert.equal(f.signed.length, 0); assert.equal(f.sent.length, 0);
});
test('Codex reassembles out-of-order UTF-8 chunks once, rejects sequence gaps', async () => {
  const f = await fixture(); await f.opening;
  const received: any[] = []; f.stream.subscribe(m => received.push(m));
  const message = { method: 'item/agentMessage/delta', params: { delta: '中文 🚀' } }, e = f.envelope(message);
  const bytes = Buffer.from(JSON.stringify(message)), at = Math.floor(bytes.length / 2);
  const chunk = (id: number) => ({ ...e, message: undefined, type: 'server_message_chunk', segment_count: 2, segment_id: id, message_size_bytes: bytes.length, message_chunk_base64: bytes.subarray(id ? at : 0, id ? undefined : at).toString('base64') });
  f.receive(chunk(1)); assert.equal(received.length, 0); f.receive(chunk(0)); f.receive(chunk(0)); assert.deepEqual(received, [message]);
  let error = ''; f.stream.onDisconnect = e => { error = e.message; };
  const next = f.envelope(message); f.receive({ ...next, seq_id: next.seq_id + 1 }); assert.match(error, /序列/); assert.ok(f.stream.isClosed);
});
test('Codex connection loss rejects a sent turn and never replays it', async () => {
  const f = await fixture(); await f.opening;
  const pending = f.stream.rpc('turn/start', { threadId: 'thread', input: [] }); f.socket.onclose?.();
  await assert.rejects(pending, /中断/); assert.equal(f.sent.filter(e => e.message?.method === 'turn/start').length, 1);
});
test('Large native conversation responses above 16 MB are reassembled without losing Unicode', async () => {
  const f = await fixture(); await f.opening;
  try {
    const pending = f.stream.rpc('thread/resume', {}), id = f.sent.at(-1).message.id;
    const text = 'x'.repeat(17 * 1024 * 1024) + '中文🌟', bytes = Buffer.from(JSON.stringify({ id, result: { text } }));
    const envelope = f.envelope(undefined), size = 102400, count = Math.ceil(bytes.length / size);
    for (let i = 0; i < count; i++) f.receive({ ...envelope, type: 'server_message_chunk', segment_id: i, segment_count: count, message_size_bytes: bytes.length, message_chunk_base64: bytes.subarray(i * size, (i + 1) * size).toString('base64') });
    const result = await pending;
    assert.equal(result.text.length, text.length); assert.equal(result.text.slice(-4), '中文🌟'); assert.equal(f.stream.isClosed, false);
  } finally { f.stream.close(); }
});
test('Chunked UTF-8 decoding validates boundaries and malformed code points', () => {
  const text = ('ASCII 中文 🌍 é\0').repeat(3000);
  assert.equal(unutf8(Buffer.from(text)), text);
  for (const bytes of [[0xc0, 0x80], [0xed, 0xa0, 0x80], [0xe2, 0x82], [0xf4, 0x90, 0x80, 0x80], [0x80]]) assert.throws(() => unutf8(new Uint8Array(bytes)), /UTF-8/);
});
test('Final turn snapshot replaces partial streamed items without duplication', () => {
  let state = reduceFrame(emptyConversation(), { type: 'turns', turns: [{ turn_id: 't', ordinal: 0, items: [{ item_id: 'i', type: 'assistant_message', text: 'part' }] }], has_more: false });
  state = reduceFrame(state, { type: 'turn.ended', turn: { turn_id: 't', ordinal: 0, items: [{ item_id: 'i', type: 'assistant_message', text: 'complete' }] } });
  assert.equal(state.turns.length, 1); assert.equal(state.turns[0].items[0].text, 'complete');
});
test('Codex completion summary preserves user and tool items while finalizing the answer', () => {
  let state = reduceFrame(emptyConversation(), { type: 'turn.started', turn: codexTurn({ id: 't', status: 'inProgress', itemsView: 'full', items: [
    { id: 'user', type: 'userMessage', content: [{ type: 'text', text: 'hello' }] },
    { id: 'tool', type: 'commandExecution', command: 'test', aggregatedOutput: 'passed' },
    { id: 'answer', type: 'agentMessage', text: 'part' },
  ] }, 0) });
  const summary = { type: 'turn.ended', turn: codexTurn({ id: 't', status: 'completed', itemsView: 'summary', items: [{ id: 'answer', type: 'agentMessage', text: 'complete' }] }, 0) };
  state = reduceFrame(state, summary); state = reduceFrame(state, summary);
  assert.deepEqual(state.turns[0].items.map(i => i.item_id), ['user', 'tool', 'answer']);
  assert.equal(state.turns[0].items[0].text, 'hello'); assert.equal(state.turns[0].items[2].text, 'complete');
});
test('Device discovery paginates and maps real environment IDs without starting a CLI', async () => {
  const token = 'header.' + base64(JSON.stringify({ exp: Date.now() / 1000 + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: 'account' } })) + '.signature';
  const requests: string[] = [];
  const io = { load: async () => ({ accessToken: token, refreshToken: 'refresh', expiresAt: Date.now() + 3600000 }), request: async (url: string) => { requests.push(url); return { status: 200, text: JSON.stringify(requests.length === 1 ? { items: [{ env_id: 'one', online: true, display_name: 'Mac', host_name: 'studio.local' }], cursor: 'next' } : { items: [{ env_id: 'two', online: false }], cursor: null }) }; } } as unknown as CodexIO;
  const client = new CodexClient(io); await client.restore(); const result = await client.devices();
  assert.equal(result.devices[0].alias, 'Mac');
  assert.equal(result.devices[0].host_name, 'studio.local');
  assert.deepEqual(result.devices.map(d => d.device_id), ['one', 'two']); assert.match(requests[1], /cursor=next/);
});

test('Heartbeat responses consume server sequence numbers', async () => {
  const f = await fixture(); await f.opening;
  const received: any[] = []; f.stream.subscribe(m => received.push(m));
  f.receive({ ...f.envelope(undefined), type: 'pong', status: 'active', skip_history: true });
  f.receive(f.envelope({ method: 'test/notification' }));
  assert.equal(received.length, 1); assert.equal(f.stream.isClosed, false); f.stream.close();
});

test('Enrollment backend user ID and OAuth account user ID remain distinct', async () => {
  const { enrollmentAccountMatches, validateStepUp } = await import('../src/codex-auth');
  const now = Date.now(), identity = { user_id: 'auth-user', chatgpt_account_id: 'workspace', chatgpt_account_user_id: 'workspace-user' };
  const jwt = (data: unknown) => 'header.' + base64(JSON.stringify(data)) + '.signature';
  const login = jwt({ 'https://api.openai.com/auth': identity });
  const stepUp = jwt({ 'https://api.openai.com/auth': identity, scope: 'codex.remote_control.enroll', iat: Math.floor(now / 1000), pwd_auth_time: now, exp: now / 1000 + 300 });
  assert.equal(enrollmentAccountMatches('auth-user', identity), true);
  assert.equal(enrollmentAccountMatches('workspace-user', identity), true);
  assert.equal(enrollmentAccountMatches('unrelated-user', identity), false);
  assert.doesNotThrow(() => validateStepUp(stepUp, login, now));
  const wrong = jwt({ ...JSON.parse(decode64(stepUp.split('.')[1])), 'https://api.openai.com/auth': { ...identity, chatgpt_account_user_id: 'another-account-user' } });
  assert.throws(() => validateStepUp(wrong, login, now), /账号不匹配/);
  assert.throws(() => validateStepUp(stepUp, login, now + 301000), /过期/);
});
test('Challenge expiry parses epoch seconds and rejects malformed values', async () => {
  const { challengeExpiration } = await import('../src/codex-auth');
  assert.equal(challengeExpiration(1790000000), 1790000000000);
  assert.equal(challengeExpiration(new Date(1790000000000).toISOString()), 1790000000000);
  assert.throws(() => challengeExpiration('not a date'), /格式/);
});

function pairedIO(socket: Socket): CodexIO {
  const token = 'header.' + base64(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'workspace' } })) + '.signature';
  return { load: async () => ({ accessToken: token, refreshToken: '', expiresAt: Date.now() + 3600000, clientId: enrollment.client_id, accountUserId: enrollment.account_user_id, key, enrollment, pairedEnvironmentIds: ['host'] }), uuid: () => 'stream', sha256: hash, sign: async () => ({ signatureDerBase64: 'sig', algorithm: key.algorithm }), socket: () => {
    void hash(enrollment.remote_control_token).then(tokenHash => socket.onmessage?.({ data: JSON.stringify({ type: 'device_key_challenge', purpose: 'remote_control_client_websocket', audience: 'remote_control_client_websocket', clientId: enrollment.client_id, accountUserId: enrollment.account_user_id, targetOrigin: 'https://chatgpt.com', targetPath: '/backend-api/codex/remote/control/client', tokenSha256Base64url: tokenHash, tokenExpiresAt: Math.floor(Date.parse(enrollment.expires_at) / 1000), scopes: enrollment.scopes, nonce: 'a'.repeat(43), sessionId: 'connection' }) })); return socket;
  } } as unknown as CodexIO;
}

test('DSH remote hosts unload all six writers while the shared socket stays connected', async t => {
  let seq = 0, closed = false;
  const writers = new Map<string, number | undefined>(), released: string[] = [];
  const receive = (message: unknown) => socket.onmessage?.({ data: JSON.stringify({
    type: 'server_message', client_id: 'controller', env_id: 'host', stream_id: 'stream', seq_id: ++seq, message,
  }) });
  const socket: Socket = { onopen: null, onmessage: null, onerror: null, onclose: null, close() { closed = true; }, send(raw) {
    const m = JSON.parse(raw).message;
    if (m?.id == null) return;
    let result: any = {};
    if (['thread/start', 'thread/resume', 'thread/fork'].includes(m.method)) {
      const id = m.method === 'thread/resume' ? m.params.threadId : m.method === 'thread/fork' ? 'copy' : 'new';
      writers.set(id, m.params.config?.thread_unload_delay_secs);
      result = { thread: { id } };
    }
    if (m.method === 'thread/unsubscribe') {
      // Even a delayed host acknowledges unsubscribe before the writer goes away.
      result = { status: 'unsubscribed' };
      released.push(m.params.threadId);
      if (writers.get(m.params.threadId) === 0) writers.delete(m.params.threadId);
    }
    queueMicrotask(() => receive({ id: m.id, result }));
  } };
  const client = new CodexAccounts(pairedIO(socket), { load: async () => [], save: async () => {} });
  assert.equal(client.attachmentCapabilities.images, true);
  t.after(() => client.suspend());
  await client.restore();
  const ids = ['a', 'b', 'c', 'd'];
  await Promise.all(ids.map(id => client.send('host', id, 'sample', id)));
  await client.createSession('host', '/tmp');
  await client.send('host', 'new', 'sample', 'first');
  await client.sessionAction('host', 'a', 'fork');
  assert.equal(writers.size, 6);
  for (const threadId of [...ids, 'new']) receive({ method: 'turn/completed', params: { threadId } });
  await client.releaseIdleThreads();
  assert.deepEqual(released.sort(), [...ids, 'copy', 'new'].sort());
  assert.equal(writers.size, 0);
  assert.equal(closed, false);
});

test('Newly started thread sends its first turn without resuming a missing rollout', async () => {
  const methods: string[] = []; let seq = 0, persisted = false;
  const socket: Socket = { onopen: null, onmessage: null, onerror: null, onclose: null, close() {}, send(raw) {
    const e = JSON.parse(raw), m = e.message; if (!m?.method) return;
    methods.push(m.method); if (m.id == null) return;
    let result: any = {}, error: any;
    if (m.method === 'thread/start') result = { thread: { id: 'new-thread', cwd: '/tmp', createdAt: 1 } };
    if (m.method === 'thread/resume' && !persisted) error = { message: 'no rollout found for thread id new-thread' };
    if (m.method === 'turn/start') { persisted = true; result = { turn: { id: 'first-turn' } }; }
    if (m.method === 'thread/turns/list') result = { data: [{ id: 'first-turn', status: 'completed', items: [] }], nextCursor: null };
    queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify({ ...e, type: 'server_message', seq_id: ++seq, message: { id: m.id, ...(error ? { error } : { result }) } }) }));
  } };
  const client = new CodexClient(pairedIO(socket)); await client.restore();
  try {
    const session = await client.createSession('host', '/tmp');
    const watchOnce = async () => {
      const frames: any[] = []; let stop = () => {};
      await new Promise<void>((resolve, reject) => { stop = client.watch('host', session.id, f => frames.push(f), status => { if (status === '已连接') resolve(); else if (!['正在连接', '正在重连'].includes(status)) reject(new Error(status)); }); });
      stop(); return frames;
    };
    const fresh = await watchOnce(); assert.equal(fresh[0].turns.length, 0); assert.equal(methods.includes('thread/resume'), false);
    await client.send('host', session.id, 'test', 'unique-message');
    const resumed = await watchOnce(); assert.equal(resumed[0].turns.length, 1); assert.equal(methods.includes('thread/resume'), true);
  } finally { client.suspend(); }
});
test('approval and question answers map to the Codex app-server decisions', async () => {
  const client = new CodexClient({} as CodexIO);
  const replies: unknown[] = [];
  const stream = { respond: (_id: unknown, result: unknown) => { replies.push(result); } };
  const approvals = (client as any).approvals as Map<string, unknown>;
  const ask = async (method: string, body: unknown, params: unknown = {}) => { approvals.set('r', { stream, id: 1, method, params }); await client.answer('d', 's', 'r', body); return replies.pop(); };
  assert.deepEqual(await ask('item/commandExecution/requestApproval', { decision: 'approved' }), { decision: 'accept' });
  assert.deepEqual(await ask('item/commandExecution/requestApproval', { decision: 'approved', scope: 'session' }), { decision: 'acceptForSession' });
  assert.deepEqual(await ask('item/fileChange/requestApproval', { decision: 'rejected' }), { decision: 'decline' });
  assert.deepEqual(await ask('item/fileChange/requestApproval', { decision: 'cancelled' }), { decision: 'cancel' });
  const questions = { questions: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
  assert.deepEqual(await ask('item/tool/requestUserInput', { answers: { a: { kind: 'single', option_id: '测试' }, b: { kind: 'multiWithOther', option_ids: ['x'], other_text: ' 补充 ' }, c: { kind: 'skipped' } } }, questions),
    { answers: { a: { answers: ['测试'] }, b: { answers: ['x', '补充'] }, c: { answers: [] } } });
  assert.equal(approvals.size, 0);
});

const answerer = () => {
  const client = new CodexClient({} as CodexIO), replies: unknown[] = [];
  const stream = { respond: (_id: unknown, result: unknown) => { replies.push(result); } };
  const approvals = (client as any).approvals as Map<string, unknown>;
  const ask = async (method: string, body: unknown, params: unknown = {}) => { approvals.set('r', { stream, id: 1, method, params }); await client.answer('d', 's', 'r', body); return replies.pop(); };
  return { ask, approvals };
};
test('permission approvals show the requested scope and grant it per turn or session', async () => {
  const permissions = { fileSystem: { entries: [{ access: 'write', path: { type: 'path', path: '/repo/out' } }, { access: 'read', path: { type: 'special', value: { kind: 'project_roots', subpath: 'docs' } } }], write: ['/tmp/legacy'] }, network: { enabled: true } };
  const lines = codexPermissionLines(permissions);
  assert.deepEqual(lines, ['写入：/repo/out', '读取：项目目录 / docs', '写入：/tmp/legacy', '访问网络']);
  const shown = codexInteraction('item/permissions/requestApproval', { reason: '需要写入构建目录', permissions });
  assert.equal(shown.kind, 'approval'); assert.deepEqual(shown.request.permissions_text, lines); assert.equal(shown.request.action, '需要写入构建目录'); assert.equal(shown.request.session_scope, true);
  const { ask, approvals } = answerer(), params = { threadId: 't', permissions };
  assert.deepEqual(await ask('item/permissions/requestApproval', { decision: 'approved' }, params), { permissions, scope: 'turn' });
  assert.deepEqual(await ask('item/permissions/requestApproval', { decision: 'approved', scope: 'session' }, params), { permissions, scope: 'session' });
  assert.deepEqual(await ask('item/permissions/requestApproval', { decision: 'rejected' }, params), { permissions: {}, scope: 'turn' });
  assert.equal(approvals.size, 0);
});
test('"允许并记住" sends the proposed execpolicy or network amendment', async () => {
  const { ask } = answerer(), prefix = ['npm', 'test'];
  const params = { command: 'npm test -- --watch', proposedExecpolicyAmendment: prefix };
  assert.equal(codexInteraction('item/commandExecution/requestApproval', params).request.remember_label, '允许并记住此类命令');
  assert.deepEqual(await ask('item/commandExecution/requestApproval', { decision: 'approved', scope: 'remember' }, params), { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } } });
  const network = { networkApprovalContext: { host: 'registry.npmjs.org', protocol: 'https' }, proposedNetworkPolicyAmendments: [{ action: 'deny', host: 'x' }, { action: 'allow', host: 'registry.npmjs.org' }] };
  assert.equal(codexInteraction('item/commandExecution/requestApproval', network).request.action, '访问网络：registry.npmjs.org（https）');
  assert.deepEqual(await ask('item/commandExecution/requestApproval', { decision: 'approved', scope: 'remember' }, network), { decision: { applyNetworkPolicyAmendment: { network_policy_amendment: { action: 'allow', host: 'registry.npmjs.org' } } } });
  // Offered decisions are authoritative; a one-time human checkpoint offers no shortcuts.
  const offered = { command: 'git push', availableDecisions: ['accept', 'decline', 'cancel'] };
  assert.equal(codexInteraction('item/commandExecution/requestApproval', offered).request.session_scope, false);
  assert.equal(codexInteraction('item/commandExecution/requestApproval', offered).request.remember_label, undefined);
  await assert.rejects(answerer().ask('item/commandExecution/requestApproval', { decision: 'approved', scope: 'remember' }, { kind: 'humanCommand', proposedExecpolicyAmendment: prefix }), /没有可记住/);
  await assert.rejects(answerer().ask('item/commandExecution/requestApproval', { decision: 'approved', scope: 'session' }, offered), /单次/);
});
test('MCP elicitations can be declined or cancelled; links and empty forms can be accepted', async () => {
  const { ask } = answerer();
  const form = { serverName: 'jira', threadId: 't', mode: 'form', message: '选择项目', requestedSchema: { type: 'object', properties: { project: { type: 'string', title: '项目' } }, required: ['project'] } };
  const shown = codexInteraction('mcpServer/elicitation/request', form);
  assert.equal(shown.kind, 'approval'); assert.equal(shown.request.can_approve, false); assert.match(String(shown.request.tool_input_display), /项目（必填）/);
  assert.deepEqual(await ask('mcpServer/elicitation/request', { decision: 'rejected' }, form), { action: 'decline' });
  assert.deepEqual(await ask('mcpServer/elicitation/request', { answers: {}, dismissed: true }, form), { action: 'cancel' });
  await assert.rejects(answerer().ask('mcpServer/elicitation/request', { decision: 'approved' }, form), /桌面端/);
  const url = { serverName: 'github', threadId: 't', mode: 'url', elicitationId: 'e', message: '授权 GitHub', url: 'https://github.com/login/device' };
  assert.equal(codexInteraction('mcpServer/elicitation/request', url).request.link, url.url);
  assert.deepEqual(await ask('mcpServer/elicitation/request', { decision: 'approved' }, url), { action: 'accept' });
  assert.equal(codexInteraction('mcpServer/elicitation/request', { ...url, url: 'file:///etc/passwd' }).request.can_approve, false);
  assert.deepEqual(await ask('mcpServer/elicitation/request', { decision: 'approved' }, { ...form, requestedSchema: { type: 'object', properties: {} } }), { action: 'accept', content: {} });
});
test('legacy approvals answer with ReviewDecision values', async () => {
  const { ask } = answerer();
  assert.deepEqual(await ask('execCommandApproval', { decision: 'approved', scope: 'session' }, { conversationId: 't', command: ['ls'] }), { decision: 'approved_for_session' });
  assert.deepEqual(await ask('applyPatchApproval', { decision: 'rejected' }, { conversationId: 't' }), { decision: 'denied' });
  assert.equal(codexInteraction('execCommandApproval', { command: ['git', 'status'] }).request.action, 'git status');
});
test('local app-server: server requests become interactions or automatic replies, notices stay in the timeline', async () => {
  const listeners = new Set<(m: any) => void>(), replies: any[] = [];
  const stream = {
    rpc: async (method: string) => method === 'thread/turns/list' ? { data: [{ id: 'turn-1', status: 'inProgress', items: [] }], nextCursor: null } : method === 'thread/goal/get' ? { goal: null } : {},
    respond: (id: unknown, result: unknown) => replies.push({ id, result }), reject: (id: unknown, error: string) => replies.push({ id, error }),
    subscribe: (l: (m: any) => void) => { listeners.add(l); return () => listeners.delete(l); }, subscribeClose: () => () => {}, close() {}, isClosed: false,
  };
  const client = new CodexClient({ uuid: () => 'id' } as unknown as CodexIO, { available: async () => true, connect: async () => stream as any });
  const frames: any[] = [], statuses: string[] = [];
  await new Promise<void>(resolve => { client.watch('localhost', 'thread', f => frames.push(f), s => { statuses.push(s); if (s === '已连接') resolve(); }); });
  const emit = (m: any) => { for (const l of listeners) l(m); };
  emit({ id: 7, method: 'item/permissions/requestApproval', params: { threadId: 'thread', turnId: 'turn-1', itemId: 'i', cwd: '/repo', startedAtMs: 1, permissions: { network: { enabled: true } } } });
  emit({ id: 8, method: 'item/tool/call', params: { threadId: 'thread', turnId: 'turn-1', callId: 'c', tool: 'lookup', arguments: {} } });
  emit({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  emit({ id: 10, method: 'currentTime/read', params: {} });
  emit({ method: 'error', params: { threadId: 'thread', turnId: 'turn-1', willRetry: true, error: { message: 'stream disconnected' } } });
  emit({ method: 'item/fileChange/outputDelta', params: { threadId: 'thread', turnId: 'turn-1', itemId: 'f', delta: 'patched' } });
  emit({ method: 'item/mcpToolCall/progress', params: { threadId: 'thread', turnId: 'turn-1', itemId: 'm', message: '50%' } });
  emit({ method: 'thread/archived', params: { threadId: 'thread' } });
  const pending = frames.find(f => f.type === 'interaction');
  assert.equal(pending.interaction_id, '7'); assert.deepEqual(pending.request.permissions_text, ['访问网络']);
  assert.equal(replies.find(r => r.id === 8).result.success, false);
  assert.match(replies.find(r => r.id === 9).error, /不托管/);
  assert.equal(typeof replies.find(r => r.id === 10).result.currentTimeAt, 'number');
  assert.equal(replies.some(r => r.id === 7), false);
  assert.deepEqual(statuses.slice(-1), ['已连接']);
  const notice = frames.find(f => f.type === 'item.started' && f.item.item_id === 'error:turn-1');
  assert.equal(notice.item.name, '正在重试'); assert.equal(notice.item.input_text, 'stream disconnected');
  assert.deepEqual(frames.filter(f => f.type === 'item.delta').map(f => [f.item_id, f.field, f.delta]), [['f', 'output', 'patched'], ['m', 'output', '50%\n']]);
  assert.deepEqual(frames.find(f => f.type === 'session'), { type: 'session', change: 'archived', session: { id: 'thread' } });
  await client.answer('localhost', 'thread', '7', { decision: 'approved' });
  assert.deepEqual(replies.at(-1), { id: 7, result: { permissions: { network: { enabled: true } }, scope: 'turn' } });
  client.suspend();
});
test('automatic replies refuse unknown server requests instead of leaving them pending', () => {
  assert.match((codexAutomaticReply('attestation/generate', {}) as any).error, /证明/);
  assert.match((codexAutomaticReply('future/request', {}) as any).error, /future\/request/);
});
test('thread/compact/start sends only the thread id and is hidden once unsupported', async () => {
  const calls: any[] = []; let supported = true;
  const stream = { rpc: async (method: string, params: any) => { calls.push({ method, params }); if (!supported) throw Object.assign(new Error('Method not found'), { code: -32601 }); return {}; }, respond() {}, subscribe: () => () => {}, subscribeClose: () => () => {}, close() {}, isClosed: false };
  const client = new CodexClient({ uuid: () => 'id' } as unknown as CodexIO, { available: async () => true, connect: async () => stream as any });
  await client.compact('localhost', 'thread');
  assert.deepEqual(calls.at(-1), { method: 'thread/compact/start', params: { threadId: 'thread' } });
  await assert.rejects(client.compact('localhost', 'thread', '保留接口约定'), /自定义/);
  supported = false;
  await assert.rejects(client.compact('localhost', 'thread'), /不支持/);
  assert.equal((await client.capabilities('localhost', 'thread', '/repo')).compact, false);
  client.suspend();
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HostGates } from '../src/request-governor';
import { emptyConversation, reduceFrame, KimiClient, kimiAnswer, kimiMcpRows, kimiSessionActions, type Runtime, type Socket, type Tokens } from '../src/kimi';
test('Kimi uses session media for replayed images and never retries an access failure against global files', async () => {
  const urls: string[] = [];
  let status = 200;
  const client = new KimiClient({
    load: async () => ({ accessToken: 'test', expiresAt: Date.now() + 3600000, deviceId: 'device' }),
    request: async (url: string) => ({ status: 200, text: JSON.stringify({
      paths: url.includes('/legacy/') ? {} : { '/api/v1/sessions/{session_id}/media/{file_id}': { get: {} } },
    }) }),
    binary: async (url: string) => { urls.push(url); return { status, dataBase64: 'QQ==', mime: 'image/png' }; },
  } as unknown as Runtime);
  await client.restore();
  const image = await client.readAttachment('mac', 'f_1', 'fork 2');
  assert.equal(image.mime, 'image/png');
  await client.readAttachment('legacy', 'f_1', 'fork 2');
  await client.readAttachment('mac', 'f_file');
  status = 403;
  await assert.rejects(client.readAttachment('mac', 'f_2', 'fork 3'), /403/);
  await assert.rejects(client.readAttachment('mac', '../f_1', 'fork 2'));
  assert.deepEqual(urls.map(url => url.slice(url.indexOf('/devices/'))), [
    '/devices/mac/api/v1/sessions/fork%202/media/f_1',
    '/devices/legacy/api/v1/files/f_1',
    '/devices/mac/api/v1/files/f_file',
    '/devices/mac/api/v1/sessions/fork%203/media/f_2',
  ]);
});

test('Kimi downloads project files using the session-scoped download action and encoded path segments',async()=>{
  const urls:string[]=[];
  const client=new KimiClient({
    load:async()=>({accessToken:'test',expiresAt:Date.now()+3600000,deviceId:'device'}),
    binary:async(url:string)=>{urls.push(url);return {status:200,dataBase64:'QQ=='};},
  } as unknown as Runtime);
  await client.restore();
  await client.readFile('mac','session','/work/docs/中 文.md','/work');
  assert.ok(urls[0].endsWith('/devices/mac/api/v1/sessions/session/fs/docs/%E4%B8%AD%20%E6%96%87.md:download?allow_external_symlinks=false'));
  await client.readFile('mac','session','/monitor/agent/a b.md','/work');
  assert.ok(urls[1].endsWith('/sessions/session/fs//monitor/agent/a%20b.md:download?allow_external_symlinks=false'));
  await assert.rejects(client.readFile('mac','session','/work/../secret','/work'));
  await assert.rejects(client.readFile('mac','session','docs/a.md','/work'));
  assert.equal(urls.length,2);
});

test('snapshot after reconnect replaces partial deltas; final item is authoritative', () => {
  const snapshot = { type: 'turns', agent_id: 'main', has_more: false, turns: [{ turn_id: 't', ordinal: 1, items: [{ item_id: 'i', type: 'assistant_message', text: 'Hello' }] }] };
  let state = reduceFrame(emptyConversation(), snapshot);
  state = reduceFrame(state, { type: 'item.delta', turn_id: 't', item_id: 'i', field: 'text', delta: '!' });
  assert.equal(state.turns[0].items[0].text, 'Hello!');
  state = reduceFrame(state, snapshot);
  assert.equal(state.turns[0].items[0].text, 'Hello');
  state = reduceFrame(state, { type: 'item.ended', turn_id: 't', item: { item_id: 'i', type: 'assistant_message', text: 'Hello world' } });
  assert.equal(state.turns[0].items.length, 1);
  assert.equal(state.turns[0].items[0].text, 'Hello world');
});
test('repeated approval frames do not duplicate and ended approvals disappear', () => {
  const frame = { type: 'interaction', interaction_id: 'a', status: 'pending' };
  let state = reduceFrame(reduceFrame(emptyConversation(), frame), frame);
  assert.equal(state.interactions.length, 1);
  state = reduceFrame(state, { ...frame, status: 'ended' });
  assert.equal(state.interactions.length, 0);
});
test('concurrent requests share one token refresh and preserve prompt id on retry', async () => {
  let refreshes = 0; const requests: any[] = [];
  const io: Runtime = {
    uuid: () => 'device', load: async () => ({ accessToken: 'expired', refreshToken: 'refresh', expiresAt: 0, deviceId: 'device' }), save: async () => {}, socket: () => { throw new Error('unused'); },
    request: async (url, options) => {
      if (url.includes('/oauth/token')) { refreshes++; await new Promise(resolve => setTimeout(resolve, 10)); return { status: 200, text: JSON.stringify({ access_token: 'new', refresh_token: 'next', expires_in: 900 }) }; }
      requests.push(options); return { status: 200, text: JSON.stringify({ code: 0, data: {} }) };
    },
  };
  const client = new KimiClient(io); await client.restore();
  await Promise.all([client.devices(), client.send('host', 'session', 'hi', 'stable-id')]);
  assert.equal(refreshes, 1);
  assert.equal(requests[1].headers.Authorization, 'Bearer new');
  assert.equal(JSON.parse(requests[1].body).prompt_id, 'stable-id');
});

test('stop uses :cancel when the host advertises it and falls back to :abort; steer posts to /steer', async () => {
  const run = async (paths: Record<string, unknown>) => {
    const calls: { url: string; body?: string }[] = [];
    const io: Runtime = {
      uuid: () => 'device', load: async () => ({ accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 3600000, deviceId: 'device' }), save: async () => {}, socket: () => { throw new Error('unused'); },
      request: async (url, options) => {
        calls.push({ url, body: options?.body });
        if (url.endsWith('/openapi.json')) return { status: 200, text: JSON.stringify({ paths }) };
        return { status: 200, text: JSON.stringify({ code: 0, data: {} }) };
      },
    };
    const client = new KimiClient(io); await client.restore();
    await client.abort('host', 'sess');
    await client.steer('host', 'sess', 'change course', 'steer-1');
    return calls.filter(c => !c.url.endsWith('/openapi.json'));
  };
  const modern = await run({ '/api/v1/sessions/{session_id}:cancel': { post: {} }, '/api/v1/sessions/{session_id}/steer': { post: {} } });
  assert.match(modern[0].url, /\/sessions\/sess:cancel$/);
  assert.deepEqual(JSON.parse(modern[0].body!), { include_background: true });
  assert.match(modern[1].url, /\/sessions\/sess\/steer$/);
  assert.deepEqual(JSON.parse(modern[1].body!), { prompt_id: 'steer-1', content: [{ type: 'text', text: 'change course' }] });
  const legacy = await run({ '/api/v1/sessions/{session_id}:abort': { post: {} } });
  assert.match(legacy[0].url, /\/sessions\/sess:abort$/);
  assert.deepEqual(JSON.parse(legacy[0].body!), {});
});
test('interaction replies carry the kind Kimi requires', () => {
  assert.deepEqual(kimiAnswer({ decision: 'approved' }), { kind: 'approval', decision: 'approved' });
  assert.deepEqual(kimiAnswer({ decision: 'approved', scope: 'session' }), { kind: 'approval', decision: 'approved', scope: 'session' });
  assert.deepEqual(kimiAnswer({ decision: 'rejected', feedback: '  先别推送  ' }), { kind: 'approval', decision: 'rejected', feedback: '先别推送' });
  assert.deepEqual(kimiAnswer({ answers: { a: { kind: 'single', option_id: 'x' }, b: { kind: 'skipped' } }, method: 'click' }), { kind: 'question', answers: { a: { kind: 'single', option_id: 'x' }, b: { kind: 'skipped' } }, method: 'click' });
  assert.deepEqual(kimiAnswer({ answers: { a: { kind: 'multiWithOther', option_ids: ['x'], other_text: 'y' } } }), { kind: 'question', answers: { a: { kind: 'multi_with_other', option_ids: ['x'], other_text: 'y' } } });
  // The host accepts exactly one of `answers` and `dismissed`.
  assert.deepEqual(kimiAnswer({ answers: {}, dismissed: true }), { kind: 'question', dismissed: true });
  assert.deepEqual(kimiAnswer({ decision: 'approved', selected_label: '开始实现' }), { kind: 'approval', decision: 'approved', selected_label: '开始实现' });
  assert.deepEqual(kimiAnswer({ answers: { a: { kind: 'other', text: '自由输入' } } }), { kind: 'question', answers: { a: { kind: 'other', text: '自由输入' } } });
  assert.deepEqual(kimiAnswer({ kind: 'approval', decision: 'cancelled' }), { kind: 'approval', decision: 'cancelled' });
});


type FakeSocket = Socket & { url: string; sent: any[]; closed: number; open(): void; message(frame: unknown): void; drop(error?: boolean): void };
function socketFixture(options: { tokens?: Tokens; request?: Runtime['request'] } = {}) {
  const sockets: FakeSocket[] = [], tokens: string[] = []; let id = 0;
  const io: Runtime = {
    uuid: () => 'r' + ++id,
    load: async () => options.tokens || { accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 3600000, deviceId: 'device' },
    save: async () => {},
    request: options.request || (async () => ({ status: 200, text: '{"code":0,"data":{}}' })),
    socket: (url, token) => {
      tokens.push(token);
      const ws: FakeSocket = {
        url, sent: [], closed: 0, onopen: null, onmessage: null, onclose: null, onerror: null,
        send(data) { if (this.closed) throw new Error('closed'); this.sent.push(JSON.parse(data)); },
        close() { this.closed++; },
        open() { this.onopen?.(); }, message(frame) { this.onmessage?.({ data: JSON.stringify(frame) }); },
        drop(error = false) { if (error) this.onerror?.(); this.onclose?.(); },
      };
      sockets.push(ws); return ws;
    },
  };
  return { client: new KimiClient(io), sockets, tokens };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('Kimi broadcasts go to the device and the matching fork only', async t => {
  const { client, sockets } = socketFixture();
  await client.restore();
  const received: string[] = [];
  for (const id of ['parent', 'fork1', 'fork2', undefined]) {
    t.after(client.watch('host', id, f => received.push((id ?? 'device') + '/' + f.change), () => {}));
    await tick();
  }
  for (const ws of sockets) {
    ws.open();
    for (const change of ['updated', 'archived', 'restored', 'deleted'])
      ws.message({ type: 'session', change, session: { id: 'fork1' } });
  }
  assert.deepEqual(received, ['fork1', 'device'].flatMap(id =>
    ['updated', 'archived', 'restored', 'deleted'].map(change => id + '/' + change)));
});

test('Kimi watches one task on the existing socket, scopes UTF-8 output and never replays task.stop',async()=>{
  const {client,sockets}=socketFixture(); await client.restore();
  const release=client.watch('host','sess',()=>{},()=>{});await tick();
  const ws=sockets[0];ws.open();ws.message({type:'response',code:0,request_id:ws.sent[0].request_id});
  const task={agent_id:'main',task_id:'same'};
  const output=client.taskCommand('host','sess',task,'watch');
  const watch=ws.sent.at(-1);
  assert.equal(watch.type,'task.watch');assert.equal(watch.tail_bytes,32768);
  for (const [agent_id,offset,text] of [['other',0,'x'],['main',0,'中'],['main',0,'中'],['main',3,'文']])
    ws.message({type:'task.output',session_id:'sess',task_id:'same',agent_id,offset,text});
  ws.message({type:'response',request_id:watch.request_id,code:0});
  assert.equal((await output).output,'中文');
  await client.taskCommand('host','sess',task,'watch');
  assert.equal(ws.sent.filter(v=>v.type==='task.watch').length,1);
  const bg=client.taskCommand('host','sess',task,'background');
  assert.equal(ws.sent.at(-1).type,'task.background');
  ws.message({type:'response',request_id:ws.sent.at(-1).request_id,code:0,task:{...task,detached:true}});
  assert.ok((await bg).detached);
  const stopped=client.taskCommand('host','sess',task,'stop');
  release();
  await assert.rejects(stopped,/断开/);
  assert.equal(ws.sent.filter(v=>v.type==='task.stop').length,1);
  assert.equal(sockets.length,1);
});

test('one dropped Kimi socket schedules exactly one reconnect even when onerror and onclose both fire', async () => {
  const { client, sockets } = socketFixture(); await client.restore();
  const statuses: string[] = [], stop = client.watch('host', 'sess', () => {}, s => statuses.push(s));
  await tick(); assert.equal(sockets.length, 1);
  sockets[0].open(); sockets[0].message({ type: 'response', request_id: sockets[0].sent[0].request_id, code: 0 });
  sockets[0].message({ type: 'turns', turns: [], has_more: false, agent_id: 'main' });
  sockets[0].drop(true); sockets[0].drop();
  assert.equal(statuses.filter(s => s === '连接中断，自动重连').length, 1);
  await wait(1300); assert.equal(sockets.length, 2, 'a single backoff timer reconnects once');
  sockets[1].open();
  assert.equal(sockets[1].sent[0].type, 'subscribe', 'the subscription is restored on the new socket');
  assert.equal(sockets[1].sent[0].session_id, 'sess');
  stop(); assert.ok(sockets[1].closed >= 1);
});

test('a failing pong send reconnects instead of being reported as an unparsable message', async () => {
  const { client, sockets } = socketFixture(); await client.restore();
  const statuses: string[] = [], stop = client.watch('host', undefined, () => {}, s => statuses.push(s));
  await tick(); sockets[0].open(); sockets[0].closed = 1;
  sockets[0].message({ type: 'ping' });
  assert.ok(!statuses.includes('无法解析远程消息'));
  assert.equal(statuses.at(-1), '连接中断，自动重连');
  stop();
});

test('subscription replies are matched by request id; transient failures retry on the same socket', async () => {
  const { client, sockets } = socketFixture(); await client.restore();
  const frames: any[] = [], statuses: string[] = [];
  const stop = client.watch('host', 'sess', f => frames.push(f), s => statuses.push(s));
  await tick(); const ws = sockets[0]; ws.open();
  ws.message({ type: 'response', request_id: 'unrelated', code: 50001, msg: 'other command' });
  assert.ok(!statuses.includes('other command'), 'replies to other commands are ignored');
  ws.message({ type: 'response', request_id: ws.sent[0].request_id, code: 40931, msg: 'session occupied' });
  assert.equal(statuses.at(-1), 'session occupied');
  await wait(300);
  assert.equal(ws.sent.filter(f => f.type === 'subscribe').length, 2, 'retried after 250 ms');
  ws.message({ type: 'response', request_id: ws.sent.at(-1).request_id, code: 0 });
  assert.deepEqual(frames.at(-1), { type: 'interaction', reset: true, session_id: 'sess' });
  assert.equal(sockets.length, 1);
  stop();
});

test('a missing Kimi session is reported once and not retried', async () => {
  const { client, sockets } = socketFixture(); await client.restore();
  const frames: any[] = [], statuses: string[] = [];
  const stop = client.watch('host', 'gone', f => frames.push(f), s => statuses.push(s));
  await tick(); sockets[0].open();
  sockets[0].message({ type: 'response', request_id: sockets[0].sent[0].request_id, code: 40401, msg: 'session gone does not exist' });
  await wait(400);
  assert.equal(sockets[0].sent.filter(f => f.type === 'subscribe').length, 1);
  assert.equal(frames.at(-1).type, 'turns.failed');
  assert.equal(statuses.at(-1), '会话不存在或已删除');
  stop();
});

test('pings alone prove the device connection; plain frames do not reset host backoff', async () => {
  const { client, sockets } = socketFixture(); await client.restore();
  const gates = (client as any).gates;
  gates.failure('host', new Error('earlier drop'));
  gates.reset('host');
  const stop = client.watch('host', 'sess', () => {}, () => {});
  await tick(); sockets[0].open();
  gates.failure('host', new Error('another watcher dropped'));
  sockets[0].message({ type: 'agent', agent_id: 'main', status: 'idle' });
  assert.ok(gates.check('host').wait > 0, 'an ordinary frame does not clear the shared backoff');
  sockets[0].message({ type: 'turns', turns: [], has_more: false, agent_id: 'main' });
  assert.equal(gates.check('host').wait, 0);
  assert.equal(client.hasLiveConnection('host'), true);
  assert.equal(client.hasLiveConnection('other'), false);
  stop();
  assert.equal(client.hasLiveConnection('host'), false);
});

test('repeated handshake failures force one token refresh; refresh outages are retryable, not fatal', async t => {
  // Advance the gate and its timer together. A real timer can fire just
  // before the gate deadline and legitimately park for another 250 ms.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  let refreshes = 0;
  const { client, sockets, tokens } = socketFixture({ request: async url => {
    if (url.includes('/oauth/token')) { refreshes++; return { status: 200, text: JSON.stringify({ access_token: 'fresh', refresh_token: 'next', expires_in: 900 }) }; }
    return { status: 200, text: '{"code":0,"data":{}}' };
  } });
  await client.restore();
  (client as any).gates = new HostGates(Date.now, () => 0);
  const stop = client.watch('host', undefined, () => {}, () => {});
  try {
    await tick(); sockets[0].drop(); t.mock.timers.tick(500); await tick();
    assert.equal(refreshes, 0, 'one failed handshake keeps the token');
    sockets[1].drop(); t.mock.timers.tick(1000); await tick();
    assert.equal(refreshes, 1);
    assert.deepEqual(tokens, ['token', 'token', 'fresh']);
  } finally { stop(); }

  const outage = socketFixture({ tokens: { accessToken: 'old', refreshToken: 'refresh', expiresAt: 0, deviceId: 'device' }, request: async () => ({ status: 503, text: '{"error":"down"}' }) });
  await outage.client.restore();
  const seen: string[] = [], stop2 = outage.client.watch('host', undefined, () => {}, s => seen.push(s));
  try {
    await tick();
    assert.match(seen.at(-1)!, /暂时不可用（503）/);
    assert.equal((outage.client as any).gates.check('host').fatal, undefined, 'a 503 from the auth service does not park the host');
  } finally { stop2(); }
});

test('subscription reset drops interactions that ended while disconnected; pending ones are re-sent', () => {
  let state = reduceFrame(emptyConversation(), { type: 'interaction', interaction_id: 'old', status: 'pending', kind: 'approval' });
  state = reduceFrame(state, { type: 'interaction', reset: true, session_id: 's' });
  assert.equal(state.interactions.length, 0);
  state = reduceFrame(state, { type: 'interaction', interaction_id: 'new', status: 'pending', kind: 'question' });
  assert.deepEqual(state.interactions.map(i => i.interaction_id), ['new']);
});

test('agent, task, notice and turn.updated frames update the conversation', () => {
  let state = reduceFrame(emptyConversation(), { type: 'turns', agent_id: 'main', has_more: false, turns: [{ turn_id: 't', ordinal: 1, status: 'running', items: [] }] });
  state = reduceFrame(state, { type: 'agent', agent_id: 'main', status: 'running', compacting: true, model: 'k2', plan_mode: false, swarm_mode: false, tower_mode: false });
  assert.equal(state.status, 'running'); assert.equal(state.compacting, true); assert.equal(state.model, 'k2');
  state = reduceFrame(state, { type: 'task.list', agent_id: 'main', tasks: [{ task_id: 'a', kind: 'shell', status: 'running', detached: true }] });
  state = reduceFrame(state, { type: 'task', session_id: 's', agent_id: 'main', event_created_at: 'x', task_id: 'b', kind: 'subagent', status: 'running', detached: false });
  assert.deepEqual(state.tasks!.map(t => t.task_id), ['a', 'b']);
  state = reduceFrame(state, { type: 'task', task_id: 'a', kind: 'shell', status: 'ended', outcome: 'completed', detached: true });
  assert.deepEqual(state.tasks!.map(t => t.task_id), ['b']);
  state = reduceFrame(state, { type: 'notice', level: 'warning', title: '压缩未完成', code: 'compaction.cancelled' });
  assert.deepEqual(state.notice, { level: 'warning', title: '压缩未完成', code: 'compaction.cancelled' });
  state = reduceFrame(state, { type: 'turn.updated', turn_id: 't', retry: { attempt: 1, next_attempt: 2, max_attempts: 3, delay_ms: 500, error: { name: 'E', message: 'busy' } } });
  assert.equal(state.turns[0].retry.attempt, 1);
  state = reduceFrame(state, { type: 'turn.updated', turn_id: 't', step: { index: 1, outcome: 'completed' } });
  assert.equal(state.turns[0].retry, undefined, 'an absent retry clears it');
  assert.equal(state.turns[0].steps[0].outcome, 'completed');
});

const kimi28 = { info: { title: 'Kimi Code Server API', version: '2.8.1' }, paths: {
  '/api/v1/sessions/{session_id}:archive': { post: { operationId: 'runSessionArchiveAction' } },
  '/api/v1/sessions/{session_id}/{tail}': { post: { operationId: 'fsAction', description: 'Supported actions: git_status, diff' } },
  '/api/v1/sessions/{session_id}/prompts': { post: {} },
} };
function restFixture(schema: any, handle: (url: string, body: any) => any) {
  const calls: { url: string; body: any }[] = [];
  const io: Runtime = {
    uuid: () => 'id', load: async () => ({ accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 3600000, deviceId: 'device' }), save: async () => {}, socket: () => { throw new Error('unused'); },
    request: async (url, options) => {
      if (url.endsWith('/openapi.json')) return { status: 200, text: JSON.stringify(schema) };
      const body = options?.body ? JSON.parse(options.body) : undefined; calls.push({ url, body });
      const result = handle(url, body);
      return { status: 200, text: JSON.stringify(result && 'code' in result ? result : { code: 0, data: result ?? {} }) };
    },
  };
  return { client: new KimiClient(io), calls };
}

test('Kimi 2.8 undo, compact and file actions are recognised although its OpenAPI omits them', () => {
  assert.deepEqual([...kimiSessionActions(kimi28)].sort(), ['archive', 'compact', 'fork', 'undo']);
  assert.deepEqual([...kimiSessionActions({ ...kimi28, info: { ...kimi28.info, version: '2.7.3' } })], ['archive', 'fork']);
  assert.deepEqual([...kimiSessionActions({ paths: { '/api/v1/sessions/{session_id}:undo': { post: {} } } })], ['undo']);
  assert.deepEqual([...kimiSessionActions({ ...kimi28, info: { ...kimi28.info, version: '3.0.0' } })], ['archive']);
});

test('Kimi rewind checks only the current tail and can target a much older opener by ID', async () => {
  const last = { turn_id: 't250', status: 'running' };
  const { client, calls } = restFixture(kimi28, url => {
    if (url.endsWith('/agents/main/turns?page_size=1')) return { turns: [last], has_more: true };
    if (url.endsWith(':undo')) return { removed_turn_ids: ['t1', 't250'] };
  });
  await client.restore();
  const rewind = (tail: string) => client.revert('host', 'session', 't1', tail);
  await assert.rejects(rewind('t250'), /停止/);
  last.status = 'ended';
  await assert.rejects(rewind('t249'), /已变化/);
  await rewind('t250');
  assert.deepEqual(calls.filter(c => c.url.endsWith('/sessions/session:undo')).map(c => c.body),
    [{ turn_id: 't1', agent_id: 'main' }]);
});

test('rollback undoes the earliest of the last N user turns and maps busy errors', async () => {
  const turns = [
    { turn_id: 't1', ordinal: 1, kind: 'agent', status: 'ended', items: [{ item_id: 'u1', type: 'user_message', origin: { kind: 'user' } }] },
    { turn_id: 'sys', ordinal: 2, kind: 'system', status: 'ended', items: [{ item_id: 's', type: 'system' }] },
    { turn_id: 't2', ordinal: 3, kind: 'agent', status: 'ended', items: [{ item_id: 'u2', type: 'user_message', origin: { kind: 'skill', name: 'x' } }] },
    { turn_id: 'cron', ordinal: 4, kind: 'agent', status: 'ended', items: [{ item_id: 'c', type: 'user_message', origin: { kind: 'cron' } }] },
    { turn_id: 't3', ordinal: 5, kind: 'agent', status: 'ended', items: [{ item_id: 'u3', type: 'user_message' }] },
  ];
  let busy = false;
  const { client, calls } = restFixture(kimi28, url => {
    if (url.includes('/agents/main/turns')) return { turns, has_more: false };
    if (url.endsWith(':undo')) return busy ? { code: 40901, msg: 'agent busy', data: null } : { removed_turn_ids: ['t2', 'cron', 't3'] };
  });
  await client.restore();
  await client.rollback('host', 'sess', 2);
  const undo = calls.find(c => c.url.endsWith('/sessions/sess:undo'))!;
  assert.deepEqual(undo.body, { turn_id: 't2', agent_id: 'main' });
  busy = true;
  await assert.rejects(client.rollback('host', 'sess', 1), /请先停止当前任务/);
  await assert.rejects(client.rollback('host', 'sess', 9), /没有可回退/);
  const caps = await client.capabilities('host', 'sess');
  assert.equal(caps.rollback, true); assert.equal(caps.compact, true); assert.equal(caps.workspaceDiff, true);
});

test('compact posts the optional instruction to :compact', async () => {
  const { client, calls } = restFixture(kimi28, () => ({}));
  await client.restore();
  await client.compact('host', 'sess', '  保留接口约定  ');
  await client.compact('host', 'sess');
  assert.deepEqual(calls.map(c => [c.url.split('/devices/host')[1], c.body]), [['/api/v1/sessions/sess:compact', { instruction: '保留接口约定' }], ['/api/v1/sessions/sess:compact', {}]]);
});

test('workspace diff joins fs:diff of every changed path from fs:git_status', async () => {
  const { client, calls } = restFixture(kimi28, (url, body) => {
    if (url.endsWith('/fs:git_status')) return { branch: 'main', ahead: 0, behind: 0, additions: 2, deletions: 1, pullRequest: null, entries: { 'b.ts': 'modified', 'a.ts': 'untracked', 'skip.log': 'ignored', 'same.ts': 'clean' } };
    if (url.endsWith('/fs:diff')) return { path: body.path, truncated: false, diff: `diff --git a/${body.path} b/${body.path}\n+line` };
  });
  await client.restore();
  const result = await client.workspaceDiff('host', '/repo', 'sess');
  assert.deepEqual(calls[0].body, { root: '/repo', include_pull_request: false });
  assert.deepEqual(calls.slice(1).map(c => c.body.path).sort(), ['a.ts', 'b.ts']);
  assert.equal(result.diff, 'diff --git a/a.ts b/a.ts\n+line\ndiff --git a/b.ts b/b.ts\n+line\n');
  await assert.rejects(client.workspaceDiff('host', '/repo'), /没有可用的 Kimi 会话/);
});

test('MCP status merges server config, login state and tools loaded in the session', async () => {
  assert.deepEqual(kimiMcpRows(
    [{ name: 'tavily', config: { transport: 'http' } }, { name: 'plugin-kimi-cu:mac', config: { enabled: true } }, { name: 'off', config: { enabled: false } }, { name: 'gh', config: {} }, { name: 'lazy', config: { deferred: true } }],
    [{ name: 'gh', auth_status: 'oauth-required' }],
    [{ name: 'a', source: 'mcp', mcp_server_id: 'tavily', active: true }, { name: 'b', source: 'mcp', mcp_server_id: 'tavily' }, { name: 'c', source: 'mcp', mcp_server_id: 'plugin-kimi-cu_mac' }, { name: 'd', source: 'builtin' }, { name: 'e', source: 'mcp', mcp_server_id: 'tavily', active: false }],
  ), [{ name: 'tavily', status: '已连接', tools: 2 }, { name: 'plugin-kimi-cu:mac', status: '已连接', tools: 1 }, { name: 'off', status: '已停用', tools: 0 }, { name: 'gh', status: '需要登录', tools: 0 }, { name: 'lazy', status: '按需加载', tools: 0 }]);
  const { client, calls } = restFixture(kimi28, url => url.endsWith('/mcp/servers') ? { code: 0, data: [{ name: 'x', config: {} }] } : url.includes('/tools') ? { code: 40401, msg: 'no session', data: null } : { code: 0, data: [] });
  await client.restore();
  assert.deepEqual(await client.mcpStatus('host', 's 1'), [{ name: 'x', status: '已配置', tools: 0 }]);
  assert.ok(calls.some(c => c.url.endsWith('/api/v1/tools?session_id=s%201')));
});

test('a Kimi fs dispatcher alone does not grant diff or file listing', async () => {
  const { client } = restFixture({ paths: {
    '/api/v1/sessions/{session_id}/{tail}': { post: { operationId: 'fsAction', description: 'Supported actions: read, list' } },
  } }, () => ({}));
  await client.restore();
  const caps = await client.capabilities('host', 'sess');
  assert.equal(caps.workspaceFiles, false);
  assert.equal(caps.workspaceDiff, false);
  await assert.rejects(client.workspaceDiff('host', '/repo', 'sess'), /没有提供工作区改动/);
});

test('Kimi reconnects when pings continue but the subscribed session snapshot never arrives', async t => {
  const { client, sockets } = socketFixture();
  await client.restore();
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  const states: string[] = [];
  t.after(client.watch('host','chat',()=>{},s=>states.push(s)));
  await tick();
  const socket = sockets[0];
  socket.open();
  socket.message({ type:'response', request_id:socket.sent[0].request_id, code:0 });
  for (let n = 0; n < 6; n++) {
    socket.message({ type:'ping' });
    t.mock.timers.tick(5000);
  }
  assert.equal(socket.closed, 1);
  assert.ok(states.at(-1)?.includes('重连'));
});

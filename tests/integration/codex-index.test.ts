import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { CodexClient, codexSession } from '@agento/core/codex';
import { AgentHub, sessionMetadata, type HubAdapter } from '@agento/core/hub';

const device = { device_id: 'paired', alias: 'Fixture', status: 'online', pairing: 'paired' as const };
const thread = (id: string, extra: object = {}) => ({
  id,
  cwd: '/demo',
  updatedAt: 1700000000,
  preview: '',
  sessionId: 'shared-tree',
  ...extra,
});

function fixture(rpc: (method: string, params: any) => Promise<any>) {
  const listeners = new Set<(m: any) => void>();
  const stream = {
    rpc,
    isClosed: false,
    subscribe(fn: (m: any) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    subscribeClose: () => () => {},
  } as any;
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  client.useOnDemandThreads();
  const adapter: HubAdapter = {
    authorized: true,
    restore: async () => true,
    devices: async () => ({ devices: [device] }),
    sessions: client.sessions.bind(client),
    inspectPlaceholder: client.inspectPlaceholder.bind(client),
  };
  const hub = new AgentHub({ codex: adapter }, () => {});
  client.onTitle = (host, id, title) => {
    const key = JSON.stringify(['codex', host, id]);
    if (hub.findSession(key)) hub.setTitle(key, title);
  };
  return {
    client,
    hub,
    stream,
    emit: (method: string, params: object) => {
      for (const fn of listeners) fn({ method, params });
    },
  };
}

test('external Codex auto-naming keeps the original id and ignores ephemeral and attached threads on all paths', async (t) => {
  const helpers = [
    thread('helper', { ephemeral: true }),
    thread('internal', { ephemeral: true, name: 'has name', preview: 'has prompt' }),
    thread('attached', { attachedToThreadId: 'root' }),
    thread('child', { parentThreadId: 'root' }),
    thread('guard', { source: { subAgent: { other: 'guardian' } } }),
    thread('review', { source: { subAgent: 'review' } }),
    thread('old', { source: { subagent: { thread_spawn: { parent_thread_id: 'root' } } } }),
  ];
  let data: any[] = [];
  const f = fixture(async (method) => {
    assert.equal(method, 'thread/list');
    return { data };
  });
  const { client, hub, emit } = f;
  await hub.restore();
  await hub.refresh();
  const d = hub.snapshot().devices[0];
  const stop = client.watch(
    d.remoteId,
    undefined,
    (frame) => hub.observeSession(d.id, frame),
    () => {},
  );
  t.after(stop);
  await tick();
  const start = (value: any) => emit('thread/started', { thread: value });
  const root = thread('root', { ephemeral: false });
  start(root);
  const original = hub.snapshot().sessions[0];
  assert.equal(original.title, 'Codex 会话');
  for (const value of helpers) start(value);
  emit('thread/name/updated', { threadId: 'root', threadName: '自动标题' });
  start(root);
  assert.deepEqual(
    hub.snapshot().sessions.map((r) => [r.id, r.title]),
    [[original.id, '自动标题']],
  );
  emit('thread/name/updated', { threadId: 'fork', threadName: '自动标题' });
  const fork = thread('fork', { forkedFromId: root.id });
  start(fork);
  data = [root, ...helpers, fork];
  await hub.refresh();
  assert.deepEqual(
    hub
      .snapshot()
      .sessions.map((s) => s.remoteId)
      .sort(),
    ['fork', 'root'],
  );
  assert.deepEqual(
    hub.snapshot().sessions.map((s) => s.title),
    ['自动标题', '自动标题'],
  );
  assert.deepEqual(
    (await client.archivePage('paired')).items.map((s: { id: string }) => s.id),
    ['root', 'fork'],
  );
  emit('thread/closed', { threadId: 'root' });
  assert.equal(hub.session(original.id).title, '自动标题');
});

test('a delayed first list cannot roll back a live title or merge unrelated threads with the same cwd', async () => {
  let finish!: (page: object) => void;
  const waiting = new Promise<object>((resolve) => {
    finish = resolve;
  });
  const { hub, emit } = fixture(async () => waiting);
  await hub.restore();
  const update = hub.refresh();
  await tick();
  const d = hub.snapshot().devices[0];
  hub.upsert(d, codexSession(thread('real')));
  emit('thread/name/updated', { threadId: 'real', threadName: 'Current name' });
  finish({ data: [thread('real', { name: 'Stale name' }), thread('another')] });
  await update;
  assert.deepEqual(
    hub
      .snapshot()
      .sessions.map((s) => s.title)
      .sort(),
    ['Codex 会话', 'Current name'],
  );
});

test('repair checks original ids beyond the first page, preserving offline, timed-out and renamed conversations', async () => {
  const checked: string[] = [];
  const { hub } = fixture(async (method, params) => {
    if (method === 'thread/list')
      return { data: [thread('new', { name: 'new', updatedAt: 1800000000 })], nextCursor: 'older' };
    assert.equal(method, 'thread/read');
    assert.equal(params.includeTurns, false);
    const id = params.threadId;
    checked.push(id);
    if (id === 'missing') throw Object.assign(Error('thread not loaded: ' + id), { code: -32600 });
    if (id === 'timeout') throw Error('timeout');
    if (id === 'offline') throw Object.assign(Error('thread not loaded: other'), { code: -32600 });
    if (id === 'stale') return { thread: thread('wrong', { ephemeral: true }) };
    if (id === 'kept') return { thread: thread(id, { name: 'recovered' }) };
    return { thread: thread(id, { ephemeral: id === 'temp' }) };
  });
  const d = {
    provider: 'codex' as const,
    id: '["codex","paired"]',
    remoteId: 'paired',
    name: 'Fixture',
    access: 'ready' as const,
    status: 'online',
    loading: false,
  };
  const ids = ['temp', 'missing', 'timeout', 'offline', 'stale', 'kept', 'blank', 'named', 'prompt'];
  hub.seed({
    devices: [d],
    sessions: ids.map((id) =>
      sessionMetadata(
        d,
        codexSession(
          thread(id, id === 'named' ? { name: 'real' } : id === 'prompt' ? { preview: 'request' } : {}),
        ),
      ),
    ),
  });
  await hub.restore();
  await hub.refresh();
  await tick();
  const snapshot = hub.snapshot();
  assert.deepEqual(checked, ids.slice(0, -2));
  assert.deepEqual(snapshot.sessions.map((s) => s.remoteId).sort(), [
    'blank',
    'kept',
    'named',
    'new',
    'offline',
    'prompt',
    'stale',
    'timeout',
  ]);
  assert.equal(snapshot.sessions.find((s) => s.remoteId === 'kept')?.title, 'recovered');
  assert.equal(snapshot.hasMore, true);
  assert.ok(!hub.cacheIndex(snapshot).sessions.some((s) => ['temp', 'missing'].includes(s.remoteId)));
});

test('an old metadata check cannot remove a newer live row or act after a disconnect', async () => {
  for (const disconnect of [true, false]) {
    let finish!: (page: object) => void;
    const response = new Promise<object>((resolve) => {
      finish = resolve;
    });
    const { hub } = fixture(async (method) =>
      method === 'thread/list' ? { data: [thread('other')] } : response,
    );
    const d = {
      provider: 'codex' as const,
      id: '["codex","paired"]',
      remoteId: 'paired',
      name: 'Fixture',
      access: 'ready' as const,
      status: 'online',
      loading: false,
    };
    const row = sessionMetadata(d, codexSession(thread('pending')));
    hub.seed({ devices: [d], sessions: [row] });
    await hub.restore();
    await hub.refresh();
    assert.ok(hub.findSession(row.id));
    if (disconnect) hub.deviceLink(d.id, false);
    else hub.setTitle(row.id, 'New name');
    finish({ thread: thread('pending', { ephemeral: true }) });
    await tick();
    assert.equal(hub.session(row.id).title, disconnect ? 'Codex 会话' : 'New name');
  }
});

test('four Codex rollout segments across pages cannot undo the live thread or overwrite its path', async () => {
  const current=thread('ongoing',{name:'latest',path:'/new',updatedAt:50,status:{type:'notLoaded'}});
  const old=[1,2,3].map(n=>thread('ongoing',{name:'stopped',updatedAt:n,path:'/old'}));
  const {client,stream}=fixture(async(method,request)=>{
    assert.equal(method,'thread/list');
    return request.cursor ? {data:[old[2],thread('other')]} : {data:[old[0],current,old[1]],nextCursor:'more'};
  });
  stream.codexHome='/home';
  const paths:string[]=[];
  (client as any).local.activity={read:async(_:string,t:any)=>{paths.push(t.path);return {turn:'active',offset:1}}};
  const page=await client.sessions('localhost');
  assert.deepEqual(page.items.map(x=>[x.title,x.activity]),[['latest','turn']]);
  assert.deepEqual((await client.sessions('localhost','more')).items.map(x=>x.id),['other']);
  assert.deepEqual(paths,['/new']);
});

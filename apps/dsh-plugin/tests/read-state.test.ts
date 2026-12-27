import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentReading } from '../src/read-state.mjs';
import { History, sessionId } from '../src/history.mjs';
import { SessionSource } from '../src/host.mjs';
import { AgentHub, type HubAdapter } from '@agento/core/hub';
import { BackgroundConnections } from '@agento/core/background-connections';
import type { ChatAgent } from '@agento/core/agent';

const adapter: HubAdapter = {
  restore: async () => true,
  devices: async () => ({
    devices: [{ device_id: 'one', alias: 'Mac', status: 'online', pairing: 'paired' }],
  }),
  sessions: async () => ({
    items: [
      { id: 'a', title: 'A', updated_at: '2026-01-01' },
      { id: 'b', title: 'B', updated_at: '2026-01-02' },
    ],
    has_more: false,
  }),
};
const ended = (turn_id: string, outcome = 'completed') => ({
  type: 'turn.ended',
  agent_id: 'main',
  turn: { turn_id, outcome },
});
test('only new main completions light the native dot, receipts never reorder or reopen a session', async () => {
  const s = new SessionSource({ emit() {} });
  const hub = new AgentHub({ codex: adapter }, (snap) => s.updateIndex(snap));
  await hub.restore();
  await hub.refresh();
  const [b, a] = hub.snapshot().sessions;
  const id = sessionId(a.id),
    reading = s.reading;
  const calls: any[] = [];
  s.call = async (method: string, params: any) => {
    calls.push([method, params]);
    hub.setRead(params.key, params.read, !params.read);
  };
  const native = () => assert.fail('no native write for imported id');
  for (const frame of [
    ended('stop', 'interrupted'),
    { ...ended('child'), agent_id: 'agent-1' },
    { ...ended('old'), history_replay: true },
    { type: 'turns', turns: [ended('old').turn] },
  ])
    hub.observeReading(a.id, frame);
  assert.equal(reading.records.size, 0);
  hub.observeReading(a.id, ended('a1'));
  const initial = reading.records.get(id);
  assert.equal(initial.completedTurn, 1);
  assert.equal(initial.readTurn, 0);
  hub.observeReading(a.id, ended('a2'));
  assert.equal(reading.records.get(id).completedTurn, 2);
  await reading.mark(native, id, { type: 'acknowledge', throughTurn: 1 });
  assert.equal(calls.length, 0);
  await reading.mark(native, id, { type: 'acknowledge', throughTurn: 2 });
  assert.equal(reading.records.get(id).readTurn, 2);
  hub.observeReading(a.id, ended('a2'));
  assert.equal(hub.session(a.id).unread, false);
  await reading.mark(native, id, { type: 'unread' });
  assert.equal(reading.records.get(id).manualUnread, true);
  await reading.mark(native, id, { type: 'acknowledge', throughTurn: 2 });
  assert.equal(calls.length, 2);
  await reading.mark(native, id, { type: 'read', throughTurn: 2 });
  assert.equal(reading.records.get(id).manualUnread, false);
  assert.deepEqual(
    calls.map(([m, p]) => [m, p.key, p.read, p.readVersion]),
    [
      ['readState', a.id, true, 2],
      ['readState', a.id, false, 3],
      ['readState', a.id, true, 4],
    ],
  );
  hub.observeReading(a.id, ended('a3', 'failed'));
  assert.equal(reading.records.get(id).failed, true);
  hub.observeReading(a.id, { type: 'read_state', unread: false });
  assert.equal(reading.records.get(id).failed, false);
  assert.deepEqual(
    hub.snapshot().sessions.map((t) => t.id),
    [b.id, a.id],
  );
  assert.equal(s.rows.get(id).summary.updatedAt, Date.parse(a.updatedAt));
  assert.equal(s.threads.size, 0);
  hub.remove(a.id);
  assert.equal(reading.records.has(id), false);
});

test('DSH native and imported streams share a baseline and cancel without additional subscribers', async () => {
  const r = new AgentReading({}),
    id = 'agent-connect-test',
    abort = new AbortController();
  const native = { sessionId: 'native', completedTurn: 7 };
  let closed = false;
  async function* follow(signal: AbortSignal) {
    try {
      yield { type: 'baseline', items: [native, { sessionId: id, completedTurn: 42 }] };
      yield { type: 'changed', state: { ...native, completedTurn: 8 } };
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve));
    } finally {
      closed = true;
    }
  }
  r.update(
    id,
    { unread: true, completionId: 'done' },
    {
      conversation: { turns: [{ turn_id: 'previous' }, { turn_id: 'done' }] },
      numbers: new Map([
        ['previous', 1000000],
        ['done', 1000001],
      ]),
    },
  );
  const stream = r.follow(follow, abort.signal);
  const next = async () => {
    const event = await stream.next();
    assert.equal(event.done, false);
    return event.value;
  };
  const base = await next();
  assert.ok(base.items);
  assert.deepEqual(
    base.items.map((i: any) => i.completedTurn),
    [7, 1000001],
  );
  assert.equal((await next()).state.completedTurn, 8);
  r.update(id, { unread: false });
  assert.equal((await next()).state.readTurn, 1000001);
  const pending = stream.next();
  abort.abort();
  assert.equal((await pending).done, true);
  assert.equal(r.listeners.size, 0);
  assert.equal(closed, true);
  assert.deepEqual(await r.mark((...args: any[]) => args, 'native', { type: 'unread' }), [
    'native',
    { type: 'unread' },
  ]);
});

test('a slow device list cannot clear a newer completion or resurrect an acknowledged dot', async () => {
  let finish!: (v: any) => void;
  const f = { ...adapter };
  const hub = new AgentHub({ kimi: f }, () => {});
  await hub.restore();
  await hub.refresh();
  const [row] = hub.snapshot().sessions;
  f.sessions = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  for (const read of [false, true]) {
    const job = hub.loadDevice(row.deviceId);
    if (!read) hub.observeReading(row.id, ended('new'));
    else hub.setRead(row.id, true);
    finish({
      items: [{ id: row.remoteId, title: 'new title', updated_at: row.updatedAt, unread: read }],
      has_more: false,
    });
    await job;
    assert.equal(hub.session(row.id).unread, !read);
    assert.equal(hub.session(row.id).title, 'new title');
  }
});

test('background reconnect leaves an active Codex thread writable and preserves unread state', async () => {
  let status!: (v: string) => void,
    watch = 0,
    closed = 0;
  const s = new SessionSource({ emit() {} });
  const client = {
    watch(_d: string, id: any, _fn: any, notify: any) {
      assert.equal(id, undefined);
      watch++;
      status = notify;
      return () => closed++;
    },
  } as unknown as ChatAgent;
  const background = new BackgroundConnections(
    () => client,
    () => {},
    undefined,
    () => { void hub.refresh(); },
  );
  const hub = new AgentHub({ codex: adapter }, (snapshot) => {
    s.updateIndex(snapshot);
    background.reconcile(snapshot.devices);
  });
  await hub.restore();
  await hub.refresh();
  const row = hub.snapshot().sessions[0];
  const id = sessionId(row.id);
  hub.observeReading(row.id, ended('finished'));
  hub.activity(row.id, true);
  status('已连接');
  status('连接中断，自动重连');
  status('正在重连');
  assert.equal(s.rows.get(id).summary.projections.values.agentConnectOrigin.online, true);
  assert.equal(s.rows.get(id).summary.running, true);
  assert.equal(hub.online(row.deviceId), true);
  const sent: string[] = [];
  s.call = async (name: string, params: any) => { if (name === 'send') sent.push(params.text); };
  const prompt = { sessionId: id, requestId: 'keep-writing', content: [{ type: 'text', text: 'continue' }] };
  await s.write('prompt', prompt);
  assert.deepEqual(sent, []); // queued until the current turn ends
  hub.activity(row.id, false);
  await new Promise(resolve => setImmediate(resolve));
  await s.write('prompt', prompt);
  assert.deepEqual(sent, ['continue']);
  assert.equal(s.reading.records.get(id).readTurn, 0);
  assert.equal(watch, 1);
  assert.equal(closed, 0);
  status('已连接');
  assert.equal(s.rows.get(id).summary.projections.values.agentConnectOrigin.online, true);
  assert.equal(hub.session(row.id).unread, true);
  background.closeAll();
});

test('Kimi hides an old unread success while running or pending without sending a read receipt', async () => {
  const s = new SessionSource({ emit() {} });
  const hub = new AgentHub({ kimi: adapter }, snap => s.updateIndex(snap));
  await hub.restore();
  await hub.refresh();
  const row = hub.snapshot().sessions[0];
  const id = sessionId(row.id);
  const state = () => s.reading.records.get(id);
  const unread = () => state().completedTurn > state().readTurn;
  s.call = async () => assert.fail('unexpected read receipt');
  hub.observeReading(row.id, ended('one'));
  assert.equal(unread(), true);
  hub.activity(row.id, true);
  assert.equal(unread(), false);
  await s.reading.mark(assert.fail, id, { type: 'acknowledge', throughTurn: state().completedTurn });
  assert.equal(hub.session(row.id).unread, true);
  hub.activity(row.id, false, true, 'approval');
  assert.equal(unread(), false);
  hub.observeReading(row.id, ended('two'));
  hub.activity(row.id, false, false);
  assert.equal(unread(), true);
});

test('slow Kimi list and partial metadata cannot finish a new live turn', async () => {
  let finish!: (page: any) => void;
  const f = { ...adapter };
  const hub = new AgentHub({ kimi: f }, () => {});
  await hub.restore();
  await hub.refresh();
  const [row] = hub.snapshot().sessions;
  const item = { id: row.remoteId, title: 'renamed', updated_at: row.updatedAt };
  f.sessions = () => new Promise(resolve => { finish = resolve; });
  const pending = hub.loadDevice(row.deviceId);
  hub.activity(row.id, true);
  finish({items: [{...item, activity:'idle'}], has_more:false});
  await pending;
  hub.observeSession(row.deviceId, {type:'session',session:item});
  assert.equal(hub.session(row.id).isRunning, true);
  assert.ok(!hub.session(row.id).unread);
  hub.observeSession(row.deviceId, {type:'session',session:{...item,activity:'idle'}});
  assert.equal(hub.session(row.id).unread, true);
});

test('forwarded read acknowledgements survive refresh, same-turn replay, and a stale list racing a later reply', async () => {
  const d = { device_id: 'pair', host_name: 'codex-local', alias: 'A', status: 'online', browseOnly: true };
  const message = { id:'s', title:'First', updated_at:'2026-01-01', activity:'idle',
    unread:true, forwardedRead:{version:1, unread:true, completion:'one'} };
  const relay:HubAdapter = { ...adapter,devices:async()=>({devices:[d]}),
    sessions:async()=>({items:[structuredClone(message)],has_more:false}) };
  const hub = new AgentHub({ relay }, () => {});
  await hub.restore();
  await hub.refresh();
  const [row] = hub.snapshot().sessions;
  const current = () => hub.session(row.id);
  assert.equal(row.unread, true);
  hub.setRead(row.id,true);
  message.title='Updated';
  await hub.loadDevice(row.deviceId);
  hub.observeReading(row.id, ended('one'));
  assert.equal(current().unread,false);
  assert.equal(current().title,'Updated');
  const version=current().readVersion;
  let release!:()=>void;
  const list=relay.sessions;
  relay.sessions=async()=>{await new Promise<void>(resolve=>{release=resolve});return list('pair');};
  const slow = hub.loadDevice(row.deviceId);
  const announce = (version:number, unread:boolean, manual=false) => hub.observeReading(row.id,{
    type:'read_state',unread,forwardedRead:{version,unread,completion:'two',manual},
  });
  announce(2,true);
  release();
  await slow;
  assert.notEqual(current().readVersion,version);
  assert.equal(current().forwardedRead?.version,2);
  assert.equal(current().unread,true);
  announce(3,false);
  hub.observeReading(row.id,ended('two'));
  assert.equal(current().unread,false);
  announce(4,true,true);
  assert.equal(current().manualUnread,true);
  hub.setRead(row.id,true);
  announce(4,true,true);
  assert.equal(current().unread,false);
});

test('a repeated old history patch cannot roll a forwarded completion back to an acknowledged turn', async () => {
  const id = 'agent-connect-peer';
  const calls: any[] = [];
  const row = { id: 'remote', provider: 'relay', unread: true, completionId: 'next', readVersion: 8 };
  const reading = new AgentReading({
    rows: new Map([[id, { row }]]),
    call: async (_name: string, p: any) => calls.push(p),
  });
  const history = { conversation: { turns: [{ turn_id: 'old' }] }, numbers: new Map([['old', 12]]) };
  reading.update(id, row, history);
  assert.equal(reading.records.get(id).completedTurn, 13);
  // Reconnected reader replays the old tail before the next delta arrives.
  reading.update(id, row, history);
  await reading.mark(assert.fail, id, { type: 'acknowledge', throughTurn: 12 });
  assert.deepEqual(calls, []);
  history.conversation.turns.push({ turn_id: 'next' });
  history.numbers.set('next', 13);
  reading.update(id, row, history);
  await reading.mark(assert.fail, id, { type: 'acknowledge', throughTurn: 13 });
  assert.deepEqual(calls, [{ key: 'remote', read: true, readVersion: 8, acknowledge: true }]);
});

for (const trigger of ['list', 'read_state', 'manual', 'background', 'relay'] as const) {
  test('a paginated conversation can clear a ' + trigger + ' reminder after an older completion was read', async () => {
    const source = new SessionSource({ emit() {} });
    const provider = trigger === 'relay' ? 'relay' : 'codex';
    const hub = new AgentHub({ [provider]: adapter }, snap => source.updateIndex(snap));
    await hub.restore();
    await hub.refresh();
    const [row] = hub.snapshot().sessions;
    const id = sessionId(row.id);
    const current = () => hub.session(row.id);
    const forwarded = (version: number, unread: boolean) => hub.observeReading(row.id, {
      type: 'read_state', unread, forwardedRead: { version, unread, completion: 'prior' },
    });
    hub.observeReading(row.id, ended('prior'));
    if (trigger === 'relay') forwarded(1, false);
    else hub.setRead(row.id, true);
    switch (trigger) {
      case 'list':
        hub.upsert(hub.device(row.deviceId), { id: row.remoteId, title: 'B', updated_at: row.updatedAt, unread: true });
        break;
      case 'background':
        hub.activity(row.id, true);
        hub.upsert(hub.device(row.deviceId), { id: row.remoteId, title: 'B', updated_at: row.updatedAt, activity: 'idle' });
        break;
      case 'read_state': hub.observeReading(row.id, { type: 'read_state', unread: true }); break;
      case 'manual': hub.setRead(row.id, false, true); break;
      case 'relay': forwarded(2, true); break;
    }
    const history = new History(current());
    const turns = Array.from({ length: 6 }, (_, ordinal) => ({
      turn_id: 'turn-' + ordinal, ordinal, status: 'ended',
      items: [{ item_id: 'reply-' + ordinal, type: 'assistant_message', text: 'reply' }],
    }));
    history.update({ received: true, patch: { reset: { turns, hasMore: true, agentId: 'main', interactions: [] } } });
    const throughTurn = history.numbers.get('turn-5');
    assert.equal(throughTurn, 1000005);
    const reading = source.reading;
    reading.update(id, current(), history);
    assert.equal(reading.records.get(id).completedTurn, throughTurn);
    source.call = async (_: string, p: any) => {
      assert.equal(p.readVersion, current().readVersion);
      hub.setRead(p.key, p.read);
    };
    await reading.mark(assert.fail, id, { type: trigger === 'manual' ? 'read' : 'acknowledge', throughTurn });
    assert.equal(current().unread, false);
    hub.observeReading(row.id, ended('prior'));
    assert.equal(current().unread, false);
    hub.observeReading(row.id, ended('new'));
    reading.update(id, current(), history);
    await reading.mark(assert.fail, id, { type: 'acknowledge', throughTurn });
    assert.equal(current().unread, true, 'old transcript must not acknowledge a new completion');
  });
}

test('an upgraded manual reminder uses the loaded page even when the body was cached before receipt', async t => {
  const row = { id: 'legacy', deviceId: 'mac', provider: 'kimi', title: 'Chat', updatedAt: '2026-01-02',
    unread: true, manualUnread: true, completionId: 'missing-on-this-page', readVersion: 15 };
  const id = sessionId(row.id);
  const snapshot = { devices: [{ id: 'mac', access: 'ready', status: 'online', name: 'Mac' }], sessions: [row] };
  let event!: (name: string, data: any) => void;
  const calls: unknown[] = [];
  const source = new SessionSource({ emit() {} }, ((notify: typeof event) => {
    event = notify;
    return { call: async (name: string, data: unknown) => {
      if (name === 'index') return snapshot;
      if (name === 'readState') calls.push(data);
    }, close() {} };
  }) as any);
  t.after(() => source.close());
  await source.start();
  const lease = source.acquire(id);
  await lease.thread.watch;
  const turns = [{ turn_id: 'visible', ordinal: 0, status: 'ended',
    items: [{ item_id: 'reply', type: 'assistant_message', text: 'reply' }] }];
  event('dshChat', { key: row.id, received: false, patch: { reset: { turns, hasMore: true, interactions: [] } } });
  event('dshChat', { key: row.id, received: true, live: true });
  const throughTurn = lease.thread.history.numbers.get('visible');
  assert.equal(throughTurn, 1000000);
  assert.equal(source.reading.records.get(id).completedTurn, throughTurn);
  await source.reading.mark(assert.fail, id, { type: 'read', throughTurn });
  assert.deepEqual(calls, [{ key: row.id, read: true, readVersion: 15 }]);
  lease.done();
});

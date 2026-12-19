import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentHub, type HubAdapter, type HubSnapshot } from '@agento/core/hub';
import type { Session } from '@agento/core/kimi';
import { codexSession } from '@agento/core/codex';
const session = (id: string, updated: string): Session => ({ id, title: id, updated_at: updated });
function adapter(overrides: Partial<HubAdapter> = {}): HubAdapter {
  return { restore: async () => true, authorized: true, devices: async () => ({ devices: [{ device_id: 'same-device', alias: 'Mac', status: 'online', pairing: 'paired' }] }), sessions: async () => ({ items: [session('same-session', '2026-11-27T01:00:00Z')], has_more: false }), ...overrides };
}
test('Codex listing recency repairs missed sends without following a later completion or regressing after reconnect', async () => {
  const t = 1780000000;
  const thread = (id: string, recencyAt: number | null, updatedAt: number) =>
    codexSession({ id, updatedAt, recencyAt, status: { type: 'idle' } });
  const hub = new AgentHub({ codex: adapter({ sessions: async () => ({
    items: [thread('old', t, t + 600), thread('new', t + 30, t + 40)], has_more: false,
  }) }) }, () => {});
  await hub.restore(); await hub.refresh();
  const d = hub.snapshot().devices[0];
  const top = () => hub.snapshot().sessions[0].remoteId;
  assert.equal(top(), 'new');
  const sent = hub.upsert(d, thread('old', t + 90, t + 601));
  assert.equal(top(), 'old');
  hub.upsert(d, thread('new', t + 30, t + 999));
  hub.upsert(d, thread('new', null, t + 1000));
  assert.equal(top(), 'old');
  hub.userSent(sent.id, (t + 90) * 1000 + 791);
  await hub.refresh();
  assert.equal(hub.session(sent.id).userMessageAt, new Date((t + 90) * 1000 + 791).toISOString());
});

test('Kimi device-only session events promote a new prompt once and catch up on changed listings', async () => {
  const row = { ...session('first', '2026-11-27T10:00:00Z'), last_prompt: 'old' };
  const hub = new AgentHub({ kimi: adapter({ sessions: async () => ({ items: [row], has_more: false }) }) }, () => {});
  await hub.restore(); await hub.refresh();
  const device = hub.snapshot().devices[0];
  const second = hub.upsert(device, session('second', '2026-11-27T11:00:00Z'));
  const changed = { ...row, updated_at: '2026-11-27T12:00:00Z', last_prompt: 'from another device', activity: 'turn' };
  const event = (s: Session) => hub.observeSession(device.id, { type: 'session', change: 'updated', session: s });
  event(changed);
  const first = hub.snapshot().sessions[0];
  assert.equal(first.remoteId, 'first');
  hub.userSent(second.id, Date.parse('2026-11-27T12:00:01Z'));
  event({ ...changed, updated_at: '2026-11-27T12:00:02Z' });
  event({ ...changed, activity: 'idle', updated_at: '2026-11-27T12:00:03Z' });
  assert.equal(hub.snapshot().sessions[0].id, second.id);
  assert.equal(hub.session(first.id).userMessageAt, first.userMessageAt);
  row.updated_at = '2026-11-27T12:01:00Z';
  row.last_prompt = 'sent while disconnected';
  await hub.loadDevice(device.id);
  assert.equal(hub.session(first.id).userMessageAt, '2026-11-27T12:01:00.000Z');
});

test('a dated user message in a recovered turn advances order, replay time and assistant output never do', async () => {
  const hub = new AgentHub({ kimi: adapter() }, () => {});
  await hub.restore(); await hub.refresh();
  const id = hub.snapshot().sessions[0].id;
  const at = '2026-11-29T01:00:00.000Z';
  const user = { type: 'user_message', item_id: 'u', created_at: at };
  const reply = { type: 'assistant_message', created_at: '2026-11-30T01:00:00Z' };
  hub.observePrompt(id, { type: 'turns', history_replay: true, turns: [{ items: [user, reply] }] });
  const current = hub.session(id);
  assert.equal(current.userMessageAt, at);
  hub.observePrompt(id, { type: 'turn.ended', turn: { items: [user, reply] } });
  hub.observePrompt(id, { type: 'turns', turns: [{ items: [reply], started_at: reply.created_at }] });
  hub.observePrompt(id, { type: 'turn.ended', turn: { items: [{ ...user, created_at: undefined }] } });
  hub.observePrompt(id, { type: 'turns', agent_id: 'child', turns: [{ items: [{ ...user, created_at: reply.created_at }] }] });
  assert.equal(hub.session(id), current);
});

test('rename preserves activity, preview and order through a stale concurrent listing', async () => {
  let release!: () => void;
  let wait = false;
  const hub = new AgentHub({ codex: adapter({ sessions: async () => {
    if (wait) await new Promise<void>(resolve => { release = resolve; });
    return { items: [{ ...session('test', '2026-10-15T01:20:00Z'), activity: 'turn', last_prompt: 'hello' }], has_more: false };
  } }) }, () => {});
  await hub.restore(); await hub.refresh();
  const row = hub.snapshot().sessions[0];
  wait = true;
  const listing = hub.loadDevice(row.deviceId);
  hub.setTitle(row.id, '新标题');
  release(); await listing;
  assert.deepEqual(hub.session(row.id), { ...row, title: '新标题' });
});

test('transient discovery does not erase a verified Codex row, explicit unpairing still removes it', async()=>{
  const device={device_id:'host',alias:'Mac',status:'online',pairing:'paired' as const};
  let n=0, reads=0;
  const a=adapter({
    devices:async()=> {
      n++;
      if(n===1 || n===5) return {devices:[device]};
      if(n<=3) return {devices:[],unavailable:[device]};
      if(n===4) return {devices:[{...device,pairing:'unknown' as const,checkFailed:true}]};
      return {devices:[{...device,pairing:'unpaired' as const}]};
    },
    sessions:async()=>{reads++;return {items:[session('test','2026-10-11T00:00:00Z')],has_more:false};},
  });
  const hub=new AgentHub({codex:a},()=>{});
  await hub.restore();await hub.refresh();
  const row=hub.snapshot().sessions[0];
  assert.ok(row);
  for(let i=0;i<3;i++){
    await hub.refresh();const state=hub.snapshot();
    assert.deepEqual(state.sessions,[row]);assert.equal(state.devices[0].status,'unknown');
    assert.equal(state.devices[0].access,'unknown');assert.equal(reads,1);
  }
  await hub.refresh();assert.equal(hub.snapshot().devices[0].access,'ready');assert.equal(reads,2);
  await hub.refresh();assert.equal(hub.snapshot().sessions.length,0);
});

test('identical device events do not republish the inbox, but activity and unread changes do', async () => {
  let notifications = 0;
  const hub = new AgentHub({ codex: adapter() }, () => notifications++);
  await hub.restore(); await hub.refresh();
  const device = hub.snapshot().devices[0], row = hub.snapshot().sessions[0];
  notifications = 0;
  for (let i = 0; i < 100; i++) { hub.upsert(device, session(row.remoteId, row.updatedAt)); hub.activity(row.id, false); }
  assert.equal(notifications, 0);
  hub.activity(row.id, true); hub.activity(row.id, true); hub.setRead(row.id, false);
  assert.equal(notifications, 2);
  assert.equal(hub.session(row.id).unread, true);
});
test('duplicate Kimi archive events are idempotent, even with matching fork IDs on another device', async () => {
  let notifications = 0;
  const hub = new AgentHub({ kimi: adapter({
    devices: async () => ({ devices: ['first', 'second'].map(device_id => ({
      device_id, alias: 'Mac', status: 'online', pairing: 'paired' as const,
    })) }),
  }) }, () => notifications++);
  await hub.restore(); await hub.refresh();
  const [first, second] = hub.snapshot().sessions;
  const target = { ...session(first.remoteId, first.updatedAt), archived: true };
  notifications = 0;
  for (const change of ['updated', 'archived', 'archived', 'updated'])
    hub.observeSession(first.deviceId, { type: 'session', change, session: target });
  assert.deepEqual(hub.snapshot().sessions, [second]);
  assert.equal(notifications, 1);
  hub.observeSession(first.deviceId, { type: 'session', change: 'restored', session: { ...target, archived: false } });
  assert.equal(hub.snapshot().sessions.length, 2);
  assert.equal(notifications, 2);
});

test('Unified inbox namespaces identical device and conversation IDs by provider', async () => {
  const hub = new AgentHub({ codex: adapter(), kimi: adapter() }, () => {});
  await hub.restore(); await hub.refresh(); const state = hub.snapshot();
  assert.equal(state.devices.length, 2); assert.equal(state.sessions.length, 2);
  assert.notEqual(state.sessions[0].id, state.sessions[1].id);
  assert.notEqual(state.devices[0].id, state.devices[1].id);
});
test('A stalled host does not hide other devices or overwrite cached offline conversations', async () => {
  let release!: () => void;
  const blocker = new Promise<void>(resolve => { release = resolve; });
  const updates: HubSnapshot[] = [];
  const hub = new AgentHub({ codex: adapter({ sessions: async () => { await blocker; throw new Error('主机不可达'); } }), kimi: adapter() }, snapshot => updates.push(snapshot));
  hub.seed({ devices: [{ id: 'offline', provider: 'kimi', remoteId: 'offline', name: 'Offline Mac', status: 'offline', access: 'ready', loading: false }], sessions: [{ id: 'cached', remoteId: 'old', provider: 'kimi', deviceId: 'offline', title: 'cached', preview: '', cwd: '', updatedAt: '2026-11-26T01:00:00Z', isRunning: true, needsAttention: false, cached: false }] });
  await hub.restore(); const refresh = hub.refresh();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(updates.some(s => s.sessions.some(row => row.provider === 'kimi' && !row.cached) && s.refreshing));
  assert.equal(hub.snapshot().sessions.find(s => s.id === 'cached')?.cached, true);
  release(); await refresh;
  assert.equal(hub.snapshot().devices.find(d => d.provider === 'codex')?.error, '主机不可达');
  assert.equal(hub.snapshot().refreshing, false);
});
test('Pagination remains independent per device and merges without duplicating rows', async () => {
  const calls: string[] = [];
  const make = (provider: string) => adapter({ sessions: async (_device, cursor) => {
    calls.push(provider + ':' + (cursor || 'first'));
    return cursor ? { items: [session('same-session', '2026-11-27T01:00:00Z'), session('older', '2026-11-25T01:00:00Z')], has_more: false } : { items: [session('same-session', '2026-11-27T01:00:00Z')], has_more: true, next_page_token: provider + '-next' };
  } });
  const hub = new AgentHub({ codex: make('codex'), kimi: make('kimi') }, () => {});
  await hub.restore(); await hub.refresh();
  const codex = hub.snapshot().devices.find(d => d.provider === 'codex')!;
  await hub.loadMore([codex.id]);
  assert.equal(hub.snapshot().sessions.length, 3); assert.equal(hub.snapshot().hasMore, true);
  assert.ok(calls.includes('codex:codex-next')); assert.ok(!calls.includes('kimi:kimi-next'));
  await hub.loadMore(); assert.equal(hub.snapshot().sessions.length, 4); assert.equal(hub.snapshot().hasMore, false);
});

test('Automatic refresh backs off a failed host while manual retry remains available', async () => {
  let calls = 0;
  const hub = new AgentHub({ codex: adapter({ sessions: async () => { calls++; throw new Error('initialize 超时 (主机)'); } }), kimi: adapter() }, () => {});
  await hub.restore(); await hub.refresh();
  assert.equal(calls, 1);
  assert.equal(hub.snapshot().devices.find(d => d.provider === 'codex')?.error, '连接超时，请确认主机在线并已完成配对');
  await hub.refresh(); assert.equal(calls, 1);
  await hub.refresh(true); assert.equal(calls, 2);
  await hub.loadDevice(hub.snapshot().devices.find(d => d.provider === 'codex')!.id);
  assert.equal(calls, 3);
  assert.ok(hub.snapshot().sessions.some(s => s.provider === 'kimi'));
});

for (const stage of ['discovery', 'sessions'] as const) {
  test(`Disconnect during ${stage} discards in-flight results for that account`, async () => {
    let release!: () => void;
    const blocker = new Promise<void>(resolve => { release = resolve; });
    const source = adapter();
    const slow = adapter({
      devices: async () => { if (stage === 'discovery') await blocker; return source.devices(); },
      sessions: async (...args) => { if (stage === 'sessions') await blocker; return source.sessions(...args); },
    });
    const hub = new AgentHub({ codex: slow, kimi: adapter() }, () => {});
    await hub.restore(); const refresh = hub.refresh();
    await new Promise(resolve => setTimeout(resolve, 0));
    hub.forget('codex'); release(); await refresh;
    assert.equal(hub.snapshot().accounts.find(a => a.id === 'codex')?.connected, false);
    assert.ok(hub.snapshot().sessions.every(s => s.provider === 'kimi'));
    assert.ok(hub.snapshot().devices.every(d => d.provider === 'kimi'));
  });
}

test('An enrolled Codex account loads only individually paired hosts and hides stale unpaired history', async () => {
  const calls: string[] = [];
  let paired = true;
  const codex = adapter({ devices: async () => ({ devices: [
    { device_id: 'paired', alias: 'Paired', status: 'online', pairing: paired ? 'paired' : 'unpaired' },
    { device_id: 'visible-only', alias: 'Visible only', status: 'online', pairing: 'unpaired' },
  ] }), sessions: async id => { calls.push(id); return { items: [session('thread', '2026-11-27T01:00:00Z')], has_more: false }; } });
  const hub = new AgentHub({ codex, kimi: adapter() }, () => {});
  const unpairedID = JSON.stringify(['codex', 'visible-only']);
  hub.seed({ devices: [{ id: unpairedID, provider: 'codex', remoteId: 'visible-only', name: 'Old', status: 'online', access: 'ready', loading: false }], sessions: [{ id: 'stale', remoteId: 'stale', provider: 'codex', deviceId: unpairedID, title: 'Old', preview: '', cwd: '', updatedAt: '', isRunning: false, needsAttention: false, cached: false }] });
  assert.equal(hub.snapshot().sessions.length, 0);
  await hub.restore(); await hub.refresh(); await hub.loadDevice(unpairedID);
  assert.deepEqual(calls, ['paired']);
  assert.ok(!hub.snapshot().sessions.some(s => s.id === 'stale'));
  paired = false; await hub.refresh(true);
  assert.deepEqual(calls, ['paired']);
  assert.ok(hub.snapshot().sessions.every(s => s.provider === 'kimi'));
});

test('a fresh listing drops conversations deleted on the host but keeps older pages and running rows', async () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
  let rows = [session('a', ago(1)), session('b', ago(2)), session('c', ago(26))];
  let more = false;
  const hub = new AgentHub({ codex: adapter({ sessions: async () => ({ items: rows, has_more: more, next_page_token: more ? 'next' : undefined }) }) }, () => {});
  await hub.restore(); await hub.refresh();
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a', 'b', 'c']);
  const device = hub.snapshot().devices[0];
  hub.upsert(device, session('old', ago(24 * 30)));
  hub.upsert(device, session('just-created', ago(0)));
  rows = [session('a', ago(1)), session('c', ago(26))]; more = true;
  await hub.loadDevice(device.id);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a', 'c', 'just-created', 'old'], 'b was deleted; old is beyond the first page; a brand-new row waits for the host');
  const running = hub.snapshot().sessions.find(s => s.remoteId === 'a')!;
  hub.activity(running.id, true);
  rows = [session('c', ago(26))]; more = false;
  await hub.loadDevice(device.id);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a', 'c', 'just-created'], 'complete list drops old; running a is kept');
});

test('local Codex reconciles like remote Codex and drops cached rows the host lists as archived', async () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
  let rows = [session('a', ago(1)), session('b', ago(2)), session('c', ago(30))], archived: string[] = [];
  const hub = new AgentHub({ 'codex-local': adapter({ sessions: async () => ({ items: rows, has_more: true, next_page_token: 'next' }), archived: async () => archived }) }, () => {});
  await hub.restore(); await hub.refresh();
  const device = hub.snapshot().devices[0];
  hub.upsert(device, session('old-archived', ago(24 * 20)));
  hub.upsert(device, session('old-kept', ago(24 * 21)));
  rows = [session('a', ago(1)), session('c', ago(30))]; archived = ['old-archived'];
  await hub.loadDevice(device.id);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a', 'c', 'old-kept'], 'b is gone from the newest-first page; old-archived is listed as archived');
});
test('a local agent that lists from disk reconciles cached rows while the agent is turned off', async () => {
  let rows = [session('kept', '2026-12-03T10:00:00Z')];
  const claude = { ...adapter({ restore: async () => false, devices: async () => ({ devices: [{ device_id: 'localhost', alias: '本机 · Claude Code', status: 'offline' }] }), sessions: async () => ({ items: rows, has_more: false }) }), listsOffline: true };
  const hub = new AgentHub({ claude }, () => {});
  hub.seed({ devices: [{ id: '["claude","localhost"]', provider: 'claude', remoteId: 'localhost', name: '本机 · Claude Code', status: 'offline', access: 'ready', loading: false }], sessions: [{ id: '["claude","localhost","trashed"]', remoteId: 'trashed', provider: 'claude', deviceId: '["claude","localhost"]', title: 'trashed', preview: '', cwd: '', updatedAt: '2026-12-03T09:00:00Z', isRunning: false, needsAttention: false, cached: false }] });
  await hub.restore(); await hub.refresh();
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId), ['kept']);
});
test('providers without a documented newest-first order only reconcile on a complete listing', async () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
  let rows = [session('a', ago(1)), session('b', ago(2))], more = true;
  const hub = new AgentHub({ kimi: adapter({ sessions: async () => ({ items: rows, has_more: more, next_page_token: more ? 'next' : undefined }) }) }, () => {});
  await hub.restore(); await hub.refresh();
  const device = hub.snapshot().devices[0];
  rows = [session('a', ago(1))];
  await hub.loadDevice(device.id);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a', 'b'], 'partial page keeps b');
  more = false;
  await hub.loadDevice(device.id);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId).sort(), ['a'], 'complete list drops b');
});
test('A Codex thread listed by both the relay host and the local app-server appears once', async () => {
  let localOnline = true;
  const local = adapter({ devices: async () => ({ devices: [{ device_id: 'localhost', alias: '本机 · Codex', status: localOnline ? 'online' : 'offline', pairing: 'paired' }] }), sessions: async () => ({ items: [session('thread-1', '2026-11-30T10:00:00Z')], has_more: false }) });
  const remote = adapter({ sessions: async () => ({ items: [session('thread-1', '2026-11-30T10:00:00Z'), session('thread-2', '2026-11-30T09:00:00Z')], has_more: false }) });
  const hub = new AgentHub({ codex: remote, 'codex-local': local }, () => {});
  await hub.restore(); await hub.refresh();
  const rows = hub.snapshot().sessions;
  assert.deepEqual(rows.map(r => [r.provider, r.remoteId]).sort(), [['codex', 'thread-2'], ['codex-local', 'thread-1']]);
  localOnline = false; await hub.refresh();
  assert.ok(hub.snapshot().sessions.some(r => r.provider === 'codex' && r.remoteId === 'thread-1'));
});


test('DSH skips disabled local history on startup, toggles and refresh, but still lists enabled offline agents', async () => {
  let enabled = true, scans = 0;
  const claude = adapter({
    restore: async () => false, listsOffline: true,
    devices: async () => ({ devices: [{ device_id: 'localhost', alias: 'Claude Code', status: 'offline' }] }),
    sessions: async () => { scans++; return { items: [session('local', '2026-12-01T12:00:00Z')], has_more: false }; },
  });
  const hub = new AgentHub({ claude, codex: adapter() }, () => {}, id => id !== 'claude' || enabled);
  await hub.restore(); await hub.refresh();
  const cached = hub.snapshot();
  assert.equal(cached.sessions.length, 2);
  enabled = false;
  hub.forget('claude');
  hub.seed(cached);
  await hub.restore(); await hub.refresh(true);
  assert.deepEqual(hub.snapshot().devices.map(d => d.provider), ['codex']);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.provider), ['codex']);
  assert.equal(scans, 1);
  enabled = true;
  await hub.restore(['claude']); await hub.refresh();
  assert.equal(scans, 2);
  assert.equal(hub.snapshot().devices.find(d => d.provider === 'claude')?.status, 'offline');
  assert.equal(hub.snapshot().sessions.find(s => s.provider === 'claude')?.remoteId, 'local');
});

test('only user sends move the list, including cached snapshots and phone delta sync', async () => {
  const { SnapshotSync, applySnapshotPatch } = await import('@agento/transport/sync');
  const a = adapter(), hub = new AgentHub({ kimi: a }, () => {});
  await hub.restore(); await hub.refresh();
  const device = hub.snapshot().devices[0], first = hub.snapshot().sessions[0];
  const b = hub.upsert(device, session('second', '2026-11-28T01:00:00Z'));
  const sync = new SnapshotSync();
  let phone = hub.snapshot();
  sync.next(phone);
  const check = (id: string) => {
    const snapshot = hub.snapshot(), patch = sync.next(snapshot);
    if (patch) phone = applySnapshotPatch(phone, patch);
    assert.equal(snapshot.sessions[0].id, id);
    assert.equal(phone.sessions[0].id, id);
  };
  hub.activity(first.id, true, true);
  check(b.id);
  hub.upsert(device, { ...session(first.remoteId, '2026-12-10T01:00:00Z'), last_prompt:'preview' });
  check(b.id);
  hub.userSent(first.id, Date.parse('2026-12-11T01:00:00Z'));
  check(first.id);
  hub.upsert(device, session('second', '2026-12-12T01:00:00Z'));
  check(first.id);
  const restored = new AgentHub({ kimi: a }, () => {});
  restored.seed(hub.snapshot());
  restored.upsert(device, session('second', '2026-12-12T02:00:00Z'));
  assert.equal(restored.snapshot().sessions[0].id, first.id);
  const event = { type: 'item.started', turn_id: 't1', item: { type: 'user_message', item_id: 'u' } };
  restored.observePrompt(b.id, { ...event, history_replay: true });
  restored.observePrompt(b.id, { ...event, item: { ...event.item, origin: { kind: 'system' } } });
  restored.observePrompt(b.id, { ...event, item: { type: 'assistant_message', item_id: 'reply' } });
  assert.equal(restored.snapshot().sessions[0].id, first.id);
  restored.observePrompt(b.id, event);
  assert.equal(restored.snapshot().sessions[0].id, b.id);
  const after = restored.session(b.id);
  restored.observePrompt(b.id, event);
  assert.equal(restored.session(b.id), after);
});

test('Codex omissions keep only verified offline rows, then reconnect without user action', async () => {
  let phase = 'live', reads = 0;
  const host = { device_id: 'host', alias: 'Mac', status: 'online', pairing: 'paired' as const };
  const client = adapter({
    canReadOffline: id => id === 'host' && phase !== 'revoked',
    devices: async () => {
      if (phase === 'timeout') throw Error('timeout');
      return { devices: phase === 'live' ? [host] : [] };
    },
    sessions: async () => ({ items: [session('one', new Date(++reads * 1000).toISOString())], has_more: false }),
  });
  const hub = new AgentHub({ codex: client }, () => {});
  await hub.restore(); await hub.refresh();
  const key = hub.snapshot().sessions[0].id;
  for (phase of ['missing', 'timeout', 'missing']) {
    await hub.refresh();
    assert.deepEqual(hub.snapshot().sessions.map(s => s.id), [key]);
    assert.equal(hub.snapshot().devices[0].status, phase === 'timeout' ? 'unknown' : 'offline');
    assert.equal(hub.snapshot().devices[0].access, 'unknown');
    await hub.loadDevice(hub.snapshot().devices[0].id);
    assert.equal(reads, 1);
  }
  const cold = new AgentHub({ codex: client }, () => {});
  cold.seed(hub.snapshot());
  assert.equal(cold.snapshot().sessions.length, 0);
  await cold.restore(); await cold.refresh();
  assert.equal(cold.snapshot().sessions[0].id, key);
  assert.equal(cold.snapshot().sessions[0].cached, true);
  phase = 'live'; await cold.refresh();
  assert.equal(cold.snapshot().devices[0].status, 'online');
  assert.equal(cold.snapshot().sessions[0].cached, false);
  assert.equal(reads, 2);
  phase = 'revoked'; await cold.refresh();
  assert.deepEqual(cold.snapshot().sessions, []);
  cold.forget('codex');
  assert.deepEqual(cold.snapshot().devices, []);
});

test('a transient empty Codex page waits for confirmation and still honors explicit archives', async () => {
  const first = [session('a', '2025-01-01'), session('b', '2025-01-02')];
  let rows = first, archived: string[] = [];
  const hub = new AgentHub({ codex: adapter({
    sessions: async () => ({ items: rows, has_more: false }), archived: async () => archived,
  }) }, () => {});
  await hub.restore(); await hub.refresh();
  rows = []; archived = ['b']; await hub.refresh();
  assert.deepEqual(hub.snapshot().sessions.map(s => s.remoteId), ['a']);
  rows = first; archived = []; await hub.refresh();
  rows = []; await hub.refresh();
  assert.equal(hub.snapshot().sessions.length, 2);
  await hub.refresh();
  assert.deepEqual(hub.snapshot().sessions, []);
});

test('Kimi network recovery is independent from Codex discovery and does not run after a rejected login', async () => {
  let attempts = 0, unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const hub = new AgentHub({ codex: adapter(), kimi: adapter({
    retryRestore: true,
    restore: async () => {
      if (!attempts++) throw Error('offline');
      await waiting; return false;
    },
  }) }, () => {});
  await hub.restore();
  const reading = hub.refresh();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(hub.snapshot().sessions.some(s => s.provider === 'codex'));
  unblock(); await reading; await hub.refresh();
  assert.equal(attempts, 2);
});

test('cached status is unverified, and a failed device list preserves only live authorized sockets', async () => {
  let phase = 'ok';
  const hosts = ['a', 'b'].map(device_id => ({ device_id, alias: 'Same', status: 'online', pairing: 'paired' as const }));
  const client = adapter({
    canReadOffline: () => true,
    hasLiveConnection: device => device === 'b',
    devices: async () => {
      if (phase === 'failed') return { devices: [], unavailable: hosts };
      if (phase === 'down') return { devices: [{ ...hosts[0], status: 'offline' }, hosts[1]] };
      if (phase === 'revoked') return { devices: [hosts[0], { ...hosts[1], pairing: 'unpaired' }] };
      return { devices: hosts };
    },
  });
  const hub = new AgentHub({ codex: client }, () => {});
  await hub.restore(); await hub.refresh();
  const cold = new AgentHub({ codex: client }, () => {});
  cold.seed({ ...hub.snapshot(), devices: hub.snapshot().devices.map(d => ({ ...d, status: 'offline', reconnecting: true })) });
  await cold.restore();
  assert.ok(cold.snapshot().devices.every(d => d.status === 'unknown' && !d.reconnecting));
  phase = 'failed'; await hub.refresh();
  assert.deepEqual(hub.snapshot().devices.map(d => [d.status, d.access]), [['unknown', 'unknown'], ['online', 'ready']]);
  phase = 'down'; await hub.refresh();
  assert.deepEqual(hub.snapshot().devices.map(d => d.status), ['offline','online']);
  assert.equal(hub.snapshot().sessions.length, 2);
  phase = 'ok'; await hub.refresh();
  assert.ok(hub.snapshot().devices.every(d => hub.online(d.id)));
  phase = 'revoked'; await hub.refresh();
  assert.equal(hub.snapshot().devices[1].access, 'pairing-required');
  assert.equal(hub.snapshot().sessions.length, 1);
});

test('cached local Codex resolves to offline after probing the executable and recovers on refresh', async () => {
  let available = false;
  const hub = new AgentHub({ 'codex-local': adapter({
    restore: async () => available,
    devices: async () => ({ devices: [{ device_id: 'localhost', alias: 'Codex', status: available ? 'online' : 'offline' }] }),
  }) }, () => {});
  hub.seed({ devices: [{ id: JSON.stringify(['codex-local', 'localhost']), remoteId: 'localhost', provider: 'codex-local', access: 'ready', name: 'Codex', status: 'online', loading: false }] });
  assert.equal(hub.snapshot().devices[0].status, 'unknown');
  await hub.restore(); await hub.refresh();
  assert.equal(hub.snapshot().devices[0].status, 'offline');
  available = true;
  await hub.refresh();
  assert.equal(hub.snapshot().devices[0].status, 'online');
  assert.equal(hub.snapshot().accounts[0].connected, true);
});

test('an unreadable account store preserves disk rows privately; retry restores only paired Codex history', async () => {
  const initial = new AgentHub({ codex: adapter() }, () => {});
  await initial.restore(); await initial.refresh();
  let readable = false;
  const cold = new AgentHub({ codex: adapter({
    retryRestore: true,
    restore: async () => { if (!readable) throw Error('store unavailable'); return true; },
    canReadOffline: () => true,
    devices: async () => ({ devices: [] }),
  }) }, () => {});
  cold.seed(initial.snapshot());
  await cold.restore(); await cold.refresh();
  assert.equal(cold.snapshot().sessions.length, 0);
  assert.equal(cold.cacheIndex(cold.snapshot()).sessions.length, 1);
  readable = true;
  await cold.refresh();
  assert.equal(cold.snapshot().sessions.length, 1);
  cold.forget('codex');
  assert.equal(cold.cacheIndex(cold.snapshot()).sessions.length, 0);
});

test('partial legacy records cannot take down the whole cold sidebar', async () => {
  const initial = new AgentHub({ kimi: adapter() }, () => {});
  await initial.restore(); await initial.refresh();
  const { devices, sessions } = initial.snapshot();
  const cold = new AgentHub({ kimi: adapter() }, () => {});
  cold.seed({ devices: [null, ...devices], sessions: [null, ...sessions,
    { ...sessions[0], id: 'old', title: {}, cwd: {}, updatedAt: null, userMessageAt: 1234 },
    { ...sessions[0], id: 'mismatched', provider: 'codex' },
  ] } as any);
  assert.deepEqual(cold.snapshot().sessions.map(s => s.id), [sessions[0].id, 'old']);
  assert.equal(cold.snapshot().sessions[1].title, '');
});

test('remote recovery bypasses failed list backoff, survives discovery and publishes before archives', async () => {
  let lists = 0, finishArchive!: () => void, finishList!: () => void;
  const archiving = new Promise<void>(resolve => { finishArchive = resolve; });
  const listing = new Promise<void>(resolve => { finishList = resolve; });
  const published: string[] = [];
  const hub = new AgentHub({ codex: adapter({
    sessions: async () => {
      if (++lists === 1) throw Error('initialize 超时');
      await listing;
      return { items: [session('latest', '2026-12-15T08:00:00Z')], has_more: false };
    },
    archived: async () => { await archiving; return []; },
  }) }, snapshot => { if (snapshot.sessions[0]) published.push(snapshot.sessions[0].remoteId); });
  await hub.restore();
  await hub.refresh();
  const device = () => hub.snapshot().devices[0];
  const id = device().id;
  assert.match(device().error!, /超时/);
  hub.deviceLink(id, false);
  await hub.refresh();
  assert.equal(lists, 1);
  assert.equal(device().reconnecting, true);
  hub.deviceLink(id, true);
  hub.deviceLink(id, true);
  await hub.refresh();
  finishList();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(published.includes('latest'));
  assert.equal(device().reconnecting, false);
  assert.equal(device().loading, true);
  finishArchive();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(lists, 2);
  assert.equal(device().loading, false);
  assert.equal(device().error, undefined);
});

test('a retryable Kimi directory failure cannot invalidate a proven session or restore it from cache', async () => {
  let fail = false, live = true;
  const hub = new AgentHub({kimi:adapter({
    hasLiveConnection: id => live && id === 'same-device',
    devices: async () => {
      if (fail) throw Error('Device tunnel response timeout');
      return {devices:[{device_id:'same-device',alias:'Mac',status:'online',platform:'mac'}]};
    },
  })}, () => {});
  await hub.restore(); await hub.refresh();
  const row = hub.snapshot().sessions[0];
  fail = true;
  await hub.refresh();
  assert.equal(hub.online(row.deviceId),true);
  live = false;
  await hub.refresh();
  assert.equal(hub.online(row.deviceId),false);
  live = true;
  const frame = {type:'turns',session_id:row.remoteId};
  hub.observeLiveMessage(row.id,{...frame,history_replay:true});
  assert.equal(hub.online(row.deviceId),false);
  hub.observeLiveMessage(row.id,frame);
  assert.equal(hub.online(row.deviceId),true);
});

function cachedKimi(ids: string[], sessions: HubAdapter['sessions'], provider: 'kimi' | 'kimi-local' = 'kimi') {
  const hub = new AgentHub({[provider]:adapter({sessions})}, () => {});
  const deviceId = JSON.stringify([provider,'same-device']);
  hub.seed({
    devices:[{provider,id:deviceId,remoteId:'same-device',name:'Mac',status:'online',access:'ready',loading:false}],
    sessions:ids.map(remoteId=>({provider,id:JSON.stringify([provider,'same-device',remoteId]),remoteId,deviceId,
      updatedAt:'2025-10-01T00:00:00Z',title:remoteId,preview:'',cwd:'',cached:true,isRunning:false,needsAttention:false})),
  });
  return hub;
}

const drained = () => new Promise<void>(resolve => setImmediate(resolve));
test('Kimi reconciles 390 live IDs against 134 stale rows without consuming the user cursor or loading unseen rows', async () => {
  const active = Array.from({length:390},(_,i)=>String(i));
  const removed = Array.from({length:134},(_,i)=>'stale-'+i);
  const calls:number[] = [];
  const hub = cachedKimi([...active.slice(0,-1),...removed],async (_,cursor)=>{
    const start = Number(cursor || 0);
    calls.push(start);
    const more = start+50 < active.length;
    return {items:active.slice(start,start+50).map(id=>session(id,'2025-10-01T00:00:00Z')),
      total:active.length,has_more:more,next_page_token:more ? String(start+50) : undefined};
  });
  await hub.restore(); await hub.refresh(); await drained();
  assert.deepEqual(calls,[0,50,100,150,200,250,300,350]);
  assert.deepEqual(new Set(hub.snapshot().sessions.map(r=>r.remoteId)),new Set(active.slice(0,-1)));
  assert.equal(hub.cacheIndex(hub.snapshot()).sessions.length,389);
  await hub.refresh(); await drained();
  assert.equal(calls.length,9);
  await hub.loadMore();
  assert.equal(calls.at(-1),50);
  active.splice(185,1);
  await hub.refresh(); await drained();
  assert.ok(!hub.snapshot().sessions.some(r=>r.remoteId==='185'));
});

test('Kimi never prunes incomplete, broken, duplicate, inconsistent or interrupted pages', async () => {
  for (const reason of ['throw','cycle','missing','duplicate','total','offline','empty']) {
    const item = session('first','2025-10-01T00:00:00Z');
    const hub = cachedKimi(['keep'],async (_,cursor)=>{
      if (reason === 'empty') return {items:[],has_more:false,total:0};
      if (!cursor) return {items:[item],total:2,has_more:true,next_page_token:reason==='missing'?undefined:'next'};
      if (reason==='throw') throw Error('timeout');
      if (reason==='offline') hub.deviceLink(hub.snapshot().devices[0].id,false);
      const cycle = reason==='cycle';
      return {items:[{...item,id:reason==='duplicate'?'first':'second'}],total:reason==='total'?3:2,
        has_more:cycle,next_page_token:cycle?'next':undefined};
    });
    await hub.restore(); await hub.refresh(); await drained();
    assert.ok(hub.snapshot().sessions.some(r=>r.remoteId==='keep'),reason);
  }
});

test('Kimi ACP background checks leave concurrent activity alone and do not delay first paint', async () => {
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const hub = cachedKimi(['gone','changed','running'],async (_,cursor)=>{
    if (cursor) await gate;
    return {items:[session(cursor?'tail':'first','2025-10-01T00:00:00Z')],has_more:!cursor,next_page_token:cursor?undefined:'next'};
  },'kimi-local');
  await hub.restore(); await hub.refresh();
  const key=(name:string)=>hub.snapshot().sessions.find(r=>r.remoteId===name)!.id;
  assert.ok(key('first'));
  hub.setTitle(key('changed'),'renamed');
  hub.activity(key('running'),true);
  hub.upsert(hub.snapshot().devices[0],session('created','2025-10-01T00:00:00Z'));
  release(); await drained();
  assert.deepEqual(hub.snapshot().sessions.map(r=>r.remoteId).sort(),['changed','created','first','running']);
});

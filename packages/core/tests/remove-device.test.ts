import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentHub, type HubAdapter } from '../src/hub';

const device = (device_id: string, status: string) => ({ device_id, status, alias: 'Mac mini', pairing: 'paired' as const });
const id = (key: string) => JSON.stringify(['codex', key]);
const second = 'codex-account/ed56c7bd-48cd-49d2-8f4c-cc42cd639d72/mac';
const first = id('mac');
const fixture = (devices: HubAdapter['devices']) => new AgentHub({ codex: {
  restore: async () => true, devices, sessions: async key => ({
    items: [{ id: 'chat-' + key, cwd: '/tmp', title: 'Chat', updated_at: '2026-12-01T01:00:00Z' }], has_more: false,
  }),
} }, () => {});

test('removal is scoped to one account, survives stale cache, rediscovery and restart, and is reversible', async () => {
  let status = 'online';
  let saved: unknown = [];
  const persist = (rows: unknown) => { saved = structuredClone(rows); };
  const discover = async () => ({ devices: [device('mac', status), device(second, 'online')] });
  const hub = fixture(discover);
  await hub.restore(); await hub.refresh();
  const cache = hub.snapshot();
  assert.equal(cache.sessions.length, 2);
  assert.throws(() => hub.removeDevice(first, persist), /离线/);
  hub.deviceLink(first, false);
  assert.throws(() => hub.removeDevice(first, persist), /离线/);
  status = 'offline';
  await hub.refresh();
  const old = hub.device(first);
  assert.throws(() => hub.removeDevice(first, () => { throw Error('disk full'); }), /disk full/);
  assert.equal(hub.snapshot().sessions.length, 2);
  hub.removeDevice(first, persist);
  assert.deepEqual(hub.snapshot().sessions.map(s => s.deviceId), [id(second)]);
  assert.throws(() => hub.upsert(old, { id: 'late' } as any), /已移除/);
  status = 'online';
  await hub.refresh(true);
  assert.equal(hub.findDevice(first), undefined);
  const next = fixture(discover);
  next.seedRemoved(saved);
  next.seed(cache);
  assert.equal(next.findDevice(first), undefined);
  await next.restore(); await next.refresh();
  assert.deepEqual(next.snapshot().sessions.map(s => s.deviceId), [id(second)]);
  next.restoreDevice(first, persist);
  assert.deepEqual(saved, []);
  await next.refresh(true);
  assert.equal(next.snapshot().sessions.length, 2);
});

test('a late discovery cannot resurrect a removed host and unavailable or local devices cannot be removed', async () => {
  const deferred = Promise.withResolvers<Awaited<ReturnType<HubAdapter['devices']>>>();
  let calls = 0;
  const hub = fixture(async () => ++calls === 1 ? { devices: [
    device('mac', 'offline'), device('localhost', 'offline'), device('unknown', 'unknown'),
  ] } : deferred.promise);
  await hub.restore(); await hub.refresh();
  for (const key of ['localhost', 'unknown']) assert.throws(() => hub.removeDevice(id(key), () => {}), /离线/);
  const pending = hub.refresh();
  hub.removeDevice(first, () => {});
  deferred.resolve({ devices: [device('mac', 'online')] });
  await pending;
  assert.equal(hub.findDevice(first), undefined);
  assert.equal(hub.snapshot().sessions.length, 0);
});

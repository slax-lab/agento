import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { DesktopHost } from '../src/runtime/desktop';

function fixture() {
  const device = {
    id: JSON.stringify(['codex-local', 'localhost']), provider: 'codex-local', remoteId: 'localhost',
    status: 'online', access: 'ready',
  };
  const id = JSON.stringify([device.provider, device.remoteId, 's']);
  let row = {
    id, deviceId: device.id, provider: device.provider, remoteId: 's', title: 'chat',
    updatedAt: '2026-01-01', unread: false, readVersion: 1, completionId: 'first',
  };
  const events: any[] = [];
  const relay = {
    scope: () => ({ deviceIds: [device.id], write: false }),
    event: (name: string, data: any) => events.push({ name, ...structuredClone(data) }),
  };
  const hub = {
    device: () => device, findDevice: () => device,
    snapshot: () => ({ sessions: [row] }), listingIncomplete: () => false,
    session: () => row, findSession: (key: string) => key === id ? row : undefined,
  };
  const clients = { [device.provider]: { watch: () => () => {} } };
  const host = new DesktopHost(relay as any, hub as any, clients as any, async () => assert.fail());
  const state = (readVersion: number, unread: boolean, completionId: string) => {
    row = { ...row, readVersion, unread, completionId };
    host.syncTitles();
  };
  const list = () => host.request('peer', 'sessions', { index: 1 });
  const blockLayout = () => {
    let resume!: () => void;
    const wait = new Promise<void>(resolve => { resume = resolve; });
    host.layout = async keys => {
      assert.deepEqual(keys, [id]);
      await wait;
      return [{ pin: 2 }];
    };
    return resume;
  };
  return { host, events, state, list, blockLayout };
}

test('a slow desktop index cannot undo a live acknowledgement or hide a newer completion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, events, state, list, blockLayout } = fixture();
  t.after(() => host.leave('peer'));
  await list();
  await host.request('peer', 'watch', { id: 's', reader: 'view' });
  for (const [version, unread, completion] of [[3, false, 'second'], [5, true, 'third']] as const) {
    const release = blockLayout();
    state(version - 1, !unread, 'second');
    t.mock.timers.tick(200);
    state(version, unread, completion);
    const live = events.at(-1);
    assert.equal(live.frame.type, 'read_state');
    assert.equal(live.frame.forwardedRead.version, version);
    release();
    await nextTick();
    const index = events.at(-1);
    assert.equal(index.name, 'desktop.index');
    assert.deepEqual(index.items[0].forwardedRead, live.frame.forwardedRead);
    assert.equal(index.items[0].unread, unread);
    assert.equal(index.items[0].layout.pin, 2);
  }
});

test('desktop subscription baselines accept a restarted host at version zero', async t => {
  const { host, state, list, blockLayout } = fixture();
  t.after(() => host.leave('peer'));
  state(8, true, 'old');
  const resume = blockLayout();
  const initial = list();
  state(9, false, 'old');
  resume();
  assert.equal((await initial).items[0].forwardedRead.version, 9);
  host.leave('peer');
  state(0, true, 'new');
  const fresh = (await list()).items[0];
  assert.equal(fresh.forwardedRead.version, 0);
  assert.equal(fresh.forwardedRead.completion, 'new');
  assert.equal(fresh.unread, true);
});

test('a native DSH acknowledgement during folder loading wins over the original list', async t => {
  const deviceId = JSON.stringify(['deepseek', 'localhost']);
  const scope = { deviceIds: [deviceId], write: true };
  const host = new DesktopHost({ scope: () => scope } as any, {} as any, {} as any, async () => assert.fail());
  const state = { version: 7, unread: true, manual: false };
  host.native = {
    api: { reading: (id: string) => id === 'chat' ? state : undefined },
    list: async () => ({ items: [{ id: 'chat', unread: true, forwardedRead: { ...state } }] }),
  } as any;
  t.after(() => host.leave('peer'));
  host.layout = async () => {
    state.unread = false;
    return [{ pin: 1 }];
  };
  const { targetId } = (await host.request('peer', 'info', {})).agents[0];
  const page = await host.request('peer', 'sessions', { provider: 'deepseek', targetId, index: 1 });
  assert.equal(page.items[0].unread, false);
  assert.deepEqual(page.items[0].forwardedRead, state);
  assert.equal(page.items[0].layout.pin, 1);
});

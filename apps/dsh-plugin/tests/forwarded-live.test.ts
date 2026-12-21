import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { emptyConversation, reduceFrame } from '@agento/core/kimi';
import { DSHLive } from '@agento/core/dsh-live';
import { permittedNative, reads } from '@agento/core/operations';
import { DesktopTurns } from '../src/runtime/desktop-turns';
import { DesktopIndex } from '../src/runtime/desktop-index';
import { localDSH } from '../src/native-desktop.mjs';
import { History } from '../src/history.mjs';
import { ChatSync } from '@agento/transport/sync';
import { sharedLayout } from '../src/forwarded-sidebar.mjs';

test('an interrupted DSH history reopens on a live Codex summary, hydrates tools, then settles once', () => {
  const send = new DesktopTurns(),
    receive = new DesktopTurns(),
    sync = new ChatSync(true);
  const history = new History({ id: 'key', provider: 'relay', sourceProvider: 'codex-local' });
  let chat = emptyConversation();
  const first = { item_id: 'ask', type: 'user_message', text: 'question' };
  const tool = { item_id: 't', type: 'tool_call', name: 'run', output: 'a'.repeat(90000), status: 'running' };
  function round(status: string, items: any[], detail = false) {
    const turn = {
      turn_id: 'same',
      ordinal: 0,
      status,
      items,
      items_complete: detail,
      outcome: status === 'running' ? 'inProgress' : detail ? 'completed' : 'interrupted',
    };
    const event = send.encode(
      {
        type: 'turns',
        agent_id: 'main',
        provider: 'codex',
        session_id: 's',
        turns: [turn],
        history_replay: !detail,
      },
      true,
    );
    const wire = JSON.stringify(event);
    const e = JSON.parse(wire);
    chat = reduceFrame(chat, receive.receive(e.header || e.frame, e.patch, e.detail));
    history.update({ received: true, patch: sync.next(chat) });
    assert.equal(history.turns().at(-1).status, status);
    assert.equal(history.closed.has('same'), status === 'ended');
    return wire.length;
  }
  round('ended', [first]);
  round('running', [first]);
  round('running', [first, tool], true);
  assert.ok(round('running', [first, { ...tool, output: tool.output + 'ok' }], true) < 1000);
  assert.equal(history.turns()[0].items.length, 2);
  round('ended', [first, { ...tool, status: 'ended' }], true);
});
test('only the scoped reader sees a coalesced background change and revocation cancels a pending read', async () => {
  const events: any[] = [];
  const index = new DesktopIndex((...args) => events.push(args));
  const row: any = { id: 'one', title: 'before' };
  let done!: (value: any[]) => void;
  const late = new Promise<any[]>((resolve) => {
    done = resolve;
  });
  index.subscribe('a', 'd1', async () => [{ ...row, activity: 'turn', title: 'new' }], [
    row,
    { ...row, id: 'gone' },
  ]);
  index.subscribe('b', 'd1', () => late, [row]);
  index.subscribe('c', 'd2', async () => [], [row]);
  index.notify('d1');
  index.notify('d1');
  await delay(260);
  index.remove('b');
  done([]);
  await delay(10);
  assert.deepEqual(events, [['a', 'd1', [{ id: 'one', activity: 'turn', title: 'new' }], ['gone']]]);
});
test('paired folders never displace local membership or mutate local pins', () => {
  const prefs = { folders: [{ name: 'own', members: ['one'] }] };
  const entry = (rank: number) => ({
    row: {
      provider: 'relay',
      deviceId: '["relay","desk:agent"]',
      layout: { folder: { id: 'folder', rank, name: 'on host', pinned: true }, pin: rank },
    },
  });
  const source = {
    preferences: { state: prefs },
    rows: new Map([
      ['one', entry(1)],
      ['two', entry(0)],
    ]),
  };
  const shared = sharedLayout(source);
  assert.deepEqual(
    shared.prefs.folders.map((f: any) => f.members),
    [['one'], ['two']],
  );
  assert.deepEqual(shared.pins, ['two', 'one']);
  assert.equal(prefs.folders.length, 1);
});
test('native grants cover registered actions only, with no implicit authorization or file access', () => {
  for (const op of reads) assert.ok(permittedNative(op, true, true, false));
  assert.equal(permittedNative('oauth', true, true, false), false);
  assert.equal(permittedNative('oauth', true, true, true), true);
  assert.equal(permittedNative('file', false, false, false), false);
  assert.equal(permittedNative('file', false, true, false), true);
  assert.equal(permittedNative('promote', false, true, false), false);
  assert.equal(permittedNative('random/rpc', true, true, true), false);
});
test('DSH projection changes and queue updates survive a control baseline without queues', async () => {
  const live = new DSHLive({} as any),
    frames: any[] = [];
  live.control({ type: 'baseline', value: {} });
  live.watch('s', (f) => frames.push(f));
  live.control({
    type: 'queue',
    sessionId: 's',
    items: [{ id: 'q', content: [{ type: 'text', text: 'next' }] }],
  });
  live.control({ type: 'baseline', value: { projections: {} } });
  live.control({
    type: 'projection',
    sessionId: 's',
    seq: 3,
    changes: [{ key: 'plan', val: { active: true } }],
  });
  assert.equal(frames.at(-1).plan_mode, true);
  assert.equal(((await live.queue('s', { op: 'queue' })) as any).rows[0].text, 'next');
});
test('a paired native approval returns to DSH when the last writer leaves', async () => {
  const callbacks: any = {},
    source: any = {
      hidden: () => false,
      ctx: {
        on: (k: string, fn: any) => {
          callbacks[k] = fn;
          return () => delete callbacks[k];
        },
      },
    };
  const control = new AbortController(),
    writer = new AbortController(),
    frames: any[] = [];
  const events = localDSH(source, {
    endpoint: '$events',
    signal: control.signal,
    emit: (f: any) => frames.push(f),
  });
  const request = () =>
    callbacks['approval/request']({ agent: { session: { id: 's' } }, toolName: 'test' }, () => 'native');
  assert.equal(await request(), 'native');
  await localDSH(source, {
    endpoint: 'listen',
    args: { sessionId: 's', write: true },
    signal: writer.signal,
    emit: (f: any) => frames.push(f),
  });
  const result = request();
  assert.equal(frames.at(-1).type, 'waterfall');
  writer.abort();
  assert.equal(await result, 'native');
  assert.equal(frames.at(-1).type, 'cancel');
  control.abort();
  await events;
});

test('paired native requests retain typed fields and only approved options across the desktop boundary', async () => {
  const { desktopAction } = await import('../src/runtime/desktop-actions');
  const { writes } = await import('@agento/core/operations');
  const rights = { write: true, files: true, manage: true };
  const row = {
    deviceId: JSON.stringify(['codex', 'host']),
    remoteId: 'session',
    cwd: '/project',
    provider: 'codex',
  };
  const api = {
    native: async (d: string, s: string, c: string, p: any) => {
      assert.deepEqual([d, s, c], ['host', 'session', '/project']);
      return p.op === 'discover' ? { actions: [...reads, ...writes, 'unknown'] } : p;
    },
  };
  const scope: any = { api, row, rights, command: async (_op: string, p: any) => p };
  const native = desktopAction('native')!;
  const request = {
    id: 't',
    text: 'x',
    turn: 1,
    path: '/project',
    ids: ['t'],
    cursor: 'next',
    timeout: 20,
    phase: 'start',
  };
  for (const op of [...reads, ...writes]) {
    const result = await native(scope, { request: { ...request, op, url: 'ignored' } });
    if (op === 'discover') assert.deepEqual(result, { actions: [...reads, ...writes] });
    else assert.deepEqual(result, { ...request, op });
  }
  const options = { permission: 'read-only', plan: true, goal: 'test', model: 'm', skill: { name: 's' },
    tower: false, swarm: true, mediaId: 'uploaded', mode: 'default' };
  const steer: any = await desktopAction('steer')!(scope, {
    options: { ...options, workspaceRoots: ['/ignored'] },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(steer.options)), options);
  assert.equal(steer.delegated, true);
});

test('a corrected Codex order rebuilds the DSH journal and a reconnect retires the original submission', () => {
  const history = new History({ id: 'key', provider: 'relay', sourceProvider: 'codex-local' });
  const sync = new ChatSync(true);
  const user = { type: 'user_message', item_id: 'q', text: 'question', clientId: 'req', provider: 'codex' };
  const answer = { type: 'assistant_message', item_id: 'a', text: 'answer' };
  function update(items: any[]) {
    const turn = { turn_id: 'same', ordinal: 0, status: 'ended', items, items_complete: true };
    history.update({ received: true, patch: sync.next({ ...emptyConversation(), turns: [turn] }) });
  }
  update([answer, user]);
  update([user, answer]);
  const events = history.records.filter((r: any) => r.type.endsWith('/message'));
  assert.deepEqual(events.map((r: any) => r.type), ['user/message', 'assistant/message']);
  assert.equal(events[0].data.source.rpcId, 'req');
  const generation = history.generation;
  update([user, answer]);
  assert.equal(history.generation, generation);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionId } from '../src/history.mjs';
import { SessionSource } from '../src/host.mjs';
import { SessionMirror } from '../src/session-mirror.mjs';
import { folderRoutes } from '../src/folder-routes.mjs';
import { SidebarPreferences } from '../src/sidebar-view.mjs';
import { visibleView } from '../src/enhancements.mjs';
import { LocalCodexActivity } from '../src/runtime/codex-activity';
import { DesktopTurns } from '../src/runtime/desktop-turns';
import { DesktopHost } from '../src/runtime/desktop';
import { recentWork } from '../src/agent-activity.mjs';

const device = (provider: string, remoteId: string) => ({
  provider,
  remoteId,
  id: JSON.stringify([provider, remoteId]),
});
const key = (d: any, id: string) => sessionId(JSON.stringify([d.provider, d.remoteId, id]));
function fixture() {
  const source: any = new SessionSource({});
  source.index = { devices: [], folderDevices: [] };
  const add = (d: any, id: string, sourceProvider?: string) => {
    source.index.devices.push(d);
    const member = key(d, id);
    source.rows.set(member, {
      row: {
        provider: d.provider,
        remoteId: id,
        deviceId: d.id,
        id: JSON.stringify([d.provider, d.remoteId, id]),
        sourceProvider,
      },
      summary: { agentAvailable: true },
    });
    return member;
  };
  return { source, add };
}
for (const provider of ['codex', 'kimi'])
  test(
    provider + ' legacy folders follow the native session, including order, pin and manual removal',
    async () => {
      const { source, add } = fixture();
      const original = device(provider, 'old'),
        id = (provider === 'kimi' ? 'session_' : '') + randomUUID();
      const member = key(original, id),
        relay = device('relay', 'peer:' + provider + '-local');
      source.index.folderDevices = [original];
      const saved: any = {
        mode: 'agents',
        folders: [{ id: 'f', members: [member, 'local'], pinned: true }],
        orders: { agents: { members: { f: ['local', member] } } },
      };
      let stored = saved;
      const unit = {
        loadAll: async () => ({ global: stored }),
        setGlobal: async (v: any) => {
          stored = v;
        },
      };
      const prefs = new SidebarPreferences(
        { backend: { get: () => ({ kv: { open: async () => unit } }) } },
        (s: any) => folderRoutes(source, s),
      );
      await prefs.ready;
      const view = () => visibleView(prefs.state);
      const forwarded = add(relay, id, provider + '-local');
      prefs.refresh();
      assert.equal(view().folderLinks, undefined);
      assert.deepEqual(view().folders[0].members, [forwarded, 'local']);
      assert.deepEqual(view().orders.agents.members.f, ['local', forwarded]);
      assert.equal(view().folders[0].pinned, true);
      const another = add(device('relay', 'second'), id, provider + '-local');
      prefs.refresh();
      assert.deepEqual(view().folders[0].members, [member, 'local']);
      source.rows.delete(another);
      prefs.refresh();
      await prefs.edit({ action: 'move', sessionId: forwarded }, randomUUID);
      assert.deepEqual(stored.folders[0].members, ['local']);
      assert.equal(stored.folderLinks, undefined);
      assert.equal(saved.folders[0].members[0], member);
    },
  );
test('saved scoped links survive re-pairing but main on another agent cannot take over', () => {
  const { source, add } = fixture(),
    d = device('openclaw', 'a');
  const id = add(d, 'main');
  const saved = folderRoutes(source, { folders: [{ members: [id] }] });
  source.rows.clear();
  add(device('relay', 'peer:b'), 'main', 'openclaw');
  assert.deepEqual(folderRoutes(source, saved).folders[0].members, [id]);
  const suffix = createHash('sha256').update(d.id).digest('hex');
  const correct = add(device('relay', 'peer:' + suffix), 'main', 'openclaw');
  assert.deepEqual(folderRoutes(source, saved).folders[0].members, [correct]);
});
test('Codex external lifecycle uses matching rollout boundaries, ignores commands and stops on abort', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agento-events-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID(),
    path = join(root, 'sessions', 'rollout-' + id + '_part.jsonl');
  await mkdir(join(root, 'sessions'));
  await mkdir(join(root, 'thread-writer-locks'));
  await writeFile(join(root, 'thread-writer-locks', id + '.lock'), '');
  const log = (type: string) =>
    JSON.stringify({ timestamp: 'now', type: 'event_msg', payload: { type, turn_id: 't' } }) + '\n';
  await writeFile(
    path,
    log('task_started') +
      JSON.stringify({ type: 'response_item', text: log('turn_aborted') }) +
      '\n' +
      'x'.repeat(90000) +
      '\n',
  );
  const probe = new LocalCodexActivity();
  const read = () => probe.read(root, { id, path });
  assert.equal((await read())?.turn, 't');
  await appendFile(path, log('turn_aborted').slice(0, -1));
  assert.equal((await read())?.turn, 't');
  await appendFile(path, '\n');
  assert.equal(await read(), undefined);
  await appendFile(path, log('task_started') + log('task_complete'));
  assert.equal(await read(), undefined);
  assert.equal(await probe.read(root, { id, path: join(root, id + '.jsonl') }), undefined);
});
test('one forward-only viewer sees in-flight tool details and completion with incremental updates', async () => {
  const d = { ...device('codex-local', 'localhost'), status: 'online', access: 'ready' };
  const row = { deviceId: d.id, provider: d.provider, remoteId: 's', id: 'key' };
  const events: any[] = [],
    activity: boolean[] = [];
  const hub = {
    session: () => row,
    device: () => d,
    findDevice: () => d,
    activity: (_: string, v: boolean) => activity.push(v),
  };
  let emit: any;
  const api = {
    watch: (_: string, _id: string, frame: any) => {
      emit = frame;
      return () => {};
    },
  };
  const relay = {
    scope: () => ({ deviceIds: [d.id], write: true }),
    event: (_: string, event: any) => events.push(JSON.parse(JSON.stringify(event))),
  };
  const host = new DesktopHost(relay as any, hub as any, { [d.provider]: api } as any, async () =>
    assert.fail(),
  );
  await host.request('p', 'watch', { id: 's', provider: d.provider, reader: 'r', turnDelta: 1 });
  const page = { session_id: 's', type: 'turns', agent_id: 'main', provider: 'codex' };
  const first = {
    turn_id: 't',
    status: 'running',
    items: [{ item_id: 'u', type: 'user_message', text: 'x'.repeat(50000) }],
  };
  const next = {
    ...first,
    items: [...first.items, { item_id: 'call', type: 'tool_call', name: '终端', status: 'ended' }],
  };
  emit({ ...page, turns: [first] });
  emit({ ...page, turns: [next], latest_page: true, history_replay: false });
  emit({ ...page, turns: [{ ...next, status: 'ended' }], latest_page: true, history_replay: false });
  assert.deepEqual(activity, [true, true, false]);
  assert.ok(JSON.stringify(events[1]).length < 1000);
  const reader = new DesktopTurns();
  const frames = events.map((e) => reader.receive(e.frame || e.header, e.patch));
  assert.deepEqual(frames[1].turns, [next]);
  assert.equal(recentWork(frames[1])[0].text, '终端');
  assert.equal(frames[2].turns[0].status, 'ended');
  assert.deepEqual(recentWork(frames[2]), []);
  host.leave('p');
});
test('only a definite pre-send writer rejection queues ordinary text, once, with manual start by native id', async () => {
  const { source, add } = fixture();
  const id = add({ ...device('relay', 'peer'), status: 'online', access: 'ready' }, 's', 'codex-local');
  const mirror = new SessionMirror(source, id);
  const history = { expect: () => () => {}, conversation: { turns: [] } };
  source.threads.set(id, { live: true, mirror, history });
  mirror.nativeQueue = true;
  Object.assign(source, {
    uploads: {
      reserve: () => ({ release() {} }),
      parts: async () => ({ attachments: [], blocks: [] }),
      includeLocal: async (text: string) => text,
    },
    media: { remember: async () => {} },
    touch() {},
    publishInbox() {},
    changed() {},
  });
  let error = '另一个 Codex 窗口正在使用此对话。请在那边关闭对话后重试，消息尚未发送。';
  const rows: any[] = [],
    writes: any[] = [];
  source.call = async (method: string, { request: r }: any) => {
    if (method === 'send') throw Error(error);
    if (r.op === 'queue') return { rows };
    writes.push(r);
    if (r.op === 'enqueue') {
      rows.push({ id: 'q', requestId: r.id, text: r.text });
      return { queuedSubmission: { id: 'q', clientUserMessageId: r.id } };
    }
    if (r.op === 'start') rows.length = 0;
  };
  const request = {
    sessionId: id,
    requestId: 'req',
    mode: 'queue',
    content: [{ type: 'text', text: 'check src/foo' }],
  };
  await source.write('prompt', request);
  await source.write('prompt', request);
  assert.equal(writes.length, 1);
  assert.equal(mirror.inbox()[0].source.rpcId, 'req');
  await mirror.change(mirror.inbox()[0].id, { kind: 'start' });
  assert.deepEqual(writes[1], { op: 'start', id: 'q' });
  await assert.rejects(
    source.deliver(id, { ...request, agentOptions: { permission: 'read-only' } }),
    /尚未发送/,
  );
  error = 'timeout';
  await assert.rejects(source.deliver(id, request), /timeout/);
  assert.equal(writes.length, 2);
  mirror.close();
});

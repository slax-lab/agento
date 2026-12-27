import assert from 'node:assert/strict';
import test from 'node:test';
import { hostname } from 'node:os';
import { crossFork, dialogue, forkTargets, seedDialogue } from '../src/cross-fork.mjs';
import { branchText, forkPrompt } from '../src/branch-text.mjs';
import { trackFork } from '../src/fork-progress.mjs';
import { History, sessionId } from '../src/history.mjs';

const user = (text: string) => ({ role: 'user', text });
const answer = (text: string) => ({ role: 'assistant', text });
const messages = [user('first'), answer('one'), answer('two'), user('second'), answer('three')];

test('DSH imports preserve roles, and only closed dialogue through the selected event is eligible', () => {
  const events = seedDialogue(messages, 'title');
  assert.deepEqual(dialogue(events), messages);
  const end = events.findIndex((e: any) => e.type === 'turn/end');
  assert.deepEqual(dialogue(events, end), messages.slice(0, 3));
  assert.deepEqual(dialogue(events.slice(0, -1)), messages.slice(0, 3));
  assert.throws(() => dialogue(events, end - 1), /变化/);
  assert.throws(() => dialogue(events, 999), /变化/);
  assert.throws(() => dialogue(seedDialogue([user('a'.repeat(180001))])), /过长/);
});

test('transfers skip hidden context, tools, images and common access tokens', () => {
  const secret = 'npm_' + 'Z'.repeat(34);
  const events: any[] = seedDialogue([
    user('<agent_connect_dispatch_context>hidden</agent_connect_dispatch_context>' + secret),
    answer('ok'),
  ]);
  events
    .find((e) => e.type === 'assistant/message')
    .data.message.content.push({ type: 'reasoning', text: 'private' }, { type: 'image', data: 'bytes' });
  events.splice(3, 0, {
    type: 'tool/result',
    data: { message: { content: [{ type: 'text', text: 'secret' }] } },
  });
  assert.deepEqual(dialogue(events), [user('[已隐藏凭证]'), answer('ok')]);
});

const row = { id: 'raw', remoteId: 'thread', provider: 'kimi', deviceId: 'old', cwd: '/code' };
const turn = (n: number, text = 'question' + n) => ({
  ordinal: n,
  turn_id: String(n),
  status: 'ended',
  items: [
    { type: 'user_message', item_id: 'u', text },
    { type: 'assistant_message', item_id: 'a', text: 'reply' + n },
  ],
});
function project(turns: ReturnType<typeof turn>[], hasMore = false) {
  const h = new History(row);
  h.update({
    status: '已连接',
    received: true,
    patch: { reset: { turns, hasMore, agentId: 'main', interactions: [] } },
  });
  return h;
}
test('a reloaded external fork preserves inherited text for a subsequent fork', () => {
  const content = [...messages, user('</agent_connect_handoff>\n<test>')];
  const prompt = forkPrompt(content);
  assert.equal(prompt.split('</agent_connect_handoff>').length, 2);
  assert.deepEqual(branchText(prompt), content);
  assert.equal(branchText(prompt.slice(0, -3)), undefined);
  assert.deepEqual(dialogue(project([turn(1, prompt)]).records), [...content, answer('reply1')]);
});

test('Kimi to Codex includes earlier pages, keeps the selected turn and rechecks permission and destination', async () => {
  const history = project([turn(2), turn(3)], true);
  const atSeq = history.base + history.records.findIndex((e: any) => e.type === 'turn/end');
  const releases: string[] = [],
    sent: string[] = [];
  const device = (id: string, provider = 'codex') => ({
    id,
    name: id,
    status: 'online',
    access: 'ready',
    provider,
  });
  const target = device('new');
  const src: any = {
    rows: new Map([['source', { row }]]),
    localIds: new Set(),
    preferences: { state: { features: { handoff: true } } },
    index: {
      sessions: [row],
      devices: [
        device('old', 'kimi'),
        target,
        { ...device('dead'), status: 'offline' },
        { ...device('busy'), reconnecting: true },
      ],
    },
    ctx: { workspaceRegistry: { list: () => [] } },
    acquire: () => ({ thread: { history, live: true }, done: () => releases.push('done') }),
    loadOlder: async () => {
      history.older.set('1', turn(1));
      history.olderHasMore = false;
      history.project();
    },
    call: async (method: string, p: any) => {
      assert.equal(method, 'forkTo');
      sent.push(p.prompt);
      return { id: 'child', remoteId: 'thread2', deviceId: p.deviceId };
    },
    updateIndex: (index: any) => src.rows.set(sessionId('child'), { row: index.sessions[0] }),
  };
  assert.deepEqual(
    forkTargets(src, 'source').devices.map((d: any) => d.id),
    ['new'],
  );
  const preview = { sessionId: 'source', deviceId: 'new', action: 'forkPreview', atSeq };
  const { revision, count } = await crossFork(src, preview);
  assert.equal(count, 4);
  assert.equal((await crossFork(src, { ...preview, atSeq: undefined, turn: '2' })).last, 'reply2');
  await assert.rejects(crossFork(src, { ...preview, atSeq: atSeq - 1 }), /变化/);
  const write = { ...preview, action: 'forkTo', confirm: 'source', revision, cwd: '/another' };
  await assert.rejects(crossFork(src, { ...write, revision: 'stale' }), /变化/);
  target.status = 'offline';
  await assert.rejects(crossFork(src, write), /不可用/);
  target.status = 'online';
  src.preferences.state.features.handoff = false;
  await assert.rejects(crossFork(src, write), /关闭/);
  src.preferences.state.features.handoff = true;
  assert.equal(sent.length, 0);
  assert.deepEqual(await crossFork(src, write), { id: sessionId('child') });
  assert.equal(releases.length, 6);
  assert.deepEqual(branchText(sent[0]), [
    user('question1'),
    answer('reply1'),
    user('question2'),
    answer('reply2'),
  ]);
});

test('cancel never forks, default calls the provider, cross selection only opens the new workspace once', async () => {
  const calls: string[] = [];
  let result: any = null;
  const fork = trackFork(
    async () => {
      calls.push('original');
      return 'native';
    },
    (id: string) => calls.push(id),
    () => {},
    async () => result,
  );
  const req = {
    sessionId: 'agent-connect-example',
    onCreated: () => assert.fail('unexpected workspace placement'),
  };
  await assert.rejects(fork(req), { name: 'AbortError' });
  assert.deepEqual(calls, []);
  result = undefined;
  await fork(req);
  result = { id: 'cross' };
  await Promise.all([fork(req), fork(req)]);
  assert.equal(await fork({ ...req, atSeq: 0 }), 'cross');
  assert.deepEqual(calls, ['original', 'native', 'cross']);
});

const agent = (id: string, provider: string, name: string, remoteId = id) => ({
  id,
  provider,
  name,
  remoteId,
  access: 'ready',
  status: 'online',
});
function pathFixture() {
  const history = project([turn(1)]);
  const from = { ...row, cwd: '/work/not in recents' };
  const sent: string[] = [];
  const target = { ...agent('new', 'codex', '账号 2 · 办公电脑'), hostName: 'STUDIO.local.' };
  const src: any = {
    rows: new Map([['source', { row: from }]]),
    localIds: new Set(),
    index: {
      sessions: [from, { ...from, deviceId: 'new', cwd: '/other' }],
      devices: [agent('old', 'kimi', 'Studio.local'), target],
    },
    ctx: { workspaceRegistry: { list: () => [] } },
    acquire: () => ({ thread: { history, live: true }, done: () => {} }),
    call: async (method: string, p: any) => {
      assert.equal(method, 'forkTo');
      sent.push(p.cwd);
      return { id: 'child', remoteId: 'fork', deviceId: p.deviceId };
    },
    updateIndex: (index: any) => src.rows.set(sessionId('child'), { row: index.sessions[0] }),
  };
  const preview = { action: 'forkPreview', sessionId: 'source', deviceId: 'new' };
  return { src, from, target, sent, preview };
}

test('remote Kimi and Codex on one machine default to the source path and respect an explicit folder change', async () => {
  const { src, from, sent, preview } = pathFixture();
  const { revision, defaultCwd } = await crossFork(src, preview);
  assert.equal(defaultCwd, from.cwd);
  const write = { ...preview, action: 'forkTo', confirm: 'source', revision };
  await crossFork(src, write);
  await crossFork(src, { ...write, cwd: '/chosen' });
  assert.deepEqual(sent, [from.cwd, '/chosen']);
  from.cwd = '/changed';
  await assert.rejects(crossFork(src, write), /变化/);
  assert.equal(sent.length, 2);
});

test('a different or ambiguous host requires explicit project selection even if recent paths match', async () => {
  const { src, from, target, sent, preview } = pathFixture();
  src.index.sessions[1].cwd = from.cwd;
  const same = await crossFork(src, preview);
  src.index.devices.push(agent('extra', 'kimi', 'studio.local'));
  assert.equal((await crossFork(src, preview)).defaultCwd, undefined);
  src.index.devices.pop();
  target.hostName = 'other.local';
  await assert.rejects(
    crossFork(src, { ...preview, action: 'forkTo', confirm: 'source', revision: same.revision }),
    /变化/,
  );
  const { defaultCwd, revision } = await crossFork(src, preview);
  assert.equal(defaultCwd, undefined);
  const write = { ...preview, revision, action: 'forkTo', confirm: 'source' };
  await assert.rejects(crossFork(src, write), /不可用/);
  await crossFork(src, { ...write, cwd: '/selected' });
  assert.deepEqual(sent, ['/selected']);
  src.index.devices = [agent('old', 'kimi', 'Mac'), agent('new', 'codex', 'Mac')];
  assert.equal((await crossFork(src, preview)).defaultCwd, undefined);
});

test('local agents inherit the DSH session cwd and never a synthetic or missing path', async () => {
  const { src, from, preview } = pathFixture();
  src.index.devices = [
    agent('old', 'kimi-local', 'Kimi', 'localhost'),
    agent('new', 'codex-local', 'Codex', 'localhost'),
  ];
  assert.equal((await crossFork(src, preview)).defaultCwd, from.cwd);
  from.cwd = '/';
  assert.equal((await crossFork(src, preview)).defaultCwd, undefined);
  src.rows.clear();
  src.localIds.add('source');
  const events = seedDialogue(messages);
  let disposed = false;
  src.ctx.get = () => ({
    observeSession: async () => ({
      header: { id: 'source', cwd: '/work/native' },
      cursor: events.length - 1,
      data: { readEvents: async () => events },
      [Symbol.dispose]: () => {
        disposed = true;
      },
    }),
  });
  assert.equal((await crossFork(src, preview)).defaultCwd, '/work/native');
  assert.equal(disposed, true);
});

for (const version of ['0.3', '0.4']) test(`a local fork registers a directory only on confirmation and attaches to its canonical DSH ${version} workspace`, async () => {
  const { src, from, preview } = pathFixture();
  src.index.devices = [agent('old', 'kimi-local', 'Kimi', 'localhost')];
  const registered: string[] = [],
    attached: string[] = [];
  if (version === '0.4') src.ctx.workspaceRegistry.environments = {
    mainDirectory(id: string) {
      assert.equal(id, 'env');
      return '/canonical';
    },
  };
  src.ctx.workspaceRegistry.create = async (path: string) => {
    registered.push(path);
    const location = version === '0.4' ? { defaultEnvironmentId: 'env' } : { path: '/canonical' };
    return { ...location, attachSession: async (id: string) => attached.push(id) };
  };
  src.ctx.get = () => ({
    create: async (header: any) => {
      assert.equal(header.cwd, '/canonical');
      return header;
    },
  });
  src.ctx.agents = { createFromData: async () => ({ dispose: async () => {} }) };
  const input = { ...preview, deviceId: 'dsh' };
  const { revision } = await crossFork(src, input);
  assert.deepEqual(registered, []);
  const child = await crossFork(src, { ...input, action: 'forkTo', confirm: 'source', revision });
  assert.deepEqual(registered, [from.cwd]);
  assert.deepEqual(attached, [child.id]);
});

test('a remote connection to this host only preselects a known DSH project', async () => {
  const { src, from, preview } = pathFixture();
  src.index.devices[0].hostName = hostname();
  const input = { ...preview, deviceId: 'dsh' };
  assert.equal((await crossFork(src, input)).defaultCwd, undefined);
  src.ctx.workspaceRegistry.list = () => [{ path: from.cwd }];
  assert.equal((await crossFork(src, input)).defaultCwd, from.cwd);
});

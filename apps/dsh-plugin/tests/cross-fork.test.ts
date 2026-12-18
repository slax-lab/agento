import assert from 'node:assert/strict';
import test from 'node:test';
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

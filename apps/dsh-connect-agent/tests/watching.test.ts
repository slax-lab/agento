import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { applyState, autoLink, localState, watchSessions } from '../src/watching.mjs';

function board(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  return b;
}
const link = (b: any, id: number, sessionId: string) =>
  b.edit({ ...b.card(id), stage: b.card(id).stage }, { sessionId, deviceId: '', cwd: '/p', label: 'DSH', title: 't' });

test('a linked conversation sets a baseline, then records each new answer without moving the card', (t) => {
  const b = board(t);
  const c = b.add('修复登录', '', null, 'todo');
  link(b, c.id, 's1');
  assert.deepEqual(b.card(c.id).watch, { sessionId: 's1' });
  applyState(b, c.id, 's1', { busy: false, end: 'old', answer: '旧结论' });
  assert.equal(b.card(c.id).watch.result, undefined);
  assert.equal(b.card(c.id).agentReply, undefined);
  applyState(b, c.id, 's1', { busy: true });
  assert.equal(b.card(c.id).watch.busy, true);
  applyState(b, c.id, 's1', { busy: false, end: 'new', answer: '已修复，补了用例' });
  assert.equal(b.card(c.id).watch.result, '已修复，补了用例');
  assert.equal(b.card(c.id).agentReply.text, '已修复，补了用例');
  const rev = b.card(c.id).rev;
  applyState(b, c.id, 's1', { busy: false, end: 'new', answer: '已修复，补了用例' });
  assert.equal(b.card(c.id).rev, rev);
  applyState(b, c.id, 's1', { busy: false, end: 'third', failed: true });
  applyState(b, c.id, 'other', { busy: true });
  // The owner alone moves the card.
  assert.equal(b.card(c.id).stage, 'todo');
  b.tx(() => b.move(b.card(c.id), 'done'));
  applyState(b, c.id, 's1', { busy: true });
  assert.equal(b.card(c.id).stage, 'done');
  b.edit({ ...b.card(c.id) }, null);
  assert.equal(b.card(c.id).watch, undefined);
});

test('an answer never syncs the Feishu task or replies until the owner sends the reviewed text', (t) => {
  const b = board(t);
  b.set('feishu', { enabled: true, dm: true, account: 'a', profile: 'p', feedback: true, dmFeedback: true });
  b.set('inbox', { enabled: true, tasks: true, writeTasks: true, writeComments: true, account: 'a', profile: 'p' });
  const source = { kind: 'message', account: 'a', profile: 'p', message: 'om_1', chat: 'oc_1', dm: true, key: 'a/im/om_1' };
  const c = b.add('看看这个报错', '', source, 'todo');
  b.edit({ ...b.card(c.id), replySource: true }, { sessionId: 's', deviceId: '', cwd: '/p', label: 'DSH', title: 't' });
  applyState(b, c.id, 's', { busy: false, end: null });
  applyState(b, c.id, 's', { busy: true });
  applyState(b, c.id, 's', { busy: false, end: '1', answer: '原因是缓存键' });
  assert.equal(b.card(c.id).stage, 'todo');
  assert.equal(b.q("SELECT * FROM sends WHERE status='waiting'").length, 0);
  b.sendReply(c.id, b.card(c.id).rev, '原因是缓存键，已修复');
  assert.deepEqual(
    b.q("SELECT kind, stage FROM sends WHERE status='waiting'").map((r: any) => [r.kind, r.stage]),
    [['message', 'reply']],
  );
  assert.equal(b.card(c.id).outgoing, '原因是缓存键，已修复');
  assert.throws(() => b.sendReply(b.add('无来源').id, 1, 'x'), /没有可回复/);
  const task = b.add('飞书任务', '', { kind: 'task', account: 'a', profile: 'p', guid: 'g', key: 'k' });
  b.sendReply(task.id, b.card(task.id).rev, '已处理');
  assert.ok(b.q("SELECT 1 FROM sends WHERE card=? AND kind='comment' AND stage='reply'", task.id).length);
});

test('linked conversations keep their baseline across DSH page and events histories', async (t) => {
  const b = board(t);
  const c = b.add('跟踪本机对话', '', null, 'todo');
  link(b, c.id, 'local');
  const life = new AbortController();
  t.after(() => life.abort());
  const ctx = { sessionController: { page: () => ({ records: [] }) } };
  const tick = watchSessions(ctx, b, life.signal);
  await tick();
  assert.equal(b.card(c.id).watch.end, null);
  const controller = {
    events(request: unknown, signal: AbortSignal) {
      assert.equal(this, controller);
      assert.deepEqual(request, { address: { kind: 'session', sessionId: 'local' }, maxMessages: 4 });
      signal.throwIfAborted();
      return {
        records: [
          { event: { type: 'user/message' } },
          { event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '结果' }] } } } },
          { event: { type: 'turn/end', data: { reason: { kind: 'completed' } }, seq: 3 } },
        ],
      };
    },
  };
  await watchSessions({ sessionController: controller }, b, life.signal)();
  assert.equal(b.card(c.id).agentReply.text, '结果');
});

test('local transcripts report the last request and its answer', () => {
  const msg = (type: string, data: any = {}, seq = 0) => ({ event: { type, data, seq } });
  assert.deepEqual(localState([]), { busy: false, end: null });
  assert.deepEqual(localState([msg('user/message')]), { busy: true });
  const done = localState([
    msg('user/message'),
    msg('assistant/message', { message: { content: [{ type: 'text', text: '结论' }] } }),
    msg('turn/end', { reason: { kind: 'completed' } }, 7),
  ]);
  assert.deepEqual(done, { busy: false, end: '7', failed: false, answer: '结论' });
});

test('a shared Agent conversation links the GitHub or quoted Feishu card it is about, quietly', (t) => {
  const b = board(t);
  const gh = b.add('PR #838', '', { kind: 'github', url: 'https://github.com/o/r/pull/838', key: 'github/1' }, 'todo');
  const fs = b.add('线上报错', '', { kind: 'message', message: 'om_q', chat: 'oc_1', key: 'a/im/om_q' }, 'inbox');
  const other = b.add('无关', '', { kind: 'github', url: 'https://github.com/o/r/pull/9', key: 'github/2' });
  const cfg = { deviceId: 'dev', label: 'Kimi' };
  const ids = autoLink(b, {
    m: { chat_id: 'oc_1', reply_to: 'om_q' },
    text: '审查 https://github.com/o/r/pull/838',
    sessionId: 'agent-connect-x',
    cwd: '/wt',
    cfg,
  });
  assert.deepEqual(ids.sort(), [gh.id, fs.id].sort());
  assert.equal(b.card(gh.id).target.watchOnly, true);
  assert.equal(b.card(gh.id).watch.quiet, true);
  assert.equal(b.card(other.id).target, undefined);
  // Already linked cards are not taken over by a later conversation.
  assert.deepEqual(autoLink(b, { m: { chat_id: 'oc_1' }, text: 'https://github.com/o/r/pull/838', sessionId: 'y', cwd: '/wt', cfg }), []);
});

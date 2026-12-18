import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { receive } from '../src/feishu.mjs';
import { Board } from '../src/store.mjs';
import { configure, shareInbox, assignShared, recoverShared } from '../src/sharing.mjs';

const fs = { enabled: true, dm: true, profile: 'a', account: 'acct' };
const full = ['chat', 'create', 'assign', 'execute', 'check'];
const cfg = {
  enabled: true,
  deviceId: 'host',
  model: 'm',
  cwd: '/repo',
  skill: 'ui',
  members: [
    { id: 'ou_a', allow: full },
    { id: 'ou_b', allow: ['chat', 'create'] },
  ],
};
async function setup(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('feishu', fs);
  const replies: string[] = [],
    requests: any[] = [];
  const agent = {
    validate: async () => ({ device: { label: 'agent' } }),
    ask: async (req: any) => {
      requests.push(req);
      req.created({ sessionId: req.previous || 'sid' + requests.length, cwd: '/checkout' });
      return 'reply ' + requests.length;
    },
  };
  const shared = await configure(b, cfg, agent);
  b.set('sharing', shared);
  const life = new AbortController();
  const accept = shareInbox(b, fs, {
    agent: () => agent,
    check: async () => {},
    invoke: async (a: string[]) => replies.push(a.at(-1)!),
    signal: life.signal,
    status: {},
  });
  let seq = 0;
  const send = (content: string, id = 'ou_a', patch = {}) =>
    accept({
      sender_type: 'user',
      sender_id: id,
      chat_type: 'p2p',
      chat_id: 'oc_' + id,
      message_type: 'text',
      message_id: 'om_' + ++seq,
      content,
      ...patch,
    });
  return { send, b, requests, replies, life, shared, agent };
}
test('one DM context per sender, no implicit card, create, assign, check, run and owner review', async (t) => {
  const { b, send, requests, replies } = await setup(t);
  await Promise.all([send('首页'), send('首页改版\n- [ ] 确认布局')]);
  assert.equal(requests[1].previous, 'sid1');
  await send('同事', 'ou_b');
  assert.equal(requests[2].previous, undefined);
  assert.equal(b.list().length, 0);
  await send('创建任务');
  assert.equal(b.card(1).chatId, 'sid1');
  await send('执行 K-1');
  assert.equal(requests.length, 3);
  await send('指派 K-1');
  assert.equal(b.card(1).stage, 'todo');
  assert.match(JSON.stringify(b.history(1)), /飞书成员指派给/);
  await send('勾选 K-1 1');
  assert.equal(b.card(1).checks[0].done, true);
  await send('执行 K-1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 4);
  assert.equal(requests[3].execute, true);
  assert.doesNotMatch(b.card(1).description, /确认布局/);
  assert.match(requests[3].text, /- \[x\] 确认布局/);
  assert.equal(requests[3].previous, undefined);
  assert.equal(b.card(1).run.sessionId, 'sid4');
  assert.equal(b.card(1).stage, 'review');
  assert.match(replies.at(-1)!, /验收/);
  await send('执行 K-1');
  await send('验收 K-1');
  assert.equal(requests.length, 4);
  b.move(b.card(1), 'done', true);
  assert.equal(b.card(1).stage, 'review');
  b.move(b.card(1), 'done', false, new Set([2]));
  assert.equal(b.card(1).stage, 'review');
  b.move(b.card(1), 'done');
  assert.equal(b.card(1).stage, 'done');
  await send('新对话');
  await send('next');
  assert.equal(requests[4].previous, undefined);
});
test('rejects spoofed events, cross-user IDs, replay and missing grants', async (t) => {
  const { b, send, replies, requests } = await setup(t);
  await send('创建任务 abc', 'ou_x');
  await send('创建任务 abc', 'ou_a', { sender_type: 'app' });
  assert.equal(send('创建任务 x', 'ou_a', { chat_type: 'group' }), false);
  assert.equal(b.list().length, 0);
  assert.equal(replies.length, 0);
  for (let i = 0; i < 2; i++) await send('创建任务 abc', 'ou_b', { message_id: 'om_once' });
  assert.equal(b.list().length, 1);
  assert.equal(replies.length, 1);
  await send('查看 K-1');
  assert.match(replies.at(-1)!, /未找到/);
  await send('指派 K-1', 'ou_b');
  assert.equal(b.card(1).assignment, undefined);
  assignShared(b, b.card(1));
  assert.match(JSON.stringify(b.history(1)), /负责人指派给/);
  await send('执行 K-1', 'ou_b');
  assert.equal(requests.length, 0);
  assert.equal(b.card(1).stage, 'todo');
});
test('account, grant and session changes invalidate pending replies', async (t) => {
  const { b, send, replies, life, shared, agent } = await setup(t);
  await assert.rejects(
    configure(b, { ...cfg, revision: shared.revision, members: [{ id: '*', allow: full }] }, agent),
  );
  assert.equal(shareInbox(b, { ...fs, account: 'changed' }, {} as any)({ chat_type: 'p2p' }), false);
  agent.ask = async () => {
    life.abort();
    return 'not sent';
  };
  await send('hi');
  assert.deepEqual(replies, []);
});
test('interrupted execution never restarts or marks complete', async (t) => {
  const { b, send, agent } = await setup(t);
  await send('创建任务 独立工作区');
  await send('指派 K-1');
  agent.ask = async (req) => {
    req.created({ sessionId: 'new' });
    recoverShared(b);
    return 'late';
  };
  await send('执行 K-1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(b.card(1).run.live, false);
  assert.notEqual(b.card(1).stage, 'review');
  assert.match(b.card(1).run.status, /中断/);
});

test('a shared DM is not reimported as a card after disabling sharing', async (t) => {
  const { send, b } = await setup(t);
  await send('帮助', 'ou_a', { message_id: 'om_replay' });
  b.set('sharing', { enabled: false });
  receive(b, fs, {
    content: '帮助',
    sender_type: 'user',
    message_id: 'om_replay',
    chat_id: 'oc_ou_a',
    chat_type: 'p2p',
  });
  assert.equal(b.list().length, 0);
});

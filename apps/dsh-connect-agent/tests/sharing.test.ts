import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { receive } from '../src/feishu.mjs';
import { Board } from '../src/store.mjs';
import { configure, shareInbox, assignShared, recoverShared, classifyDM } from '../src/sharing.mjs';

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
async function setup(t: TestContext, changes = {}, classify: any = undefined) {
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
  const shared = await configure(b, { ...cfg, ...changes }, agent);
  b.set('sharing', shared);
  const life = new AbortController();
  const accept = shareInbox(b, fs, {
    agent: () => agent,
    classify,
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
  await send('指派 K-1');
  assert.equal(b.card(1).stage, 'inbox');
  assert.equal(b.card(1).assignment, undefined);
  b.edit({ ...b.card(1), allowDelegation: true });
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
  b.edit({ ...b.card(1), allowDelegation: true });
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

test('global chat, replacement grants and blocked exceptions work without granting implicit task access', async (t) => {
  const inputs: any[] = [];
  const { send, b, replies, requests, shared, agent } = await setup(
    t,
    {
      semantic: true,
      defaults: ['chat'],
      members: [
        { id: 'ou_task', allow: ['create'] },
        { id: 'ou_off', allow: [] },
      ],
    },
    async (v: any) => {
      inputs.push(v);
      return v.message.includes('请安排') ? 'task' : 'answer';
    },
  );
  await send('请安排一个需求', 'ou_new');
  assert.equal(requests[0].execute, false);
  await send('创建任务 示例', 'ou_new');
  assert.match(replies.at(-1)!, /没有此权限/);
  await send('你好', 'ou_off');
  await send('你好', 'not-open-id');
  await send('你好', 'ou_other', { sender_type: 'app' });
  assert.equal(replies.length, 2);
  assert.equal(inputs.length, 0);
  await send('如何操作？', 'ou_task');
  assert.match(replies.at(-1)!, /没有此权限/);
  await send('请安排导出修复', 'ou_task');
  assert.equal(b.card(1).source.sender, 'ou_task');
  assert.equal(requests.length, 1);
  await assert.rejects(
    configure(
      b,
      { ...shared, defaults: ['execute'], members: [] },
      {
        ...agent,
        validate: async (_: any, write: boolean) => {
          if (write) throw Error('no worktree');
          return { device: { label: 'm' } };
        },
      },
    ),
    /worktree/,
  );
});
test('semantic routing uses sender context, preserves raw DM, prevents replays and has no outbound task side effects', async (t) => {
  const inputs: any[] = [];
  const { send, b, replies, requests } = await setup(
    t,
    { semantic: true, defaults: ['chat', 'create'], members: [] },
    async (v: any) => {
      inputs.push(v);
      return v.message.includes('请安排') ? 'task' : 'answer';
    },
  );
  await send('创建任务 需要哪些权限？');
  await send('能介绍下登录流程吗', 'ou_new');
  assert.equal(b.list().length, 0);
  const text = '请安排首页改版\n- [ ] 确认布局';
  for (let i = 0; i < 2; i++) await send(text, 'ou_new', { message_id: 'om_once' });
  assert.equal(inputs.length, 3);
  assert.deepEqual(inputs[2], { message: text, previous: '能介绍下登录流程吗' });
  assert.equal(requests.length, 2);
  assert.equal(b.list().length, 1);
  const card = b.card(1);
  assert.equal(card.stage, 'inbox');
  assert.equal(card.title, '请安排首页改版');
  assert.equal(card.chatId, 'sid2');
  assert.equal(card.source.message, 'om_once');
  assert.equal(card.checks.length, 1);
  assert.equal(card.assignment, undefined);
  assert.equal(b.q('SELECT * FROM sends').length, 0);
  await send('指派 K-1', 'ou_new');
  assert.equal(b.card(1).assignment, undefined);
  assert.match(replies.at(-1)!, /负责人/);
  assignShared(b, b.card(1));
  assert.equal(b.card(1).stage, 'todo');
  b.set('feishu', { ...fs, replyDone: true });
  b.edit({ ...b.card(1), stage: 'done', replySource: true });
  assert.equal(b.q('SELECT * FROM sends').length, 1);
});
test('uncertain or unavailable classification asks for clarification, no task until confirmed', async (t) => {
  const { send, b, replies, requests } = await setup(t, { semantic: true }, async (v: any) => {
    if (v.message === '导出慢了') return 'clarify';
    throw Error('timeout');
  });
  await send('导出慢了');
  assert.match(replies.at(-1)!, /只回答/);
  await send('只回答');
  assert.equal(requests[0].text, '导出慢了');
  await send('加个开关');
  assert.equal(b.list().length, 0);
  await send('创建任务');
  assert.equal(b.card(1).title, '加个开关');
  assert.equal(b.card(1).source.message, 'om_3');
  await send('创建任务');
  assert.equal(b.list().length, 1);
});
test('revocation during intent detection prevents any reply or card', async (t) => {
  const { b, send, replies } = await setup(t, { semantic: true }, async (): Promise<string> => {
    b.set('sharing', { enabled: false, revision: 'revoked' });
    return 'task';
  });
  await send('做个任务');
  assert.equal(replies.length, 0);
  assert.equal(b.list().length, 0);
});
test('intent model has no tools and rejects injected actions, malformed and incomplete replies', async () => {
  let answer = '{"intent":"task"}',
    finish = 'stop';
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'local', model: 'demo' }) },
    llm: {
      prepareCall: ({ model }: any) => {
        assert.equal(model, 'demo');
        return {
          async *stream(opts: any) {
            assert.equal(opts.tools, undefined);
            assert.deepEqual(JSON.parse(opts.messages[0].content[0].text), { message: '请处理' });
            yield { type: 'text-delta', index: 0, text: answer };
            yield { type: 'finish', reason: { kind: finish } };
          },
        };
      },
    },
  };
  const classify = () => classifyDM(ctx, { message: '请处理' }, new AbortController().signal);
  assert.equal(await classify(), 'task');
  for (answer of ['{"intent":"execute"}', '{"intent":"task","title":"secret"}', 'null', 'malformed'])
    await assert.rejects(classify());
  finish = 'length';
  answer = '{"intent":"task"}';
  await assert.rejects(classify());
});

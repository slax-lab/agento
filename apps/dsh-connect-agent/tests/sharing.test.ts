import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { groupRouter } from '../src/mentions.mjs';
import { receive, send as sendReply } from '../src/feishu.mjs';
import { Board } from '../src/store.mjs';
import { configure, shareInbox, assignShared, recoverShared } from '../src/sharing.mjs';

const fs = { enabled: true, dm: true, profile: 'a', account: 'acct' };
const full = ['chat', 'create', 'assign', 'execute', 'check'];
const cfg = {
  enabled: true,
  deviceId: 'host',
  sessionOnly: false,
  model: 'm',
  cwd: '/repo',
  skill: 'ui',
  members: [
    { id: 'ou_a', allow: full },
    { id: 'ou_b', allow: ['chat', 'create'] },
  ],
};
async function setup(t: TestContext, changes = {}) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('feishu', fs);
  const replies: string[] = [],
    requests: any[] = [];
  const agent = {
    isolatedChat: true,
    setupTools: async () => {},
    sessionOnly: true,
    validate: async () => ({ device: { label: 'agent' } }),
    ask: async (req: any) => {
      requests.push(req);
      req.created({
        sessionId: req.previous || 'sid' + requests.length,
        cwd: req.previousCwd || (req.worktree ? '/checkout-' + requests.length : req.config.cwd),
      });
      // Simulate the selected Agent's typed calls. No production code parses commands.
      const input = req.text.split('\n')[0];
      const match = /^(指派|执行|勾选) K-(\d+)(?: (\d+))?$/.exec(input);
      if (match)
        req.tool?.({
          action: match[1] === '指派' ? 'assign' : match[1] === '执行' ? 'execute' : 'check',
          taskId: match[2],
          item: match[3],
          kind: 'review',
        });
      if (input.startsWith('创建任务'))
        req.tool?.({
          action: 'create_task',
          title: input.slice(4).trim() || '首页改版',
          ...(!input.slice(4) && {
            checks: '确认布局',
            description: requests.at(-2)?.text.includes('首页报错') ? '首页报错' : '',
          }),
        });
      return 'reply ' + requests.length;
    },
  };
  const shared = await configure(b, { ...cfg, ...changes }, agent);
  b.set('sharing', shared);
  const life = new AbortController();
  const accept = shareInbox(b, fs, {
    agent: () => agent,
    check: async () => {},
    invoke: async (a: string[]) => a[0] === 'im' && replies.push(a.at(-1)!),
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
  assert.equal(requests.length, 6);
  await send('指派 K-1');
  assert.equal(b.card(1).stage, 'todo');
  assert.match(JSON.stringify(b.history(1)), /飞书成员指派给/);
  await send('勾选 K-1 1');
  assert.equal(b.card(1).checks[0].done, true);
  await send('执行 K-1');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.filter((r) => r.execute).length, 1);
  const execution = requests.find((r) => r.execute);
  assert.doesNotMatch(b.card(1).description, /确认布局/);
  assert.match(execution.text, /- \[x\] 确认布局/);
  assert.equal(execution.previous, undefined);
  assert.equal(b.card(1).run.sessionId, 'sid' + (requests.indexOf(execution) + 1));
  assert.equal(b.card(1).stage, 'todo');
  assert.equal(b.card(1).run.status, 'Agent 已回复');
  assert.ok(b.card(1).agentReply.text);
  assert.match(replies.at(-1)!, /负责人确认/);
  await send('执行 K-1');
  await send('验收 K-1');
  assert.equal(requests.filter((r) => r.execute).length, 1);
  b.move(b.card(1), 'done', true);
  assert.equal(b.card(1).stage, 'todo');
  b.move(b.card(1), 'done', false, new Set([2]));
  assert.equal(b.card(1).stage, 'todo');
  b.move(b.card(1), 'done');
  assert.equal(b.card(1).stage, 'done');
  await send('新对话');
  await send('next');
  assert.equal(requests.at(-1).previous, undefined);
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
  assert.equal(
    requests.some((r) => r.execute),
    false,
  );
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
  const original = agent.ask;
  agent.ask = async (req) => {
    if (!req.execute) return original(req);
    req.created({ sessionId: 'new', cwd: '/checkout-new' });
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

test('a topic serializes different speakers, scopes their tools separately and never leaks into DMs', async (t) => {
  const { send, requests, b } = await setup(t, {
    groupMentions: true,
    defaults: ['chat'],
    members: [
      { id: 'ou_a', name: 'Alex', allow: full },
      { id: 'ou_off', allow: [] },
    ],
  });
  const topic = { chat_type: 'group', chat_id: 'oc_same', thread_id: 'omt_1', verifiedMention: true };
  await Promise.all([
    send('hello', 'ou_a', topic),
    send('创建任务 forbidden', 'ou_b', topic),
    send('hi', 'ou_off', topic),
  ]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].speaker.name, 'Alex');
  assert.equal(requests[1].speaker.openId, 'ou_b');
  assert.equal(requests[1].previous, 'sid1');
  assert.equal(requests[1].tool, undefined);
  assert.equal(b.list().length, 0);
  await send('创建任务 test', 'ou_a', topic);
  assert.equal(b.card(1).source.sender, 'ou_a');
  assert.equal(b.card(1).source.threadId, 'omt_1');
  await send('dm', 'ou_a');
  await send('other', 'ou_a', { ...topic, thread_id: 'omt_2' });
  assert.deepEqual(
    requests.slice(-2).map((x) => x.previous),
    [undefined, undefined],
  );
  assert.equal(b.q('SELECT * FROM shared_checkouts').length, 0);
});
test('direct run lets executors work in their own checkout while chat-only members stay in chat', async (t) => {
  const plain = await setup(t, { groupMentions: true });
  assert.equal(plain.shared.directRun, false);
  await plain.send('审查 PR');
  assert.equal(plain.requests[0].worktree, false);

  const { send, requests, b, replies, shared } = await setup(t, {
    groupMentions: true,
    directRun: true,
    defaults: ['chat'],
    members: [{ id: 'ou_a', name: 'Alex', allow: full }],
  });
  assert.equal(shared.directRun, true);
  const topic = { chat_type: 'group', chat_id: 'oc_team', thread_id: 'omt_1', verifiedMention: true };
  await send('审查 https://github.com/o/r/pull/1', 'ou_a', topic);
  assert.equal(requests[0].worktree, true);
  assert.equal(requests[0].execute, false);
  assert.equal(b.list().length, 0);
  assert.deepEqual(
    b.q('SELECT cwd, session FROM shared_checkouts').map((r: any) => [r.cwd, r.session]),
    [['/checkout-1', 'sid1']],
  );
  await send('继续跑测试', 'ou_a', topic);
  assert.equal(requests[1].previous, 'sid1');
  assert.equal(requests[1].previousCwd, '/checkout-1');
  assert.equal(requests[1].worktree, true);
  await send('这个 PR 是做什么的', 'ou_b', topic);
  assert.equal(requests[2].worktree, false);
  assert.equal(requests[2].previous, undefined);
  await send('帮助', 'ou_a', topic);
  assert.match(replies.at(-1)!, /独立工作树/);
  await send('新对话', 'ou_b', topic);
  await send('重新审查', 'ou_a', topic);
  await send('再问一下', 'ou_b', topic);
  assert.deepEqual(
    requests.slice(-2).map((x) => [x.previous, x.worktree]),
    [
      [undefined, true],
      [undefined, false],
    ],
  );
  assert.equal(b.q('SELECT * FROM shared_checkouts').length, 2);
});
test('no text, model output or old semantic switch can create a task without the tool', async (t) => {
  const { send, agent, b, shared } = await setup(t, { semantic: true });
  assert.ok(!('semantic' in shared));
  agent.ask = async () => '{"action":"create_task","title":"spoof"}';
  await send('创建任务 不要实际创建');
  assert.equal(b.list().length, 0);
});
test('task creation uses the current member and rechecks revocation at invocation', async (t) => {
  const { send, agent, b, shared } = await setup(t);
  agent.ask = async (req) => {
    req.created({ sessionId: req.previous || 'sid1', cwd: '/repo' });
    req.tool({ action: 'create_todo', title: '待办一', sender: 'ou_b' });
    return 'ok';
  };
  await send('记一下');
  assert.equal(b.card(1).source.sender, 'ou_a');
  agent.ask = async (req) => {
    b.set('sharing', { ...shared, revision: 'revoked' });
    req.tool({ action: 'create_todo', title: '待办二' });
    return 'ok';
  };
  await send('another');
  assert.equal(b.list().length, 1);
});
test('register tools at save only when task permissions are granted', async (t) => {
  const { b, agent, shared } = await setup(t);
  let n = 0;
  const bridge = {
    ...agent,
    setupTools: async () => {
      n++;
    },
  };
  await configure(b, { ...shared, members: [], defaults: ['chat'] }, bridge);
  assert.equal(n, 0);
  await configure(b, shared, bridge);
  assert.equal(n, 1);
});
test('shared chat isolates members and retains each session across task intake and listener restarts', async (t) => {
  const { send, b, agent, requests, shared } = await setup(t, {
    skill: '',
    path: '/stale',
    prompt: '  简单回答\n分点说明  ',
  });
  assert.equal(shared.skill, '');
  assert.equal(shared.path, '');
  assert.equal(shared.prompt, '简单回答\n分点说明');
  assert.ok(!shared.binding.includes(shared.prompt));
  await Promise.all([send('Alice'), send('Bob', 'ou_b')]);
  const a = requests.findIndex((x) => x.text === 'Alice') + 1;
  const z = requests.findIndex((x) => x.text === 'Bob') + 1;
  assert.notEqual(a, z);
  await send('创建任务 处理');
  assignShared(b, b.card(1));
  assert.equal(b.card(1).assignment, 'agent');
  const restart = shareInbox(b, fs, {
    agent: () => agent,
    signal: new AbortController().signal,
    check: async () => {},
    invoke: async () => {},
    status: {},
  });
  for (const [sender, num] of [
    ['ou_a', a],
    ['ou_b', z],
  ] as const) {
    await restart({
      chat_type: 'p2p',
      chat_id: 'oc_' + sender,
      sender_id: sender,
      message_id: 'om_restart' + sender,
      content: 'continue',
    });
    assert.equal(requests.at(-1).previous, 'sid' + num);
    assert.equal(requests.at(-1).previousCwd, '/repo');
  }
  await send('新对话');
  await send('换个话题');
  assert.equal(requests.at(-1).previous, undefined);
  assert.equal(requests.at(-1).previousCwd, undefined);
  assert.equal(b.q('SELECT session FROM shared_chats').length, 3);
  await assert.rejects(configure(b, { ...shared, prompt: 'x'.repeat(6001) }, agent), /6000/);
  await assert.rejects(configure(b, shared, { ...agent, isolatedChat: false }), /0.4.99/);
});
test('legacy chat does not resume in source and duplicate checkout fails before model input', async (t) => {
  const { send, b, agent, requests, shared, replies } = await setup(t);
  b.set('shared/' + JSON.stringify([shared.revision, 'ou_a', 'oc_ou_a']), { sessionId: 'legacy' });
  await send('hello');
  assert.equal(requests[0].previous, undefined);
  let sent = false;
  agent.ask = async (req: any) => {
    req.created({ sessionId: 'duplicate', cwd: '/checkout-1' });
    sent = true;
    return 'not reached';
  };
  await send('hello', 'ou_b');
  assert.equal(sent, false);
  assert.equal(b.q('SELECT * FROM shared_checkouts').length, 0);
  assert.match(replies.at(-1)!, /未成功/);
  agent.isolatedChat = false;
  await send('more');
  assert.equal(sent, false);
  assert.match(replies.at(-1)!, /更新/);
});

test('verified group mentions open a topic per request, keep the original chat and isolate each sender and DM', async (t) => {
  const { b, agent, requests, send, life, shared, replies } = await setup(t, { groupMentions: true });
  const patched: string[][] = [],
    sent: string[][] = [],
    collected: string[] = [],
    jobs: any[] = [];
  const status: any = {};
  const accept = shareInbox(b, fs, {
    agent: () => agent,
    check: async () => {},
    status,
    invoke: async (args: string[]) => {
      if (args[1] === 'GET' && args[2].endsWith('/om_root'))
        return {
          items: [
            {
              message_id: 'om_root',
              chat_id: 'oc_team',
              msg_type: 'text',
              body: { content: '{"text":"话题内容"}' },
            },
          ],
        };
      const own = /\/(om_reply\d+)$/.exec(args[2] || '');
      if (args[1] === 'GET' && own) return { items: [{ message_id: own[1], thread_id: 'omt_' + own[1] }] };
      if (args[1] === 'PATCH') patched.push(args);
      if (args[0] === 'im') return { message_id: 'om_reply' + sent.push(args) };
    },
    signal: life.signal,
  });
  const items = new Map();
  const route = groupRouter({
    resolveBot: async () => 'ou_bot',
    signal: life.signal,
    status,
    invoke: async (args: string[]) => {
      assert.equal(args[1], 'GET');
      return { items: [items.get(args[2].split('/').pop())] };
    },
    accept: (m: any) => jobs.push(accept(m)),
    collect: (m: any) => collected.push(m.message_id),
  });
  let seq = 0;
  async function post(question: string, chat = 'oc_team', sender = 'ou_a', target = 'ou_bot', edits = {}) {
    const message_id = 'om_group' + ++seq;
    const item = {
      message_id,
      chat_id: chat,
      sender: { id: sender, sender_type: 'user' },
      msg_type: 'text',
      mentions: target ? [{ id: target, name: '机器人', key: '@_user_1' }] : [],
      body: { content: JSON.stringify({ text: '@_user_1 ' + question }) },
      ...edits,
    };
    const event = {
      message_id,
      chat_id: chat,
      chat_type: 'group',
      sender_id: sender,
      message_type: 'text',
      content: '@机器人 ' + question,
    };
    items.set(message_id, item);
    await route(event);
    await Promise.all(jobs);
    return event;
  }
  await post('手打名字', 'oc_team', 'ou_a', '');
  await post('同名', 'oc_team', 'ou_a', 'ou_other');
  await post('假冒', 'oc_team', 'ou_a', 'ou_bot', { sender: { id: 'ou_a', sender_type: 'app' } });
  await post('禁用', 'oc_team', 'ou_blocked');
  await post('已撤回', 'oc_team', 'ou_a', 'ou_bot', { deleted: true, updated: true });
  await post('跨群', 'oc_team', 'ou_a', 'ou_bot', { chat_id: 'oc_wrong' });
  assert.equal(collected.length, 2);
  assert.equal(sent.length, 0);
  assert.equal(requests.length, 0);
  await send('私聊');
  assert.deepEqual(JSON.parse(replies[0]).body.elements[0], { tag: 'markdown', content: 'reply 1' });
  const first = await post('你好');
  await route(first);
  await Promise.all(jobs);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('interactive'));
  assert.ok(sent[0].includes(first.message_id));
  assert.ok(sent[0].includes('--reply-in-thread'));
  assert.match(sent[0].at(-1)!, /正在处理/);
  const card = JSON.parse(JSON.parse(patched.at(-1)!.at(-1)!).content);
  assert.deepEqual(card.body.elements[0], { tag: 'markdown', content: 'reply 2' });
  assert.equal(requests[1].previous, undefined);
  assert.equal(requests[1].text, '你好');
  await post('继续', 'oc_team', 'ou_a', 'ou_bot', { thread_id: 'omt_om_reply1' });
  assert.equal(requests[2].previous, 'sid2');
  await post('另一群', 'oc_2');
  await post('另一人', 'oc_team', 'ou_b');
  assert.equal(requests[3].previous, undefined);
  assert.equal(requests[4].previous, undefined);
  await send('私聊继续');
  assert.equal(requests[5].previous, 'sid1');
  assert.ok(sent.every((args) => args.includes('--reply-in-thread')));
  const topic = { updated: true, thread_id: 'omt_topic', root_id: 'om_root' };
  const groupHelp = await post('帮助', 'oc_team', 'ou_a', 'ou_bot', { updated: true });
  const topicHelp = await post('帮助', 'oc_team', 'ou_a', 'ou_bot', {
    ...topic,
    body: { content: JSON.stringify({ text: '@_user_1 创建任务 后来的编辑' }) },
  });
  await route(topicHelp);
  await Promise.all(jobs);
  assert.equal(sent.filter((args) => args.includes(topicHelp.message_id)).length, 1);
  assert.ok(sent.at(-2)?.includes(groupHelp.message_id));
  assert.ok(sent.at(-2)?.includes('--reply-in-thread'));
  assert.ok(sent.at(-1)?.includes('--reply-in-thread'));
  assert.match(sent.at(-1)!.at(-1)!, /我的任务/);
  assert.equal(b.list().length, 0);
  assert.equal(requests.length, 6);
  await post('话题问题', 'oc_team', 'ou_a', 'ou_bot', topic);
  await post('追问', 'oc_team', 'ou_a', 'ou_bot', topic);
  await post('不同话题', 'oc_team', 'ou_a', 'ou_bot', { ...topic, thread_id: 'omt_other' });
  await post('群里继续');
  assert.deepEqual(
    requests.slice(6).map((req) => req.previous),
    [undefined, 'sid7', undefined, undefined],
  );
  const task = await post('创建任务 需求', 'oc_team', 'ou_a', 'ou_bot', topic);
  const cfg = { ...fs, replyDone: true, groups: [{ id: 'oc_team', name: '群', words: '需求' }] };
  receive(b, cfg, task);
  assert.equal(b.list().length, 1);
  assert.equal(b.card(1).source.dm, false);
  assert.equal(b.card(1).source.message, task.message_id);
  assert.equal(b.card(1).chatId, 'sid7');
  assert.match(b.card(1).description, /话题内容/);
  assert.equal(b.card(1).source.threadId, topic.thread_id);
  b.set('feishu', { ...cfg, groups: [] });
  b.edit({ ...b.card(1), replySource: true, stage: 'done' });
  const item = b.q("SELECT * FROM sends WHERE status='waiting'")[0];
  const invoke = async (args: string[]) => sent.push(args);
  await sendReply(b, { ...cfg, groups: [] }, item, invoke, 'user');
  assert.ok(sent.at(-1)?.includes('interactive'));
  assert.ok(sent.at(-1)?.includes(task.message_id));
  assert.ok(sent.at(-1)?.includes('--reply-in-thread'));
  await post('独立提问', 'oc_team', 'ou_a', 'ou_bot', { ...topic, root_id: 'om_unreadable' });
  assert.equal(requests.at(-1)!.text, '独立提问');
  b.set('sharing', { ...shared, groupMentions: false });
  await assert.rejects(sendReply(b, cfg, item, invoke, 'user'), /共享授权/);
  assert.equal(status.sharing, '已回复');
});
test('topic mentions work without a literal @ and structured events need no history permission', async () => {
  const received: any[] = [];
  let lookups = 0;
  const route = groupRouter({
    resolveBot: async () => 'ou_bot',
    signal: new AbortController().signal,
    status: {},
    invoke: async () => {
      lookups++;
      return {
        items: [
          {
            message_id: 'om_old',
            chat_id: 'oc_a',
            msg_type: 'post',
            sender: { id: 'ou_a', sender_type: 'user' },
            mentions: [{ id: 'ou_bot' }],
            thread_id: 'omt_old',
            updated: true,
          },
        ],
      };
    },
    accept: (m: any) => received.push(m),
    collect: () => {},
  });
  const event = {
    type: 'im.message.receive_v1',
    chat_type: 'group',
    chat_id: 'oc_a',
    message_type: 'post',
    message_id: 'om_old',
    sender_id: 'ou_a',
    content: '帮助',
  };
  await route(event);
  const current = {
    ...event,
    message_id: 'om_new',
    sender_type: 'user',
    thread_id: 'omt_new',
    mentions: [{ id: { open_id: 'ou_bot' } }],
  };
  await route(current);
  await route({ ...current, mentions: [{ id: 'ou_other' }] });
  await route({ ...current, deleted: true });
  await route({ ...current, sender_type: 'bot' });
  assert.equal(lookups, 1);
  assert.deepEqual(
    received.map((m) => [m.content, m.thread_id]),
    [
      ['帮助', 'omt_old'],
      ['帮助', 'omt_new'],
    ],
  );
});
test('group routing skips ordinary traffic and never trusts an unverified @name on lookup failure', async () => {
  const status: any = {};
  let reads = 0,
    collected = 0;
  const route = groupRouter({
    resolveBot: async () => 'ou_bot',
    signal: new AbortController().signal,
    status,
    invoke: async () => {
      reads++;
      throw Error('permission');
    },
    accept: () => assert.fail(),
    collect: () => collected++,
  });
  const e = {
    message_id: 'om_1',
    sender_id: 'ou_a',
    chat_id: 'oc_a',
    chat_type: 'group',
    message_type: 'text',
    content: '需求',
  };
  await route(e);
  assert.equal(reads, 0);
  assert.equal(collected, 1);
  await route({ ...e, content: '@机器人 需求' });
  assert.equal(reads, 1);
  assert.equal(collected, 1);
  assert.match(status.sharing, /验证失败/);
});
test('same directory permits separate sessions but never cross-member reuse, even after reset', async (t) => {
  const { send, agent, requests, b, replies } = await setup(t, { sessionOnly: true, skill: '' });
  let force = false;
  agent.ask = async (req: any) => {
    requests.push(req);
    req.created({ sessionId: force ? 's1' : req.previous || 's' + requests.length, cwd: '/repo' });
    return 'ok';
  };
  await send('1');
  await send('2', 'ou_b');
  await send('3');
  await send('4', 'ou_b');
  assert.deepEqual(
    requests.map((x) => x.previous),
    [undefined, undefined, 's1', 's2'],
  );
  await send('新对话');
  force = true;
  await send('5');
  assert.match(replies.at(-1)!, /未成功/);
  assert.equal(b.q('select * from shared_chats').length, 2);
  assert.equal(b.q('select * from shared_checkouts').length, 0);
});

test('changing a shared workspace changes the channel binding and needs a compatible bridge', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('feishu', fs);
  const agent = { isolatedChat: true, validate: async () => ({ device: { label: 'test' } }) };
  const input = { ...cfg, additionalDirs: ['/library'] };
  await assert.rejects(configure(b, input, agent), /更新/);
  const legacy = { ...agent, multiProject: true, sessionOnly: true };
  await assert.rejects(configure(b, input, legacy), /0.4.122/);
  const bridge = { ...legacy, setupTools: async () => {} };
  const first = await configure(b, input, bridge);
  const second = await configure(b, { ...input, additionalDirs: ['/other'] }, bridge);
  assert.deepEqual(first.additionalDirs, ['/library']);
  assert.notEqual(first.binding, second.binding);
});

test('only new sharing configurations default to the highest live mode, preserving grants and legacy choices', async (t) => {
  const { b, shared, agent } = await setup(t);
  const bridge = {
    ...agent,
    runtimePermissions: true,
    options: async () => ({ preferredPermission: 'auto' }),
  };
  const old = await configure(b, { ...shared, prompt: 'new' }, bridge);
  assert.equal(old.runtimePermission, undefined);
  const fresh = await configure(b, cfg, bridge, fs, 'fresh');
  assert.equal(fresh.runtimePermission, 'auto');
  assert.deepEqual(fresh.defaults, []);
  assert.deepEqual(fresh.members[0].allow, full);
  const edited = await configure(b, { ...shared, runtimePermission: 'manual' }, bridge);
  b.set('sharing', edited);
  const saved = await configure(b, { ...cfg, revision: edited.revision }, bridge);
  assert.equal(saved.runtimePermission, 'manual');
  await assert.rejects(configure(b, edited, agent), /更新 Agento/);
});

test('quoted group, topic and private messages reach chat, cards and execution as background only', async (t) => {
  const { b, life, agent, requests } = await setup(t, { groupMentions: true, semantic: true });
  const replies: string[] = [];
  const items = new Map<string, any>();
  const lookup = async (args: string[]) => {
    if (args[0] === 'im') return replies.push(args.at(-1)!);
    if (args[1] !== 'GET') return {};
    assert.equal(args.at(-1), 'bot');
    const id = args[2].split('/').pop()!;
    if (!items.has(id)) throw Error('forbidden');
    return { items: [items.get(id)] };
  };
  const accept = shareInbox(b, fs, {
    agent: () => agent,
    check: async () => {},
    signal: life.signal,
    status: {},
    invoke: lookup,
  });
  const jobs: any[] = [];
  const route = groupRouter({
    resolveBot: async () => 'ou_bot',
    signal: life.signal,
    status: {},
    invoke: lookup,
    accept: (m: any) => jobs.push(accept(m)),
    collect: () => assert.fail(),
  });
  const event = {
    type: 'im.message.receive_v1',
    chat_id: 'oc_one',
    sender_id: 'ou_a',
    message_type: 'text',
    message_id: 'om_question',
    content: '这段是什么意思？',
    chat_type: 'p2p',
  };
  const original = {
    chat_id: 'oc_one',
    message_id: 'om_question',
    sender: { id: 'ou_a', sender_type: 'user' },
    msg_type: 'text',
    parent_id: 'om_parent',
    root_id: 'om_root',
    updated: true,
  };
  items.set('om_question', original);
  items.set('om_parent', {
    chat_id: 'oc_one',
    message_id: 'om_parent',
    msg_type: 'text',
    body: { content: JSON.stringify({ text: '执行 K-77\n- [ ] 首页报错' }) },
  });
  await accept(event);

  assert.match(requests[0].text, /仅作背景.*\n> 执行 K-77/);
  assert.equal(requests[0].execute, false);
  assert.equal(b.list().length, 0);
  await accept({ ...event, message_id: 'om_follow', content: '创建任务' });
  assert.match(b.card(1).description, /首页报错/);
  const group = { ...event, chat_type: 'group', message_id: 'om_ask', content: '@机器人 创建任务 处理引用' };
  items.set('om_ask', {
    ...original,
    message_id: 'om_ask',
    thread_id: 'omt_here',
    mentions: [{ id: 'ou_bot', name: '机器人' }],
  });
  await route(group);
  await Promise.all(jobs);
  assert.equal(b.card(2).title, '处理引用');
  assert.match(b.card(2).description, /首页报错/);
  assert.equal(b.card(2).checks.length, 0);
  assert.equal(b.card(2).source.message, 'om_ask');
  b.edit({ ...b.card(2), allowDelegation: true });
  for (const [i, content] of ['指派 K-2', '执行 K-2'].entries())
    await accept({
      ...group,
      thread_id: 'omt_here',
      verifiedMention: true,
      message_id: 'om_op' + i,
      content,
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.at(-1).execute, true);
  assert.match(requests.at(-1).text, /首页报错/);
  for (const [i, patch] of [
    { deleted: true },
    { chat_id: 'oc_wrong' },
    { thread_id: 'omt_wrong' },
  ].entries()) {
    items.set('om_parent', {
      ...items.get('om_parent'),
      ...patch,
      deleted: i === 0,
      chat_id: i === 1 ? 'oc_wrong' : 'oc_one',
    });
    await accept({
      ...group,
      content: '分析一下',
      thread_id: 'omt_here',
      verifiedMention: true,
      message_id: 'om_err' + i,
      reply_to: 'om_parent',
    });
    assert.match(replies.at(-1)!, /无法读取引用/);
  }
  assert.equal(requests.length, 6);
  await accept({ ...event, message_id: 'om_unknown', reply_to: 'om_forbidden' });
  assert.match(replies.at(-1)!, /无法读取引用/);
  assert.equal(requests.length, 6);
});

test('Feishu rich text, linked text and card quotes include readable content without actions', async () => {
  const { quotedMessage } = await import('../src/quoted-message.mjs');
  const m = { message_id: 'om_new', chat_id: 'oc_chat', reply_to: 'om_prior' };
  const quote = (msg_type: string, body: any) =>
    quotedMessage(
      m,
      async () => ({
        items: [
          {
            message_id: m.reply_to,
            chat_id: m.chat_id,
            msg_type,
            body: { content: JSON.stringify(body) },
          },
        ],
      }),
      new AbortController().signal,
    );
  assert.equal(
    await quote('post', {
      zh_cn: {
        title: '公告',
        content: [
          [
            { tag: 'text', text: '看这里' },
            { tag: 'a', text: '文档', href: 'https://example.com' },
          ],
        ],
      },
    }),
    '公告\n看这里文档 https://example.com',
  );
  assert.equal(
    await quote('interactive', {
      header: { title: { content: '机器人' } },
      body: {
        elements: [
          { tag: 'markdown', content: '**结论**' },
          { tag: 'button', text: '删除' },
        ],
      },
    }),
    '机器人\n**结论**',
  );
  assert.ok((await quote('text', { text: '字'.repeat(8000) }))!.length <= 6000);
});

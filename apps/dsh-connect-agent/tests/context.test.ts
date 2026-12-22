import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { syncTasks, send } from '../src/feishu.mjs';
import { taskText, assignmentText } from '../src/task-context.mjs';
import { launch } from '../src/runner.mjs';
import { inboxScopes, hasAccess } from '../src/inbox.mjs';
import { botReply } from '../src/bot-reply.mjs';
const cfg = {
  enabled: true,
  tasks: true,
  readComments: true,
  writeComments: true,
  writeTasks: true,
  profile: 'p',
  account: 'acct',
};
const user = 'ou_me';
async function setup(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('inbox', cfg);
  const task = {
    guid: 'one',
    summary: '结算',
    description: '原始需求',
    start: { timestamp: '1800000000000' },
    due: { timestamp: '1800000300000' },
    members: [{ role: 'assignee', id: user, name: '张三' }],
    creator: { name: '李四', id: 'ou_creator' },
    attachments: [{ name: '附件.png' }],
    subtask_count: 2,
    completed_at: '0',
  };
  const first = { id: '1', content: '请验证', creator: { name: '李四' }, created_at: '500' };
  const reply = { ...first, id: '2', content: '已验证', created_at: '800', reply_to_comment_id: '1' };
  const invoke = async (a: string[]) => {
    if (a[0] === 'task')
      return a[2] === 'get' ? { task } : { items: task.completed_at === '0' ? [task] : [] };
    assert.equal(a[1], 'GET');
    assert.equal(a[2], '/open-apis/task/v2/comments');
    const params = JSON.parse(a.at(-1)!);
    assert.equal(params.resource_id, 'one');
    assert.equal(params.direction, 'desc');
    return params.page_token ? { items: [first] } : { items: [reply], page_token: '2', has_more: true };
  };
  await syncTasks(b, cfg, invoke, user);
  return { b, task, invoke, first, reply };
}
test('sync keeps original details, local edits and a paginated, replaceable discussion', async (t) => {
  const { b, task, invoke, first } = await setup(t);
  const c = b.card(1);
  assert.deepEqual(
    c.source.comments.map((x: any) => x.id),
    ['1', '2'],
  );
  await syncTasks(b, cfg, invoke, user);
  assert.equal(b.card(1).rev, c.rev);
  b.edit({ ...c, title: '本地标题', description: '本地详情' });
  task.description = '新的说明';
  task.summary = '飞书新标题';
  await syncTasks(b, cfg, invoke, user);
  const text = assignmentText(b.card(1), { supplement: '验收标准' });
  for (const key of [
    '本地标题',
    '本地详情',
    '新的说明',
    '飞书新标题',
    '张三',
    '李四',
    '开始',
    '截止',
    '附件.png',
    '子任务',
    '回复 #1',
    '已验证',
    '验收标准',
  ])
    assert.ok(text.includes(key), key);
  assert.doesNotMatch(taskText(b.card(1), { external: true }), /已验证|新的说明/);
  await assert.rejects(
    syncTasks(
      b,
      cfg,
      async (a: string[]) => {
        if (a[0] === 'api') throw Error();
        return invoke(a);
      },
      user,
    ),
    /评论/,
  );
  assert.equal(b.card(1).source.comments.length, 2);
  first.content = '编辑后';
  await syncTasks(b, cfg, async (a: string[]) => (a[0] === 'api' ? { items: [first] } : invoke(a)), user);
  assert.equal(b.card(1).source.comments.length, 1);
  assert.equal(b.card(1).source.comments[0].content, '编辑后');
});
test('dispatch preview matches new remote prompt with and without comments', async (t) => {
  for (const includeComments of [false, true]) {
    const { b } = await setup(t);
    const c = b.card(1);
    const v = {
      id: c.id,
      rev: c.rev,
      deviceId: 'd',
      cwd: '/r',
      label: 'Codex',
      includeComments,
      supplement: '补充验收 @test',
    };
    const out = await launch(
      { get: () => ({}), sessionController: { create: async () => ({ sessionId: 'draft' }) } },
      b,
      v,
    );
    assert.equal(out.text, '[Kanban K-1] ' + assignmentText(c, v));
    assert.equal(out.text.includes('已验证'), includeComments);
    assert.match(out.text, /补充验收 ＠test/);
    assert.doesNotMatch(b.card(1).description, /验收/);
  }
});
test('write access and per-card approval are independent, stale stages and external changes do not echo', async (t) => {
  const { b, invoke, task } = await setup(t);
  assert.ok(inboxScopes(cfg).includes('task:comment:write'));
  assert.ok(!hasAccess({ user, available: true, scope: 'task:task:write task:comment:read' }, cfg));
  const item = () => b.q("select * from sends where kind='comment' and status='waiting'")[0];
  b.edit({ ...b.card(1), stage: 'todo' });
  assert.equal(item(), undefined);
  b.set('inbox', { ...cfg, writeComments: false });
  assert.throws(() => b.edit({ ...b.card(1), stageComments: true }), /授权/);
  b.set('inbox', cfg);
  b.edit({ ...b.card(1), stage: 'active', stageComments: true });
  const active = item();
  const posts: any[] = [];
  const post = async (a: string[]) => {
    if (a[0] === 'task') return invoke(a);
    assert.equal(a[1], 'POST');
    posts.push(JSON.parse(a.at(-1)!));
    return { comment: { id: 'p' } };
  };
  await assert.rejects(send(b, { ...cfg, account: 'other' }, active, post, user));
  await assert.rejects(send(b, cfg, active, post, 'another'));
  await send(b, cfg, active, post, user);
  assert.equal(posts[0].resource_id, 'one');
  assert.match(posts[0].content, /开始/);
  assert.doesNotMatch(posts[0].content, /原始需求|已验证/);
  b.edit({ ...b.card(1), stage: 'review' });
  await assert.rejects(send(b, cfg, active, post, user));
  assert.equal(item().stage, 'review');
  task.completed_at = '1800000100000';
  await syncTasks(b, cfg, invoke, user);
  assert.equal(b.card(1).source.completedAt, 1800000100000);
  assert.equal(b.card(1).stage, 'done');
  assert.equal(item(), undefined);
  assert.equal(posts.length, 1);
});
test('both chat types fall back to one editable card without CardKit and remove only our reaction', async () => {
  for (const group of [true, false]) {
    const calls: string[][] = [];
    const output = botReply({
      cfg: {},
      m: { message_id: 'om_request', chat_id: 'oc_one', chat_type: group ? 'group' : 'p2p' },
      status: {},
      check: async () => {},
      current: () => {},
      invoke: async (a: string[]) => {
        calls.push(a);
        if (a[1] === 'POST') return { reaction_id: 'ack' };
        return { message_id: 'om_response' };
      },
    });
    await output.start();
    output.partial('收到');
    output.partial('新内容');
    await output.finish('完整回答');
    assert.deepEqual(
      calls.map((a) => a[1]),
      ['POST', 'POST', '+messages-reply', 'PATCH', 'DELETE'],
    );
    assert.match(calls[0].at(-1)!, /OnIt/);
    assert.ok(calls[2].includes('interactive'));
    assert.match(calls[3][2], /om_response$/);
    assert.match(calls[3].at(-1)!, /完整回答/);
    const payload = JSON.parse(calls[3].at(-1)!);
    const content = JSON.parse(payload.content);
    assert.deepEqual(content.body.elements[0], { tag: 'markdown', content: '完整回答' });
    assert.match(content.body.elements[1].content, /^已完成 · 用时 \d+ 秒$/);
    assert.match(calls[4][2], /om_request\/reactions\/ack$/);
  }
});
test('a denied reaction or edit does not lose the final answer or bypass revocation', async () => {
  const calls: string[][] = [];
  let revoked = false;
  const output = botReply({
    cfg: {},
    m: { message_id: 'om_request', chat_type: 'group', thread_id: 'omt_thread' },
    status: {},
    check: async () => {},
    current: () => {
      if (revoked) throw Error('revoked');
    },
    invoke: async (a: string[]) => {
      if (a[0] === 'api') throw Error('forbidden');
      calls.push(a);
      return { message_id: 'om_response' };
    },
  });
  await output.start();
  output.partial('partial');
  await output.finish('final');
  assert.equal(calls.length, 2);
  assert.ok(calls.every((a) => a.includes('--reply-in-thread') && a.includes('om_request')));
  assert.match(calls[1].at(-1)!, /final/);
  revoked = true;
  await assert.rejects(output.finish('different'), /revoked/);
  assert.equal(calls.length, 2);
});

test('Markdown formatting survives first reply and streamed edits without enabling mentions or local file inputs', async () => {
  const md = ['# 结果', '- **成功**', '[文档](https://example.org)', '```js', 'const x = 1', '```'].join(
    '\n',
  );
  for (const group of [false, true]) {
    const calls: string[][] = [];
    const output = botReply({
      cfg: { reaction: false },
      m: { message_id: 'om_first', chat_type: group ? 'group' : 'p2p' },
      status: {},
      current: () => {},
      check: async () => {},
      invoke: async (a: string[]) => {
        calls.push(a);
        return { message_id: 'om_new' };
      },
    });
    output.partial(md);
    await output.finish(md + '\n<at id=all></at> ![x](/etc/test)');
    const first = JSON.parse(calls[1].at(-1)!);
    const last = JSON.parse(JSON.parse(calls[2].at(-1)!).content);
    const read = (x: any) => x.body.elements[0].content;
    assert.equal(read(first), md);
    assert.ok(read(last).startsWith(md));
    assert.doesNotMatch(read(last), /<at |(?<!\\)!\[/);
  }
});

test('CardKit uses one card per chat, serializes snapshots and closes even if the last text is unchanged', async () => {
  for (const chat_type of ['p2p', 'group']) {
    const calls: string[][] = [];
    const out = botReply({
      cfg: { reaction: false, name: '值班助手' },
      m: { message_id: 'om_q', chat_type },
      status: {},
      current: () => {},
      check: async () => {},
      invoke: async (a: string[]) => {
        calls.push(a);
        if (a[1] === 'POST') return { card_id: '7382333444455566677' };
        if (a[0] === 'im') return { message_id: 'om_a' };
      },
    });
    await out.start();
    out.partial('开头');
    out.partial('开头 最初');
    out.partial('开头 **进展**');
    await new Promise((resolve) => setTimeout(resolve, 440));
    await out.finish('开头 **进展**');
    const payload = (i: number) => JSON.parse(calls[i].at(-1)!);
    assert.deepEqual(
      calls.map((c) => c[1]),
      ['POST', '+messages-reply', 'PUT', 'PUT', 'PATCH'],
    );
    assert.equal(calls[0][2], '/open-apis/cardkit/v1/cards');
    const card = JSON.parse(payload(0).data);
    assert.equal(card.header.title.content, '值班助手');
    assert.equal(card.config.streaming_mode, true);
    assert.equal(card.body.elements[0].element_id, 'answer');
    assert.equal(card.body.elements[1].element_id, 'status');
    assert.deepEqual(payload(1), { type: 'card', data: { card_id: '7382333444455566677' } });
    assert.match(calls[2][2], /7382333444455566677\/elements\/answer\/content$/);
    assert.equal(payload(2).content, '开头 **进展**');
    assert.equal(payload(2).sequence, 1);
    assert.match(calls[3][2], /elements\/status\/content$/);
    assert.match(payload(3).content, /^已完成 · 用时/);
    assert.match(calls[4][2], /7382333444455566677\/settings$/);
    assert.equal(payload(4).sequence, 3);
    assert.equal(JSON.parse(payload(4).settings).config.streaming_mode, false);
  }
});
test('disabled streaming never creates an entity and still sends an interactive private reply', async () => {
  const calls: string[][] = [];
  const out = botReply({
    cfg: { stream: false, reaction: false },
    m: { message_id: 'om_q', chat_type: 'p2p' },
    status: {},
    current: () => {},
    check: async () => {},
    invoke: async (a: string[]) => calls.push(a),
  });
  out.thinking();
  out.partial('hidden');
  await out.finish('answer');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('interactive'));
  assert.doesNotMatch(calls[0].at(-1)!, /hidden/);
});

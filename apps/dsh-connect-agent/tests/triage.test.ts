import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { send, receive, syncTasks } from '../src/feishu.mjs';
import { analyze, destinations, editWithTarget } from '../src/recommend.mjs';
import { ranked } from '../src/rank.mjs';
import { launch, progress } from '../src/runner.mjs';
import { inboxScopes, hasAccess } from '../src/inbox.mjs';

const cfg = {
  profile: 'sample',
  account: 'a',
  enabled: true,
  tasks: true,
  writeTasks: true,
  privateChats: true,
  mentions: true,
  replyDone: true,
};
const bot = { ...cfg, account: 'bot', dm: true, groups: [{ id: 'oc_a', words: 'BUG' }] };
const msg = {
  message_id: 'om_1',
  chat_id: 'oc_a',
  content: 'BUG secret',
  chat_type: 'group',
  sender_id: 'ou_other',
  sender_type: 'user',
};
function board(t: TestContext) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('inbox', cfg);
  b.set('feishu', bot);
  return b;
}
const user = 'ou_user';
const task = {
  guid: 'g1',
  summary: '本地任务',
  members: [{ id: user, role: 'assignee' }],
  creator: { id: 'ou_creator', type: 'user' },
};
test('bot import stays local until owner selects creation, chat, both, or neither', async (t) => {
  for (const createFeishu of [false, true])
    for (const replySource of [false, true]) {
      const b = board(t);
      receive(b, bot, msg);
      const card = b.card(1);
      assert.equal(card.stage, 'inbox');
      assert.equal(card.run, undefined);
      assert.equal(b.q('SELECT * FROM sends').length, 0);
      assert.throws(() => b.edit({ ...card, createFeishu: true, creationAccount: 'changed' }), /账号已切换/);
      b.edit({ ...card, title: task.summary, createFeishu, replySource, watch: true });
      const calls: string[][] = [];
      const invoke = async (a: string[]) => {
        calls.push(a);
        return { task };
      };
      if (createFeishu) {
        const [item] = b.q('SELECT * FROM sends');
        await assert.rejects(send(b, { ...cfg, account: 'wrong' }, item, invoke, user));
        await send(b, cfg, item, invoke, user);
        await send(b, cfg, item, invoke, user);
        assert.equal(calls.length, 1);
        assert.deepEqual(JSON.parse(calls[0].at(-1)!), {
          client_token: item.nonce,
          summary: task.summary,
          members: [
            { id: user, type: 'user', role: 'assignee' },
            { id: 'ou_other', type: 'user', role: 'follower' },
          ],
        });
        assert.equal(b.card(1).feishuTask.guid, 'g1');
        await syncTasks(b, cfg, async () => ({ items: [task] }), user);
        assert.throws(() => b.edit({ ...b.card(1), createFeishu: true }));
      }
      receive(b, bot, msg);
      assert.equal(b.list().length, 1);
      assert.equal(b.card(1).source.message, 'om_1');
      assert.equal(b.card(1).run, undefined);
      b.tx(() => b.move(b.card(1), 'done'));
      const queue = b.q("SELECT * FROM sends WHERE stage='done' AND status='waiting'");
      assert.equal(queue.length, Number(createFeishu) + Number(replySource));
      if (replySource) {
        const item = queue.find((x) => x.kind === 'message');
        await send(b, bot, item, invoke, user);
        assert.ok(calls.at(-1)?.includes('--reply-in-thread'));
        assert.ok(calls.at(-1)?.includes('om_1'));
        b.edit({ ...b.card(1), replySource: false });
        await assert.rejects(send(b, bot, item, invoke, user));
      }
      if (createFeishu) {
        await send(
          b,
          cfg,
          queue.find((x) => x.kind === 'task'),
          async () => ({ task: { ...task, status: 'done' } }),
          user,
        );
        assert.equal(b.card(1).feishuTask.done, true);
        assert.equal(b.card(1).source.message, 'om_1');
      }
      assert.ok(!JSON.stringify(calls).includes('secret'));
    }
});
test('assigned tasks reuse their GUID, support local-only completion and optional follow-up with creator', async (t) => {
  const b = board(t);
  await syncTasks(b, cfg, async () => ({ items: [task] }), user);
  assert.throws(() => b.edit({ ...b.card(1), createFeishu: true }));
  b.edit({ ...b.card(1), syncTask: false, follow: '验收', followFeishu: { watch: true }, stage: 'done' });
  const rows = b.q('select * from sends');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'create');
  const calls: string[][] = [];
  await send(
    b,
    cfg,
    rows[0],
    async (a: string[]) => {
      calls.push(a);
      return { task: a.includes('get') ? task : { guid: 'new' } };
    },
    user,
  );
  assert.equal(JSON.parse(calls[1].at(-1)!).members[1].id, 'ou_creator');
  assert.equal(b.card(2).feishuTask.guid, 'new');
  assert.equal(b.card(1).source.guid, 'g1');
});
test('personal reply requires scope, per-card opt-in and rechecks status before sending', async (t) => {
  const b = board(t);
  b.add('secret', '', {
    kind: 'personal',
    dm: true,
    chat: 'oc_a',
    message: 'om_a',
    profile: cfg.profile,
    account: cfg.account,
  } as any);
  assert.ok(inboxScopes(cfg).includes('im:message.send_as_user'));
  assert.equal(
    hasAccess(
      {
        user,
        available: true,
        scope: 'im:message:readonly ' + inboxScopes({ ...cfg, replyDone: false }).join(' '),
      },
      cfg,
    ),
    false,
  );
  b.edit({ ...b.card(1), replySource: true, stage: 'done' });
  const [item] = b.q('select * from sends');
  const calls: string[][] = [];
  const invoke = async (a: string[]) => {
    calls.push(a);
  };
  await send(b, cfg, item, invoke, user);
  assert.ok(calls[0].includes('user') && !calls[0].includes('--reply-in-thread'));
  assert.throws(() => b.replyDone(1, b.card(1).rev));
  b.tx(() => b.move(b.card(1), 'todo'));
  await assert.rejects(send(b, cfg, item, invoke, user));
  assert.equal(calls.length, 1);
});
const sid = 'agent-connect-' + '1'.repeat(64);
function fixture() {
  const sent: any[] = [];
  const prompt = async (r: any) => {
    sent.push(r);
    return { accepted: true };
  };
  const local = {
    sessionId: 'local',
    updatedAt: 2,
    cwd: '/private/project',
    projections: { values: { title: '旧对话' } },
  };
  const remote = {
    ...local,
    sessionId: sid,
    updatedAt: 1,
    agentAvailable: true,
    projections: {
      values: { title: '登录修复', agentConnectOrigin: { agent: 'Kimi', device: 'Mac', id: 'dev' } },
    },
  };
  const ctx = {
    get: () => ({
      session: {
        routes: {
          list: async (list: any) => ({ items: [...(await list()).items, remote] }),
          prompt: (_o: any, r: any) => prompt(r),
        },
      },
    }),
    sessionController: {
      prompt,
      list: async () => ({
        items: [local, ...['archived', 'shared'].map((sessionId) => ({ ...local, sessionId }))],
      }),
    },
    workspaceRegistry: { list: () => [{ id: 'w', path: local.cwd }], archivedSessionIds: ['archived'] },
  };
  return { ctx, remote, sent };
}
test('workspaces sharing a DSH environment directory are still distinct destinations', async (t) => {
  const b = board(t);
  const { ctx } = fixture();
  const workspaceRegistry = {
    list: () => ['a', 'b'].map((id) => ({ id, title: '项目 ' + id, defaultEnvironmentId: 'env-' + id })),
    environments: { mainDirectory: () => '/same' },
  };
  const items = await destinations({ ...ctx, workspaceRegistry }, b);
  assert.deepEqual(
    items.filter((x) => x.workspaceId).map((x) => [x.workspaceId, x.title, x.cwd]),
    [['a', '项目 a', '/same'], ['b', '项目 b', '/same']],
  );
});

test('ranking is local, resuming either host preserves context and never creates another chat', async (t) => {
  for (const sessionId of [sid, 'local']) {
    const b = board(t);
    const { ctx, sent, remote } = fixture();
    b.set('shared/a', { sessionId: 'shared' });
    const items = await destinations(ctx, b);
    assert.equal(items.filter((x) => x.sessionId && !x.watchOnly).length, 2);
    assert.equal(items.find((x) => x.sessionId === 'shared')?.watchOnly, true);
    assert.equal(ranked(items, { title: '登录修复' })[0].sessionId, sid);
    await editWithTarget(ctx, b, {
      title: '登录',
      stage: 'todo',
      follow: 'review',
      target: items.find((x) => x.sessionId === sessionId),
    });
    const v = { ...b.card(1), sessionId, supplement:'请补充验收用例' };
    if (sessionId === sid) {
      remote.agentAvailable = false;
      await assert.rejects(launch(ctx, b, v));
      remote.agentAvailable = true;
    }
    assert.equal(sent.length, 0);
    await launch(ctx, b, v);
    assert.equal(sent[0].sessionId, sessionId);
    assert.match(sent[0].content[0].text,/请补充验收用例/);
    const key = sent[0].requestId;
    const message = (text: string) => ({
      event: { type: 'user/message', data: { content: [{ type: 'text', text }] } },
    });
    const prior = [
      message('[Kanban K-1] old'),
      { event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    ];
    assert.equal(progress(prior, false, 1, key, true), null);
    assert.equal(
      progress([...prior, message(sent[0].content[0].text)], false, 1, key, true)?.status,
      '执行中',
    );
    b.tx(() => b.move(b.card(1), 'done'));
    assert.equal(b.card(2).target.sessionId, sessionId);
    assert.equal(b.card(2).run, undefined);
  }
});
test('analysis only returns shortlisted targets and safe workflow suggestions, never writes', async (t) => {
  const b = board(t);
  const { ctx, sent } = fixture();
  b.add('登录验证');
  let answer = '{"target":0,"link":0,"stage":"review","follow":"验收"}';
  const llm = {
    isModelInCatalog: () => true,
    prepareCall: () => ({
      async *stream(o: any) {
        assert.equal(o.tools, undefined);
        assert.ok(!o.messages[0].content[0].text.includes('/private'));
        yield { type: 'text-delta', index: 0, text: answer };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    }),
  };
  const ask = () =>
    analyze(
      { ...ctx, llm },
      b,
      { provider: 'p', model: 'm', title: '登录修复' },
      new AbortController().signal,
    );
  const result = await ask();
  assert.equal(result.target.sessionId, sid);
  assert.equal(result.link, 1);
  answer = '{"target":-1,"link":0,"stage":"done","createFeishu":true}';
  assert.equal((await ask()).target, undefined);
  assert.equal((await ask()).link, undefined);
  answer = 'invalid';
  await assert.rejects(ask());
  assert.equal(b.list().length, 1);
  assert.equal(sent.length, 0);
});

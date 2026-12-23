import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { botSettings, settings, receive, syncTasks, send } from '../src/feishu.mjs';
import { launch, bind, track, progress } from '../src/runner.mjs';

function setup(t: { after(fn: () => void): void }) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const cfg = {
    ...settings({
      enabled: true,
      dm: true,
      tasks: true,
      groups: [{ id: 'oc_1', name: '测试组', words: 'bug，问题' }],
      feedback: true,
      writeTasks: true,
    }),
    account: 'a',
  };
  b.set('feishu', cfg);
  b.set('inbox', cfg);
  return { b, cfg };
}
const message = {
  sender_type: 'user',
  message_id: 'om_1',
  chat_id: 'oc_1',
  chat_type: 'group',
  content: 'Bug: 问题',
};
test('group rules ignore bot messages, wrong groups and redeliveries, DMs bypass keywords', (t) => {
  const { b, cfg } = setup(t);
  for (const patch of [{ sender_type: 'app' }, { chat_id: 'oc_2' }, { content: 'other' }])
    receive(b, cfg, { ...message, ...patch });
  assert.equal(b.list().length, 0);
  receive(b, cfg, message);
  receive(b, cfg, message);
  receive(b, cfg, { ...message, chat_type: 'p2p', message_id: 'om_2', content: 'test' });
  assert.equal(b.list().length, 2);
  assert.equal(b.q('select * from sends').length, 0);
  assert.ok(b.list().every((c) => c.stage === 'inbox'));
  assert.equal(b.active().length, 0);
});
test('a card must opt into a minimal progress reply, with identity and chat rechecked', async (t) => {
  const { b, cfg } = setup(t);
  receive(b, cfg, message);
  const rows = () => b.q("SELECT * FROM sends WHERE status='waiting'");
  assert.equal(rows().length, 0);
  b.edit({ ...b.card(1), replySource: true, stage: 'todo' });
  const calls: string[][] = [];
  const invoke = async (args: string[]) => {
    calls.push(args);
    return { reaction_id: 'r1' };
  };
  for (const override of [{ feedback: false }, { groups: [] }, { profile: 'other' }, { account: 'b' }])
    await assert.rejects(send(b, { ...cfg, ...override }, rows()[0], invoke, 'user'));
  assert.equal(calls.length, 0);
  await send(b, cfg, rows()[0], invoke, 'user');
  assert.ok(calls[0].includes('+messages-reply'));
  b.tx(() => b.move(b.card(1), 'active'));
  assert.equal(rows().length, 1);
  await send(b, cfg, rows()[0], invoke, 'user');
  assert.ok(calls[1].includes('--reply-in-thread'));
  assert.ok(!calls[1].join('').includes(message.content));
});
test('completion and workflow run once across paged imports and repeated polls, no echo', async (t) => {
  const { b, cfg } = setup(t);
  const task = { guid: 'tt', summary: 'source', members: [{ role: 'assignee', id: 'u' }] };
  let done = false;
  const page = async (args: string[]) => {
    if (args.includes('get')) return { task: { ...task, completed_at: '1000' } };
    return args.at(-1)?.includes('page_token')
      ? { items: done ? [] : [task] }
      : { items: [], has_more: true, page_token: 'next' };
  };
  await syncTasks(b, cfg, page, 'u');
  const id = b.edit({ title: '发布', stage: 'todo' });
  b.edit({ ...b.card(1), follow: '验收', link: id, linkStage: 'review' });
  done = true;
  await syncTasks(b, cfg, page, 'u');
  await syncTasks(b, cfg, page, 'u');
  assert.equal(b.card(1).stage, 'done');
  assert.equal(b.card(id).stage, 'review');
  assert.equal(b.card(3).parent, 1);
  assert.equal(b.list().length, 3);
  assert.equal(b.q('SELECT * FROM sends').length, 0);
  done = false;
  await syncTasks(b, cfg, page, 'u');
  assert.equal(b.card(1).stage, 'todo');
});
test('task writes require a fresh single assignee and only update changed state', async (t) => {
  const { b, cfg } = setup(t);
  const task = { guid: 't', summary: 'test', members: [{ role: 'assignee', id: 'u' }] };
  await syncTasks(b, cfg, async () => ({ items: [task] }), 'u');
  b.tx(() => b.move(b.card(1), 'done'));
  const [item] = b.q('SELECT * FROM sends');
  const calls: string[][] = [];
  const invoke = async (args: string[]) => {
    calls.push(args);
    return { task: { ...task, completed_at: calls.some((a) => a.includes('+complete')) ? '1000' : '0' } };
  };
  await assert.rejects(send(b, cfg, item, invoke, 'stranger'));
  task.members.push({ role: 'assignee', id: 'v' });
  await assert.rejects(send(b, cfg, item, invoke, 'u'));
  assert.equal(calls.length, 2);
  task.members.pop();
  await send(b, cfg, item, invoke, 'u');
  assert.ok(calls.at(-2)?.includes('+complete'));
  assert.ok(b.card(1).source.done);
});
test('conflicting edits, cycles and invalid moves roll back completely', (t) => {
  const { b } = setup(t);
  const id = b.edit({ title: 'A', stage: 'todo' });
  const a = b.card(id);
  const link = b.edit({ title: 'B', stage: 'inbox', link: id, linkStage: 'done' });
  assert.throws(() => b.edit({ ...a, link, linkStage: 'done' }), /循环/);
  assert.throws(() => b.edit({ title: 'C', stage: 'bad' }));
  b.edit({ ...a, title: 'D' });
  assert.throws(() => b.edit(a));
  assert.equal(b.list().length, 2);
  assert.equal(b.card(id).title, 'D');
});
const records = (reason?: string) => [
  { event: { type: 'turn/start' } },
  { event: { type: 'user/message', data: { content: [{ type: 'text', text: '[Kanban K-1] test' }] } } },
  { event: { type: 'step/start' } },
  ...(reason ? [{ event: { type: 'turn/end', data: { reason: { kind: reason } } } }] : []),
];
test('tracks only the dispatched turn, keeps human acceptance separate', () => {
  assert.equal(progress(records('completed'), false, 2, 'x'), null);
  assert.equal(progress(records(), true, 1, 'x')?.status, '待回答');
  assert.equal(progress(records('aborted'), false, 1, 'x')?.stage, 'todo');
  assert.equal(progress([...records('completed'), ...records('failed')], false, 1, 'x')?.stage, 'review');
});
test('native assignment binds one session, selects requested model, tracks completion', async (t) => {
  const { b } = setup(t);
  b.edit({ title: 'test', stage: 'todo' });
  let model = '',
    count = 0;
  const ctx = {
    workspaceRegistry: { get: () => ({ path: '/test' }) },
    agents: {
      get: () => ({
        model: {
          select: (m: { model: string }) => {
            model = m.model;
          },
        },
      }),
    },
    llm: { isModelInCatalog: () => true, resolveCallConfig: () => ({}) },
    sessionController: {
      create: () => ({ sessionId: 'session-test' }),
      prompt: () => count++,
      state: () => ({ pendingInput: [] }),
      page: () => ({ records: records('completed') }),
    },
  };
  const v = { ...b.card(1), label: 'DSH', workspaceId: 'w', model: 'test', provider: 'p' };
  await launch(ctx, b, v);
  await assert.rejects(launch(ctx, b, v));
  assert.equal(count, 1);
  assert.equal(model, 'test');
  assert.deepEqual(b.generatedSessions(), ['session-test']);
  await track(ctx, b, b.card(1), new AbortController().signal);
  assert.equal(b.active().length, 0);
  assert.equal(b.card(1).stage, 'todo');
  assert.equal(b.card(1).run.status, 'Agent 已回复');
});
test('remote draft does not send local mentions, mismatched receipts rejected, subscriptions released', async (t) => {
  const { b } = setup(t);
  b.edit({ title: '@/tmp/a', stage: 'todo' });
  let released = false;
  async function* follow() {
    try {
      yield { records: records('completed') };
    } finally {
      released = true;
    }
  }
  const ctx = {
    get: () => ({ session: { routes: { follow } } }),
    sessionController: { create: () => ({ sessionId: 's' }) },
  };
  const v = { ...b.card(1), label: 'agent', deviceId: 'd', cwd: '/a' };
  const result = await launch(ctx, b, v);
  assert.ok(!result.text.includes('@'));
  assert.throws(() => bind(b, 1, result.requestKey, 's'));
  bind(b, 1, result.requestKey, 'agent-connect-' + 'a'.repeat(64));
  await track(ctx, b, b.card(1), new AbortController().signal);
  assert.ok(released);
  assert.equal(b.card(1).stage, 'todo');
  assert.equal(b.card(1).run.live, false);
});
test('CLI versions without sender_type accept user open IDs but skip own receipts and raw cards', (t) => {
  const { b, cfg } = setup(t);
  const m = { ...message, sender_id: 'ou_1', sender_type: undefined, chat_type: 'p2p' };
  receive(b, cfg, { ...m, content: 'K-17 · 执行中' });
  receive(b, cfg, { ...m, message_type: 'interactive' });
  assert.equal(b.list().length, 0);
  receive(b, cfg, m);
  assert.equal(b.list().length, 1);
});

test('Feishu completion follows the imported GUID, verifies the write, and can repair one old local card', async (t) => {
  const { b, cfg } = setup(t);
  const task = {
    guid: 'original',
    summary: 'A',
    members: [{ role: 'assignee', id: 'me' }],
    completed_at: '0',
    custom_complete: {},
  };
  b.set('inbox', { ...cfg, writeTasks: false });
  await syncTasks(b, cfg, async () => ({ items: [task, { ...task, guid: 'other' }] }), 'me');
  for (const c of b.list()) b.tx(() => b.move(c, 'done'));
  const card = b.card(1);
  assert.throws(() => b.completeTask(card.id, card.rev), /开启完成同步/);
  b.set('inbox', cfg);
  b.completeTask(card.id, card.rev);
  b.completeTask(card.id, card.rev);
  assert.deepEqual(b.snapshot().pendingTasks, [1]);
  const item = b.q('SELECT * FROM sends')[0];
  const writes: string[][] = [];
  let applied = false;
  const invoke = async (args: string[]) => {
    if (args.includes('get')) {
      assert.equal(JSON.parse(args.at(-1)!).task_guid, 'original');
      return { task };
    }
    writes.push(args);
    if (applied) task.completed_at = args.includes('+complete') ? '245' : '0';
    return {};
  };
  await assert.rejects(send(b, cfg, item, invoke, 'me'), /尚未确认/);
  assert.equal(b.card(1).source.done, false);
  applied = true;
  await send(b, cfg, item, invoke, 'me');
  await send(b, cfg, item, invoke, 'me');
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], ['task', '+complete', '--as', 'user', '--task-id', 'original']);
  assert.equal(b.card(1).source.done, true);
  assert.equal(b.card(2).source.done, false);
  b.tx(() => b.move(b.card(1), 'todo'));
  await send(b, cfg, b.q('SELECT * FROM sends ORDER BY id DESC')[0], invoke, 'me');
  assert.equal(writes.at(-1)?.[1], '+reopen');
  assert.equal(b.card(1).source.done, false);
});
test('a poll begun before a local completion cannot reopen it with stale state', async (t) => {
  const { b, cfg } = setup(t);
  const task = { guid: 'g', summary: 'one', members: [{ role: 'assignee', id: 'me' }] };
  await syncTasks(b, cfg, async () => ({ items: [task] }), 'me');
  await syncTasks(
    b,
    cfg,
    async () => {
      b.tx(() => b.move(b.card(1), 'done'));
      await send(
        b,
        cfg,
        b.q('SELECT * FROM sends')[0],
        async () => ({ task: { ...task, completed_at: '1000' } }),
        'me',
      );
      return { items: [task] };
    },
    'me',
  );
  assert.equal(b.card(1).stage, 'done');
  assert.equal(b.card(1).source.done, true);
});

test('legacy bot settings split into independent DM and group subscriptions and reply grants', async (t) => {
  const { b, cfg } = setup(t);
  const group = {
    source: 'groups',
    profile: cfg.profile,
    enabled: false,
    feedback: false,
    replyDone: false,
    groups: [],
  };
  const paused = { ...botSettings(cfg, group), account: cfg.account };
  assert.equal(paused.dm, true);
  assert.equal(paused.enabled, true);
  assert.deepEqual(paused.groups, cfg.groups);
  assert.equal(paused.dmFeedback, true);
  b.set('feishu', paused);
  receive(b, paused, message);
  assert.equal(b.list().length, 0);
  receive(b, paused, { ...message, chat_type: 'p2p', message_id: 'om_dm' });
  b.edit({ ...b.card(1), replySource: true, stage: 'done' });
  const item = b.q("SELECT * FROM sends WHERE status='waiting'")[0];
  let calls = 0;
  await send(
    b,
    paused,
    item,
    async () => {
      calls++;
    },
    'user',
  );
  assert.equal(calls, 1);
  assert.throws(() => botSettings(paused, { ...group, enabled: true }), /请选择群/);
  assert.throws(() => botSettings(paused, { ...group, profile: 'other' }), /其他数据源/);
  const both = botSettings(paused, { ...group, enabled: true, groups: cfg.groups });
  assert.equal(both.dm, true);
  assert.equal(both.replyDone, false);
  assert.equal(both.dmReplyDone, true);
  const groupsOnly = {
    ...botSettings(both, { source: 'dm', enabled: false, profile: cfg.profile, groups: [] }),
    account: cfg.account,
  };
  await assert.rejects(
    send(
      b,
      groupsOnly,
      item,
      async () => {
        calls++;
      },
      'user',
    ),
  );
  assert.equal(calls, 1);
  b.set('feishu', groupsOnly);
  receive(b, groupsOnly, message);
  assert.equal(b.list().length, 2);
  b.edit({ ...b.card(2), replySource: true, stage: 'done' });
  assert.equal(b.q('SELECT * FROM sends WHERE card=2').length, 0);
  assert.equal(botSettings(groupsOnly, group).enabled, false);
});

test('task links distinguish intake and execution, refresh a hidden reference before opening', async () => {
  const {taskChats, openTaskChat} = await import('../src/visibility.mjs');
  const card = {id:1, chatId:'intake', run:{sessionId:'run'}, target:{sessionId:'run'}};
  assert.deepEqual(taskChats(card), [{id:'run',label:'执行对话'}, {id:'intake', label:'需求对话'}]);
  assert.deepEqual(taskChats({id:2}), []);
  const events:string[] = [];
  const byId:Record<string,boolean> = {};
  const ctx = {
    sessions:{
      list:{getSnapshot:()=>({byId})},
      async refresh(){events.push('refresh');byId.intake=true;},
      async using(id:string,_:unknown,fn:()=>void){events.push('ready '+id); fn();},
    },
    uiWorkspace:{openSession(id:string){events.push('open '+id);}},
  };
  const rpc = async (op:string, p:any) => events.push(op+' '+p.sessionId);
  await openTaskChat(ctx,rpc,card,'intake');
  assert.deepEqual(events,['revealChat intake','refresh','ready intake','open intake']);
  await assert.rejects(openTaskChat(ctx,rpc,card,'run'),/未找到/);
  assert.equal(events.filter(x=>x.startsWith('open')).length,1);
});

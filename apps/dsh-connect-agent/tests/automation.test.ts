import { send } from '../src/feishu.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { configure } from '../src/automation.mjs';
import { runAutomation, track } from '../src/runner.mjs';

const target = { workspaceId: 'w', label: 'DSH' };
const signal = new AbortController().signal;
function fixture(t: any) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const prompts: any[] = [];
  const ctx: any = {
    workspaceRegistry: { get: (id: string) => (id === 'w' ? { path: '/repo' } : undefined) },
    agents: { get: () => ({}) },
    sessionController: {
      create: ({ sessionId }: any) => ({ sessionId }),
      prompt: (v: any) => {
        prompts.push(v);
        return { accepted: true };
      },
      state: () => ({ pendingInput: [] }),
      page: () => ({
        records: [
          { event: { type: 'user/message', data: prompts.at(-1) } },
          {
            event: {
              type: 'assistant/message',
              data: {
                message: {
                  content: [
                    { type: 'reasoning', text: 'private' },
                    { type: 'text', text: 'published solution' },
                  ],
                },
              },
            },
          },
          { event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
        ],
      }),
    },
  };
  return {
    b,
    ctx,
    prompts,
    setup: (v: any) => configure(ctx, b, { ...target, ...v }),
    tick: () => runAutomation(ctx, b, signal),
  };
}
test('only new matches run once in order and require final review', async (t) => {
  const { b, ctx, prompts, setup, tick } = fixture(t);
  b.add('BUG');
  setup({ action: 'addRule', kind: 'local', keyword: 'bug', supplement: 'test it' });
  setup({ action: 'addRule', kind: 'local', keyword: 'bug', supplement: 'ignored' });
  b.add('unrelated');
  const c = b.add('title', 'BUG');
  const next = b.add('bug2');
  assert.deepEqual(
    b
      .list()
      .filter((c: any) => c.automation)
      .map((c: any) => c.id),
    [next.id, c.id],
  );
  await Promise.all([tick(), tick()]);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].content[0].text, /test it/);
  assert.equal(b.card(c.id).stage, 'active');
  await track(ctx, b, b.card(c.id), signal);
  assert.equal(b.card(c.id).stage, 'review');
  assert.equal(b.card(c.id).run.live, false);
  assert.equal(b.card(c.id).run.result, 'published solution');
  b.move(b.card(c.id), 'done', true);
  assert.equal(b.card(c.id).stage, 'review');
  await tick();
  assert.equal(prompts.length, 2);
  assert.equal(b.q('select * from sends').length, 0);
});
test('Feishu rules recheck source, scope, opt-in and account and exclude shared bot requests', async (t) => {
  const { b, ctx, setup, prompts, tick } = fixture(t);
  const account = { account: 'account', profile: 'p' };
  const cfg = {
    ...account,
    enabled: true,
    tasks: true,
    writeComments: true,
    privateChats: true,
    replyDone: true,
  };
  b.set('inbox', cfg);
  setup({ action: 'addRule', kind: 'task', scope: 'ou_ok', reply: true });
  const task = { kind: 'task', ...account, creator: 'ou_ok', guid: 'g', key: 'key' };
  assert.equal(b.add('other', '', { ...task, creator: 'ou_other', key: 'other' }).automation, undefined);
  const card = b.add('ok', '', task);
  assert.equal(b.add('again', '', task), undefined);
  await tick();
  await track(ctx, b, b.card(card.id), signal);
  assert.equal(b.q("select * from sends where status='waiting'")[0].stage, 'review');
  setup({ action: 'addRule', kind: 'dm', scope: 'ou_ok', reply: true });
  const dm = { ...account, kind: 'personal', message: 'om_msg', key: 'dm', sender: 'ou_ok', dm: true };
  assert.equal(b.add('shared', '', { ...dm, key: 'shared', shared: true }).automation, undefined);
  const d = b.add('dm', '', dm);
  await tick();
  await track(ctx, b, b.card(d.id), signal);
  assert.equal(b.q("select * from sends where kind='personal'").length, 0);
  b.edit({ ...b.card(d.id), stage: 'done', completionReply: 'Approved message' });
  const out: string[][] = [];
  await send(
    b,
    cfg,
    b.q("select * from sends where kind='personal'")[0],
    async (args: string[]) => out.push(args),
    'owner',
  );
  assert.ok(out[0].includes('Approved message'));
  assert.ok(!out[0].includes('published solution'));
  assert.equal(b.q("select * from sends where kind='personal'").length, 1);
  const stale = b.add('stale', '', { ...task, key: 'stale' });
  b.set('inbox', { ...cfg, account: 'other' });
  await tick();
  assert.match(b.card(stale.id).automation.error, /数据源/);
  assert.equal(prompts.length, 2);
});
test('pause drops queued imports and uncertain dispatch is never replayed', async (t) => {
  const { ctx, b, setup, tick } = fixture(t);
  b.set('github', { enabled: true, issues: true, id: 3, repos: 'org/repo' });
  setup({ action: 'addRule', kind: 'issue', scope: 'org/repo' });
  const s = { kind: 'github', account: 3, repo: 'org/repo' };
  assert.ok(b.add('one', '', s).automation.pending);
  const id = b.snapshot().rules[0].id;
  setup({ action: 'toggleRule', id, enabled: false });
  setup({ action: 'toggleRule', id, enabled: true });
  assert.equal(b.card(1).automation, undefined);
  const two = b.add('two', '', s);
  let attempts = 0;
  ctx.sessionController.prompt = () => {
    attempts++;
    throw Error('timeout');
  };
  await tick();
  await tick();
  assert.equal(attempts, 1);
  assert.equal(b.card(two.id).run.status, '请核实派发结果');
});
test('single task can cancel, then dispatch to the selected remote without a renderer', async (t) => {
  const { b, ctx, setup, tick } = fixture(t);
  const sent: any[] = [];
  const sid = 'agent-connect-' + 'a'.repeat(64);
  ctx.get = () => ({
    dispatchTask: (input: any) => {
      sent.push(input);
      return { sessionId: sid };
    },
  });
  const card = b.add('remote');
  const config = { action: 'queueOne', id: card.id, deviceId: 'relay', cwd: '/project', model: 'm' };
  setup({ ...config, rev: card.rev });
  assert.throws(() => setup({ ...config, rev: card.rev }));
  setup({ action: 'cancelAuto', id: card.id, rev: b.card(card.id).rev });
  await tick();
  assert.equal(sent.length, 0);
  setup({ ...config, rev: b.card(card.id).rev });
  await tick();
  assert.equal(sent[0].cwd, '/project');
  assert.equal(sent[0].model, 'm');
  assert.equal(b.card(card.id).run.sessionId, sid);
  assert.ok(b.generatedSessions().includes(sid));
});

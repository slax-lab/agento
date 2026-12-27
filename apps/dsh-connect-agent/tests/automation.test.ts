import { send } from '../src/feishu.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { configure, previewRules } from '../src/automation.mjs';
import { runAutomation, track } from '../src/runner.mjs';

import { phoneBoard } from '../src/phone.mjs';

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
test('DSH environment directories are resolved at configuration and rechecked before dispatch', async (t) => {
  const { ctx, b, setup, tick, prompts } = fixture(t);
  let cwd = '/repo';
  ctx.workspaceRegistry = {
    get: () => ({ id: 'w', defaultEnvironmentId: 'env', path: '/old' }),
    environments: { mainDirectory: (id: string) => id === 'env' ? cwd : undefined },
  };
  const card = b.add('自动处理');
  const queue = { action: 'queueOne', id: card.id, rev: card.rev };
  assert.throws(() => setup({ ...queue, cwd: '/old' }), /工作区已变更/);
  setup({ ...queue, cwd: 'w' });
  assert.equal(b.card(card.id).automation.config.cwd, '/repo');
  cwd = '/changed';
  await tick();
  assert.equal(prompts.length, 0);
  assert.match(b.card(card.id).automation.error, /工作区已变更/);
  const next = b.add('在新目录处理');
  setup({ ...queue, id: next.id, rev: next.rev, cwd });
  await tick();
  assert.equal(prompts.length, 1);
  assert.equal(b.card(next.id).run.cwd, cwd);
});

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
  // An Agent never moves the card. Only its answer is recorded.
  assert.equal(b.card(c.id).stage, 'inbox');
  await track(ctx, b, b.card(c.id), signal);
  assert.equal(b.card(c.id).stage, 'inbox');
  assert.equal(b.card(c.id).run.status, 'Agent 已回复');
  assert.equal(b.card(c.id).run.live, false);
  assert.equal(b.card(c.id).run.result, 'published solution');
  assert.equal(b.card(c.id).agentReply.text, 'published solution');
  b.move(b.card(c.id), 'done', true);
  assert.equal(b.card(c.id).stage, 'inbox');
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
  // No progress comment or task status change happens without the owner.
  assert.equal(b.q("select * from sends where status='waiting'").length, 0);
  assert.equal(b.card(card.id).agentReply.text, 'published solution');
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
test('bounded concurrency and preflight retry, no replay after acceptance', async (t) => {
  const { b, ctx, setup, prompts, tick } = fixture(t);
  assert.throws(() => setup({ action: 'setConcurrency', value: 7 }));
  setup({ action: 'setConcurrency', value: 2 });
  setup({ action: 'addRule', kind: 'local', keyword: 'test', retries: 1, minutes: 1 });
  const first = b.add('test');
  b.add('test2');
  b.add('test3');
  const get = ctx.workspaceRegistry.get;
  ctx.workspaceRegistry.get = () => undefined;
  await tick();
  assert.equal(prompts.length, 0);
  assert.equal(b.card(first.id).automation.attempt, 1);
  ctx.workspaceRegistry.get = get;
  const c = b.card(first.id);
  c.automation.next = 0;
  b.save(c, 'retry');
  await tick();
  assert.equal(prompts.length, 2);
  await tick();
  assert.equal(prompts.length, 2);
  let stopped = 0;
  ctx.sessionController.cancel = () => {
    stopped++;
    return { accepted: true };
  };
  const late = b.card(first.id);
  late.run.at = Date.now() - 65000;
  ctx.sessionController.page = () => ({
    records: [
      { event: { type: 'user/message', data: prompts.find((p) => p.sessionId === late.run.sessionId) } },
    ],
  });
  await track(ctx, b, late, signal);
  assert.equal(stopped, 1);
  assert.equal(b.card(first.id).run.live, false);
});
test('phone requires fresh revision and pins the chosen rule, semantic routing stays inside matching rules', async (t) => {
  const { ctx, b, setup, tick } = fixture(t);
  ctx.agentDefaultModel = { currentSelection: () => ({}) };
  ctx.llm = {
    prepareCall: () => ({
      config: {},
      async *stream() {
        yield { type: 'text-delta', index: 0, text: '{"index":1}' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    }),
  };
  const old = b.add('bug');
  for (const label of ['first', 'second'])
    setup({ action: 'addRule', kind: 'local', keyword: 'bug', semantic: true, label });
  const list = phoneBoard(ctx, b, { action: 'list' }),
    choice = { action: 'queue', id: old.id, rule: list.rules[0].id, rev: old.rev };
  assert.throws(() => phoneBoard(ctx, b, choice));
  phoneBoard(ctx, b, { ...choice, revision: list.revision });
  await tick();
  assert.equal(b.card(old.id).run.label, 'first');
  await track(ctx, b, b.card(old.id), signal);
  const fresh = b.add('bug');
  await tick();
  assert.equal(b.card(fresh.id).run.label, 'second');
});

test('preview is read only, reorder controls future tasks and stale phone approvals cannot complete twice',async t=>{
  const {ctx,b,setup,tick,prompts}=fixture(t);
  const old=b.add('priority');
  for(const label of ['first','second'])setup({action:'addRule',kind:'local',keyword:'priority',label});
  const list=phoneBoard(ctx,b,{action:'list'});
  const [one,two]=list.rules;
  assert.deepEqual(previewRules(b,old).matched,[one.id,two.id]);
  assert.deepEqual(previewRules(b,old).candidates,[one.id]);
  assert.equal(b.revision,list.revision);
  assert.equal(prompts.length,0);
  const move={action:'moveRule',id:two.id,direction:-1,revision:list.revision};
  phoneBoard(ctx,b,move);
  assert.throws(()=>phoneBoard(ctx,b,move));
  assert.deepEqual(previewRules(b,old).candidates,[two.id]);
  assert.throws(()=>phoneBoard(ctx,b,{action:'setConcurrency',revision:b.revision,value:7}));
  const card=b.add('priority');
  assert.equal(card.automation.ruleId,two.id);
  const review={id:card.id,action:'review',decision:'accept'};
  await tick();
  assert.throws(()=>phoneBoard(ctx,b,{...review,rev:b.card(card.id).rev}));
  await track(ctx,b,b.card(card.id),signal);
  const rev=b.card(card.id).rev;
  assert.throws(()=>phoneBoard(ctx,b,{...review,rev:rev-1}));
  const result=phoneBoard(ctx,b,{...review,rev});
  assert.ok(!result.cards.some((c:any)=>c.id===card.id));
  assert.equal(b.card(card.id).stage,'done');
  assert.throws(()=>phoneBoard(ctx,b,{...review,rev}));
  assert.equal(prompts.length,1);
});

test('blocked jobs yield to runnable jobs and dependency cycles are rejected',async t=>{
  const {b,ctx,setup,tick}=fixture(t);
  const before=b.add('before');
  setup({action:'addRule',kind:'local',keyword:'task'});
  const child=b.add('task one');
  const free=b.add('task two');
  b.edit({...child, dependency:before.id});
  assert.throws(()=>b.edit({...b.card(before.id),dependency:child.id}));
  await tick();
  assert.ok(b.card(free.id).run.live);
  await track(ctx,b,b.card(free.id),signal);
  b.tx(()=>b.move(b.card(before.id),'done'));
  await tick();
  assert.ok(b.card(child.id).run.live);
});

test('editing preserves task priority and pause state, invalidates pending work and rejects stale forms', t => {
  const { b, setup } = fixture(t);
  setup({ action:'addRule', kind:'local', keyword:'bug' });
  setup({ action:'addRule', kind:'local', keyword:'other' });
  const first = b.setting('automation').rules[0];
  const c = b.add('bug');
  assert.equal(b.card(c.id).automation.ruleId, first.id);
  const edit = {...first, action:'editRule', revision:b.revision, keyword:'changed'};
  setup(edit);
  assert.equal(b.card(c.id).automation, undefined);
  assert.throws(() => setup(edit), /刷新/);
  setup({action:'toggleRule',id:first.id,enabled:false});
  setup({...edit,revision:b.revision,keyword:'again'});
  const result = b.setting('automation').rules;
  assert.equal(result[0].id, first.id);
  assert.equal(result[0].enabled,false);
  assert.equal(result[0].keyword,'again');
  assert.equal(result[1].keyword,'other');
});

test('paired Kanban reads only projected fields, validates reviews and never accepts a new bot destination',async t=>{
 const {boardAutomation}=await import('../src/config.mjs');
 const {b}=fixture(t);
 const host=(op:string,p:any={})=>boardAutomation(b,()=>assert.fail(),op,p);
 const c=b.add('task','details');
 b.move(c,'review');
 const first=await host('board.list');
 assert.equal(first.cards[0].description,'details');
 assert.equal(first.cards[0].review,true);
 assert.equal(first.cards[0].binding,undefined);
 const {id,rev}=first.cards[0];
 await host('board.review',{id,rev,decision:'return'});
 assert.equal(b.card(id).stage,'todo');
 await assert.rejects(host('board.review',{id,rev,decision:'accept'}));
 await assert.rejects(host('board.bot',{id:'new',field:'enabled',enabled:true}));
 await assert.rejects(host('board.source',{id:'github',enabled:true,revision:b.revision}));
});

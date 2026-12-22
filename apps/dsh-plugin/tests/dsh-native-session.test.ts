import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyConversation, reduceFrame } from '@agento/core/kimi';
import { SessionStats } from '../src/session-stats.mjs';
import { SessionMirror, timelineView } from '../src/session-mirror.mjs';
import { Recovery } from '../src/session-recovery.mjs';
import { installSessionEndpoints } from '../src/session-endpoints.mjs';
import { sessionOperation } from '../src/native-operations.mjs';
import { forgeRegistry } from '../src/registry.mjs';
import { workspaceCall } from '../src/workspace-files.mjs';

const id = 'agent-connect-session';
const mock = (provider = 'codex') => {
  const row = { provider, id: 'row', remoteId: 'remote', deviceId: 'device', cwd: '/dir', title: 'Test' };
  const source: any = {
    rows: new Map([
      [
        id,
        { row, summary: { sessionId: id, agentAvailable: true, projections: { values: { title: 'Test' } } } },
      ],
    ]),
    threads: new Map(),
    controls: new Map(),
    queues: new Map(),
    delivering: new Map(),
    selections: new Map(),
    remoteRunning: () => false,
    publishInbox() {},
    publishProjection() {},
    flushQueue() {},
    index: { devices: [{ id: 'device', provider, status: 'online', access: 'ready', remoteId: 'd' }] },
  };
  const history: any = { row, conversation: emptyConversation(), turns: () => history.conversation.turns };
  const mirror = new SessionMirror(source, id);
  const thread = { history, mirror, live: true };
  source.threads.set(id, thread);
  return { source, history, mirror, thread };
};

test('native DSH projections show disjoint Codex totals, speed and context once, without counting reasoning twice', () => {
  const { source, history, thread, mirror } = mock();
  const events: any[] = [];
  source.call = () => assert.fail('usage rendering must be passive');
  source.publishProjection = (_: string, changes: any) => events.push(changes);
  const usage = {
    total: {
      inputTokens: 900,
      outputTokens: 100,
      reasoningOutputTokens: 55,
      cachedInputTokens: 720,
      cacheWriteInputTokens: 10,
    },
    last: { inputTokens: 300, totalTokens: 340 },
    modelContextWindow: 1000,
  };
  const turn = { turn_id: 't', items: [], ordinal: 0, status: 'running', items_complete: true };
  let c = reduceFrame(emptyConversation(), { type: 'turn.started', turn });
  const frame = { type: 'usage', usage, turn_id: 't', sample: { ms: 250, tokens: 60, total: 100 } };
  c = reduceFrame(reduceFrame(c, frame), frame);
  history.conversation = reduceFrame(c, { type: 'turn.ended', turn: { ...turn, status: 'ended' } });
  mirror.update(thread, {});
  mirror.update(thread, { patch: { meta: { usage } } });
  assert.equal(events.length, 1);
  const values: any = mirror.values;
  assert.deepEqual(values.tokenUsage, {
    uncachedInputTokens: 170,
    cacheReadTokens: 720,
    cacheWriteTokens: 10,
    outputTokens: 100,
  });
  assert.equal(values.sessionStats.decodeTokens, 60);
  assert.equal(values.sessionStats.decodeMs, 250);
  assert.deepEqual(values.contextPressure, {
    pressureTokens: 300,
    projectedTokens: 340,
    contextWindow: 1000,
  });
});

test('KAP uses turn OR step billing, joins timings once per step and discards removed turns', () => {
  const { history } = mock('kimi');
  const usage = { input_other: 30, input_cache_read: 100, input_cache_creation: 5, output: 20 };
  const item = {
    type: 'assistant_message',
    step_index: 1,
    debug: { usage, timing: { server_decode_ms: 100, first_token_ms: 50 } },
  };
  const a = { items: [item, item], steps: [{ index: 1, outcome: 'completed', usage }], usage };
  history.conversation = { turns: [a, { ...a, usage: undefined }], context: { used: 65, total: 100 } };
  const meter = new SessionStats();
  const info = meter.read(history);
  assert.deepEqual(info.tokenUsage, {
    uncachedInputTokens: 60,
    cacheReadTokens: 200,
    cacheWriteTokens: 10,
    outputTokens: 40,
  });
  assert.equal(info.sessionStats.decodeMs, 200);
  assert.equal(info.sessionStats.decodeTokens, 40);
  assert.equal(info.sessionStats.ttftSteps, 2);
  history.conversation.turns = [{ ...a, items: [] }];
  assert.equal(meter.read(history).tokenUsage.outputTokens, 20);
  assert.equal(meter.read(history).sessionStats.decodeMs, 0);
});

test('DSH Timeline separates main and child lists, supports replacement, explanations and empty plans', () => {
  let c = reduceFrame(emptyConversation(), {
    type: 'plan',
    turn_id: 'a',
    entries: [{ step: 'First', status: 'completed' }],
    explanation: 'why',
  });
  c = reduceFrame(c, { type: 'plan', turn_id: 'b', entries: [{ step: 'Second', status: 'inProgress' }] });
  c = reduceFrame(c, { type: 'todo', agent_id: 'child', items: [{ title: 'Third', status: 'done' }] });
  assert.equal(c.plan?.[0].step, 'Second');
  const { trees, activeTreeId } = timelineView(c, 'Task');
  assert.equal(trees.length, 3);
  assert.equal(activeTreeId, trees[1].id);
  assert.equal(trees[0].description, 'why');
  assert.deepEqual(
    trees.map((t) => t.tasks[0].status),
    ['done', 'active', 'done'],
  );
  assert.equal(
    timelineView(reduceFrame(c, { type: 'plan', turn_id: 'b', entries: [] }), 'Task').activeTreeId,
    null,
  );
});

test('queue refuses stale edits, preserves native ids and never sends for another writer', async () => {
  const { source, mirror } = mock();
  const rows = [
    { id: 'a', text: 'one', editable: true },
    { id: 'b', text: 'two', editable: false },
  ];
  const calls: any[] = [];
  source.call = async (_: string, { request }: any) => {
    if (request.op === 'queue') return { rows };
    calls.push(request);
  };
  await mirror.refresh();
  const item = mirror.inbox()[0].id;
  assert.equal(mirror.canQueue({ content: [{ type: 'text', text: 'x' }] }) || false, false);
  await assert.rejects(mirror.change(item, { kind: 'start' }));
  await mirror.change(item, { kind: 'down' });
  assert.deepEqual(calls[0].ids, ['b', 'a']);
  rows[0].text = 'changed';
  await assert.rejects(mirror.change(item, { kind: 'remove' }));
  assert.equal(calls.length, 1);
});

test('DSH commands and goals keep native agent lookup and reject non-owner imports', async () => {
  const { source } = mock();
  const ctx: any = {
    inject: (_: any, fn: any) => fn(ctx),
    provide: (name: string, service: any) => {
      ctx[name] = service;
    },
    commands: { list: (a: any) => [a] },
    goals: { get: (a: any) => a },
    extend: () => ({ get: () => ctx.commands }),
  };
  installSessionEndpoints(ctx, source);
  const agent = { id: 'dsh' };
  assert.equal(ctx.agentConnectCommands.list(agent)[0], agent);
  assert.equal(ctx.agentConnectGoals.get(agent), agent);
  source.call = async () => ({ plan: true, swarm: true, compact: false });
  assert.deepEqual(
    (await ctx.agentConnectCommands.list(id)).map((x: any) => x.name),
    ['plan', 'swarm'],
  );
  ctx.invocation = { peer: { principal: { kind: 'guest' } } };
  assert.throws(() => ctx.agentConnectCommands.list(id));
  const desc = { namespace: 'commands', service: 'commands', parameters: [{ lookup: 'agent' }] };
  const registry = forgeRegistry(
    { local: new Map([['commands/list', desc]]), lookups: new Map([['agent', { resolve: () => agent }]]) },
    undefined,
  );
  const d = registry.local.get('commands/list');
  assert.equal(d.service, 'agentConnectCommands');
  const lookup = registry.lookups.get(d.parameters[0].lookup);
  assert.equal(lookup.resolve(id), id);
  assert.equal(lookup.resolve('native'), agent);
});

test('recovery lists only validated past submissions, sends nothing on open and consumes one explicit decision', async () => {
  const { source } = mock('kimi');
  const calls: any[] = [];
  source.call = async (_: string, p: any) => {
    calls.push(p.request);
    return { turn: 't' };
  };
  let saved: any;
  const r = new Recovery(
    source,
    Promise.resolve({
      loadAll: async () => ({ global: { [id]: 'origin' } }),
      setGlobal: (g: any) => (saved = g),
    }),
  );
  await r.ready;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.items.get(id).status, 'awaiting-decision');
  assert.deepEqual(
    calls.map((c) => c.op),
    ['recovery'],
  );
  await r.decide((d: any) => assert.deepEqual(d.resume, ['native']), { resume: ['native', id, id] });
  assert.deepEqual(
    calls.map((c) => c.op),
    ['recovery', 'recovery', 'continue'],
  );
  assert.equal(r.items.get(id).status, 'resumed');
  r.remember(id, 'a');
  r.observe(id, [{ turn_id: 'a', status: 'ended' }]);
  await r.writes;
  assert.deepEqual(saved, {});
});

test('history and search never expose another device or arbitrary commands', async () => {
  const { source } = mock('kimi');
  source.call = async () => ({
    items: [
      { session_id: 'remote', snippet: 'hit' },
      { session_id: 'elsewhere', snippet: 'ignore' },
    ],
  });
  const value = await sessionOperation(source, id, { op: 'search', text: 'h' });
  assert.deepEqual(value.rows, [{ name: 'Test', id, text: 'hit' }]);
  await assert.rejects(sessionOperation(source, id, { op: 'exec', confirm: id }));
  await assert.rejects(sessionOperation(source, id, { op: 'file', turn: 5, path: '/unsafe' }));
});

test('a native fs watch emits a matching stat version, and cancellation unregisters it', async () => {
  const { source } = mock();
  const log: string[] = [];
  source.call = async (_: string, p: any) => {
    log.push(p.action);
    return { path: p.path, dataBase64: 'aGk=' };
  };
  const stop = new AbortController();
  const stream = workspaceCall(source, {}, 'changes', id, 'x', stop.signal);
  assert.equal((await stream.next()).value.kind, 'ready');
  source.fileListeners.values().next().value();
  const frame = (await stream.next()).value;
  assert.equal(frame.change.absolutePath, '/dir/x');
  assert.equal(frame.change.version.length, 64);
  stop.abort();
  await stream.next();
  assert.equal(source.fileListeners.size, 0);
  assert.deepEqual(log, ['watchFile', 'artifact', 'unwatchFile']);
});

test('paged Kimi totals exclude overlapping cached rows and later removed turns', () => {
  const { history } = mock('kimi');
  const meter = new SessionStats();
  const record = { turn: 'older', timestamp: 100, input: 10, output: 4, cached: 2 };
  meter.records = [
    record,
    { ...record, turn: 'latest', timestamp: 99 },
    { ...record, turn: 'removed', timestamp: 300 },
  ];
  const turn = { usage: { input_other: 8, input_cache_read: 2, output: 4 }, items: [] };
  history.conversation = {
    turns: [{ ...turn, turn_id: 'latest', started_at: new Date(200000).toISOString() }],
    hasMore: true,
  };
  assert.equal(meter.read(history).tokenUsage.outputTokens, 8);
  history.conversation.turns.unshift({
    ...turn,
    turn_id: 'older',
    started_at: new Date(80000).toISOString(),
  });
  assert.equal(meter.read(history).tokenUsage.outputTokens, 8);
  history.conversation.turns.pop();
  assert.equal(meter.read(history).tokenUsage.outputTokens, 4);
});

test('recovery stream coalesces imported changes while preserving the original view and cancellation', async () => {
  const { source } = mock();
  const recovery = new Recovery(source, Promise.resolve({ loadAll: async () => ({}) }));
  const controller = new AbortController();
  const frames = async function* () {
    yield { items: [{ sessionId: 'dsh' }], previousRun: 'settled', earlierRuns: [], selectionLimit: 5 };
    await new Promise((resolve) => controller.signal.addEventListener('abort', resolve, { once: true }));
  };
  const it = recovery.watch(frames(), controller.signal);
  const view = await it.next();
  assert.equal(view.value.items.length, 1);
  recovery.items.set(id, { sessionId: id, status: 'awaiting-decision' });
  recovery.changed();
  const updated = await it.next();
  assert.deepEqual(
    updated.value.items.map((i: any) => i.sessionId),
    ['dsh', id],
  );
  controller.abort();
  assert.equal((await it.next()).done, true);
  assert.equal(recovery.listeners.size, 0);
});

test('native timeline nests child agents, ignores cycles and stale parent ids',()=>{
  const child=(id:string,parent?:string)=>({task_id:id,child_agent_id:id,parent_agent_id:parent,status:'running',description:id});
  const result=timelineView({turns:[],tasks:[child('one'),child('two','one'),child('three','four'),child('four','three'),child('five','absent')]},'test');
  const tasks=result.trees[0].tasks;
  assert.equal(tasks.length,5);
  assert.equal(tasks[1].parent,tasks[0].id);
  assert.equal(tasks.filter((x:any)=>x.parent).length,1);
});

test('forwarded Codex keeps running prompts in the DSH queue for steering',()=>{
  const {source,mirror,history}=mock('relay');
  history.row.sourceProvider='codex-local';
  source.remoteRunning=()=>true;
  Object.assign(mirror,{nativeQueue:true,nativeWriter:true,ready:true});
  const prompt={content:[{type:'text',text:'steer me'}]};
  assert.equal(mirror.canQueue(prompt),false);
  mirror.nativeWriter=false;
  assert.equal(mirror.canQueue(prompt),false);
  source.remoteRunning=()=>false;
  assert.equal(mirror.canQueue(prompt),true);
});

test('compact only once after a live completed turn with high, measured context',async t=>{
  const {observeCompaction} = await import('../src/auto-compact.mjs');
  const {source,history,thread}=mock();
  t.mock.timers.enable({apis:['setTimeout']});
  const calls:unknown[]=[];
  source.call=async (_:string,p:any)=>calls.push(p);
  source.rewinding=new Set();
  const step=(status:string,used:number,reset=false,estimated=false)=>{
    const old=history.conversation.context;
    history.conversation.context={used,total:100,estimated};
    history.conversation.turns=[{turn_id:'t',status,outcome:status==='ended'?'completed':undefined}];
    observeCompaction(source,id,thread,{features:{compact:true},patch:{reset}},old);
  };
  step('ended',90,true);
  step('ended',91);
  t.mock.timers.tick(1500);
  step('running',93,false,true);
  step('ended',95,false,true);
  t.mock.timers.tick(1500);
  step('running',80);
  step('ended',89);
  source.queues.set(id,{items:[{}]});
  t.mock.timers.tick(1500);
  source.queues.clear();
  assert.equal(calls.length,0);
  step('running',82);
  step('ended',85);
  step('ended',86);
  t.mock.timers.tick(1500);
  step('ended',87);
  t.mock.timers.tick(1500);
  assert.deepEqual(calls,[{key:'row',action:'compact',afterTurn:'t'}]);
});

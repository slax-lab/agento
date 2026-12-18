import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConversationPool } from '../src/conversation-pool';
import { TaskDeduplicator } from '../src/ai-tools';
import { StdioRPC, type ProcessTransport } from '../src/stdio';
import { noCapabilities, type ChatAgent } from '../src/agent';
import { emptyConversation, reduceFrame, KimiClient } from '../src/kimi';

test('Switching chats reuses subscriptions, preserves running tasks and drops revoked devices', async () => {
  let opened = 0, closed = 0;
  const client = { watch(_d: string, id: string, frame: any, status: any) { opened++; frame({ type: 'turns', turns: [{ turn_id: id, ordinal: 0, status: id === 'a' ? 'running' : 'ended', items: [] }], has_more: false }); status('已连接'); return () => closed++; }, capabilities: async () => noCapabilities() } as unknown as ChatAgent;
  const pool = new ConversationPool(() => {}, 2), a = pool.open('a', client, 'd', 'a', '/'); await pool.ready(a);
  const b = pool.open('b', client, 'd', 'b', '/'); assert.equal(pool.open('a', client, 'd', 'a', '/'), a); assert.equal(opened, 2);
  pool.open('c', client, 'd', 'c', '/'); assert.equal(pool.get('a'), a); assert.equal(pool.get('b'), undefined); assert.equal(closed, 1);
  pool.reconcile(new Set(['c'])); assert.equal(pool.get('a'), undefined); assert.equal(closed, 2); assert.notEqual(b, a); pool.closeAll();
});
test('Duplicate task calls share one result and failed/changed calls never replay writes', async () => {
  const tasks = new TaskDeduplicator(); let writes = 0;
  const create = async () => { writes++; await new Promise(r => setTimeout(r, 5)); return { taskId: 'one' }; };
  const [a, b] = await Promise.all([tasks.run('key', { prompt: 'a' }, create), tasks.run('key', { prompt: 'a' }, create)]);
  assert.equal(writes, 1); assert.deepEqual(a, b); assert.throws(() => tasks.run('key', { prompt: 'b' }, create), /different task/);
  const failure = () => { writes++; throw new Error('lost acknowledgement'); };
  await assert.rejects(tasks.run('failure', {}, failure)); await assert.rejects(tasks.run('failure', {}, failure)); assert.equal(writes, 2);
});
test('Stdio disconnect rejects pending RPC without resending a task', async () => {
  let sent = 0; const transport: ProcessTransport = { write: async () => { sent++; }, close: () => {} }, rpc = new StdioRPC(transport);
  const turn = rpc.rpc('session/prompt', { prompt: 'work' }); transport.onClose?.('disconnected'); await assert.rejects(turn, /disconnected/); assert.equal(sent, 1); assert.equal(rpc.isClosed, true);
});
test('Kimi replaces the task plan on reconnect and clears it on an empty todo snapshot', () => {
  const todo = { type: 'todo', agent_id: 'main', session_id: 'session', items: [
    { title: 'Verify progress', status: 'in_progress' }, { title: 'Test', status: 'done' },
  ] };
  const live = reduceFrame(emptyConversation(), todo);
  const resumed = reduceFrame(live, todo);
  assert.deepEqual(resumed.plan, [{ step: 'Verify progress', status: 'in_progress' }, { step: 'Test', status: 'completed' }]);
  assert.deepEqual(reduceFrame(resumed, { ...todo, items: [] }).plan, []);
});

test('Kimi todo, goal and context frames render as progress without adding duplicate messages', () => {
  let c = reduceFrame(emptyConversation(), { type: 'todo', items: [{ title: 'Verify', status: 'done' }] });
  c = reduceFrame(c, { type: 'goal', goal: { objective: 'Ship', status: 'active' } }); c = reduceFrame(c, { type: 'context', context_tokens: 100, max_context_tokens: 1000 });
  assert.deepEqual(c.plan, [{ step: 'Verify', status: 'completed' }]); assert.equal(c.goal.objective, 'Ship'); assert.equal(c.usage.contextTokens, 100); assert.equal(c.turns.length, 0);
});
test('Kimi exposes only prompt capabilities present in the connected host schema', async () => {
  const client = new KimiClient({ uuid: () => 'id', load: async () => ({ accessToken: 't', refreshToken: 'r', deviceId: 'd', expiresAt: Date.now() + 900000 }), save: async () => {}, socket: () => { throw new Error('unused'); }, request: async url => ({ status: 200, text: JSON.stringify(url.endsWith('openapi.json') ? { paths: { '/api/v1/sessions/{session_id}/prompts': { post: { requestBody: { content: { 'application/json': { schema: { properties: { plan_mode: {} } } } } } } } } } : {}) }) });
  await client.restore(); const caps = await client.capabilities('d', 's'); assert.equal(caps.plan, true); assert.equal(caps.goal, false);
});

test('Claude stream snapshots preserve running state and never auto-approve tools', async () => {
  const { ClaudeClient } = await import('../src/claude'); const writes: any[] = []; let serial = 0;
  const transport: ProcessTransport = { close: () => {}, write: async m => { writes.push(m); if (m.type === 'control_request') queueMicrotask(() => transport.onMessage?.({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [{ name: 'review', description: 'Review' }], models: [] } } })); } };
  const client = new ClaudeClient({ available: async () => true, uuid: () => String(++serial), sessions: async () => [], history: async () => [], process: async (_cwd, args) => { assert.deepEqual(args.slice(-3), ['--add-dir', '/b', '/c']); return transport; } });
  const session = await client.createSession('local', '/tmp', {workspaceRoots: ['/tmp', '/b', '/c']}), pool = new ConversationPool(() => {}), entry = pool.open('s', client, 'local', session.id, '/tmp');
  await pool.ready(entry); await client.send('local', session.id, 'hello', 'message');
  transport.onMessage?.({ type: 'assistant', uuid: 'a', message: { content: [{ type: 'text', text: 'working' }] } });
  assert.equal(entry.conversation.turns.some(t => t.status === 'running'), true);
  transport.onMessage?.({ type: 'control_request', request_id: 'approve', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo ok' } } });
  assert.equal(entry.conversation.interactions.length, 1); assert.equal(writes.some(w => w.type === 'control_response'), false);
  await client.answer('local', session.id, 'approve', { decision: 'rejected' }); assert.equal(writes.at(-1).response.response.behavior, 'deny');
  transport.onMessage?.({ type: 'result', usage: { input_tokens: 1, output_tokens: 2 }, is_error: false });
  assert.equal(entry.conversation.turns.some(t => t.status === 'running'), false); pool.closeAll(); client.suspend();
});

test('A local Claude Code conversation opens read-only from its transcript while the CLI is turned off', async () => {
  const { ClaudeClient } = await import('../src/claude'); let starts = 0;
  const history = [{ type: 'user', uuid: 'u', message: { content: 'hello' } }, { type: 'assistant', uuid: 'a', message: { content: [{ type: 'text', text: 'hi' }] } }];
  const client = new ClaudeClient({ available: async () => false, uuid: () => 'x', sessions: async () => [{ id: 's', title: 't', updated_at: '' }], history: async () => history, process: async () => { starts++; throw new Error('unreachable'); } });
  await client.sessions('localhost');
  const pool = new ConversationPool(() => {}), entry = pool.open('s', client, 'localhost', 's', '/tmp');
  await pool.ready(entry);
  assert.equal(starts, 0);
  assert.equal(entry.conversation.turns.length, 2);
  assert.match(entry.capabilities.readOnly || '', /已在设置中关闭/);
  pool.closeAll();
});

test('A Codex thread another window is writing still shows its history, read-only, without host backoff', async () => {
  const { CodexClient } = await import('../src/codex');
  const stream: any = { isClosed: false, close() {}, subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string) => {
    if (method === 'thread/resume') throw new Error('thread t already has an active writer');
    if (method === 'thread/turns/list') return { data: [{ id: 'turn', status: 'completed', items: [{ type: 'agentMessage', id: 'm', text: 'earlier reply' }] }], nextCursor: null };
    if (method === 'model/list') return { data: [] };
    return {};
  } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  const pool = new ConversationPool(() => {}), entry = pool.open('t', client, 'localhost', 't', '/tmp');
  await pool.ready(entry, 5000);
  assert.equal(entry.status, '已连接');
  assert.equal(entry.conversation.turns.length, 1);
  assert.match(entry.capabilities.readOnly || '', /另一个 Codex 窗口/);
  const second = pool.open('u', client, 'localhost', 'u', '/tmp');
  await pool.ready(second, 5000);
  pool.closeAll(); client.suspend();
});

test('Codex routes images, skills, goal and plan through their native protocol fields', async () => {
  const { CodexClient } = await import('../src/codex'); const calls: any[] = [];
  const stream: any = { isClosed: false, close() {}, subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => { calls.push({ method, params });
    if (method === 'fs/createUniqueDirectory') return {path:params.path};
    if (method === 'command/exec') return {exitCode:0};
    if (method === 'fs/getMetadata') return {isFile:true,sizeBytes:1};
    if (method === 'model/list') return { data: [{ model: 'test-model', isDefault: true }] }; return {}; } };
  stream.codexHome='/remote/codex';
  const client = new CodexClient({randomSecret: () => 'test'} as any, { available: async () => true, connect: async () => stream });
  await client.send('local', 's', 'work', 'message', { plan: true, goal: 'test goal', skill: { name: 'review', description: '', path: '/skills/review/SKILL.md' }, attachments: [{ id: 'a', name: 'a.png', mime: 'image/png', size: 1, data: 'AA==' }] });
  assert.equal(calls.find(c => c.method === 'thread/goal/set').params.objective, 'test goal'); const turn = calls.find(c => c.method === 'turn/start').params;
  assert.deepEqual(calls.find(c => c.method === 'fs/writeFile').params, {path:'/remote/codex/sessions/agent-connect/s/test/a.png',dataBase64:'AA=='});
  assert.equal(turn.collaborationMode.mode, 'plan'); assert.equal(turn.input[1].url, 'data:image/png;base64,AA=='); assert.equal(turn.input[2].path, '/skills/review/SKILL.md'); assert.equal(turn.clientUserMessageId, 'message'); client.suspend();
});

test('Model lists keep every provider and the reasoning levels each host advertises', async () => {
  const { kimiModels } = await import('../src/kimi'); const { codexModels } = await import('../src/codex');
  const kimi = kimiModels([
    { provider: 'slax', model: 'slax/deepseek-flash', display_name: 'slax/deepseek-flash', support_efforts: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'high', capabilities: ['thinking'] },
    { provider: 'managed:kimi-code', model: 'kimi-code/k3.1-pro', display_name: 'K3.1 Pro', support_efforts: ['low', 'high', 'max'], capabilities: ['always_thinking'] },
    { provider: 'managed:kimi-code', model: 'kimi-code/kimi-for-coding-highspeed', display_name: 'K2.7 Code Highspeed' },
    { provider: 'broken' },
  ]);
  assert.deepEqual(kimi.map(m => [m.id, m.group, m.defaultEffort, m.thinking]), [['slax/deepseek-flash', 'slax', 'high', 'toggle'], ['kimi-code/k3.1-pro', 'managed:kimi-code', 'high', 'always'], ['kimi-code/kimi-for-coding-highspeed', 'managed:kimi-code', undefined, 'none']]);
  const codex = codexModels([{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'low' }, { model: 'internal', hidden: true }]);
  assert.deepEqual(codex, [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'ultra'], defaultEffort: 'low', thinking: 'always' }]);
});

test('Conversation reports its real model, reasoning level and permission', () => {
  let c = reduceFrame(emptyConversation(), { type: 'agent', agent_id: 'main', model: 'slax/claude-opus-5.5', thinking: 'high', permission_mode: 'auto' });
  assert.deepEqual([c.model, c.effort, c.permission], ['slax/claude-opus-5.5', 'high', 'auto']);
  c = reduceFrame(c, { type: 'agent', agent_id: 'worker', model: 'other', thinking: 'low' });
  assert.equal(c.model, 'slax/claude-opus-5.5'); assert.equal(c.effort, 'high');
  c = reduceFrame(c, { type: 'model', model: 'gpt-6.2-sol', effort: 'xhigh', permission: 'on-request' });
  assert.deepEqual([c.model, c.effort, c.permission], ['gpt-6.2-sol', 'xhigh', 'on-request']);
});

test('Chosen reasoning level reaches Kimi as thinking and Codex as effort', async () => {
  const bodies: any[] = [];
  const kimi = new KimiClient({ uuid: () => 'id', load: async () => ({ accessToken: 't', refreshToken: 'r', deviceId: 'd', expiresAt: Date.now() + 900000 }), save: async () => {}, socket: () => { throw new Error('unused'); }, request: async (url, options) => { if (url.includes('/prompts')) bodies.push(JSON.parse(String(options?.body))); return { status: 200, text: '{}' }; } });
  await kimi.restore(); await kimi.send('d', 's', 'hi', 'p1', { model: 'kimi-code/k3.1-pro', effort: 'max' });
  assert.equal(bodies[0].model, 'kimi-code/k3.1-pro'); assert.equal(bodies[0].thinking, 'max');
  await kimi.send('d', 's', 'hi', 'p2'); assert.equal('thinking' in bodies[1], false);
  const { CodexClient } = await import('../src/codex'); const calls: any[] = [];
  const stream: any = { isClosed: false, close() {}, subscribe: () => () => {}, subscribeClose: () => () => {}, rpc: async (method: string, params: any) => { calls.push({ method, params }); if (method === 'model/list') return { data: [{ model: 'gpt-6.2-sol', isDefault: true, defaultReasoningEffort: 'low' }] }; return {}; } };
  const codex = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  await codex.send('local', 's', 'work', 'm1', { effort: 'xhigh' }); assert.equal(calls.find(c => c.method === 'turn/start').params.effort, 'xhigh');
  calls.length = 0; await codex.send('local', 's', 'plan', 'm2', { plan: true });
  assert.equal(calls.find(c => c.method === 'turn/start').params.collaborationMode.settings.reasoning_effort, 'low'); codex.suspend();
});

test('Codex observes native usage pushes without opening or resuming a conversation', async () => {
  const { CodexClient } = await import('../src/codex'); const calls: string[] = [], listeners = new Set<(m: any) => void>(), usage: any[] = [];
  const stream: any = { isClosed: false, close() { listeners.clear(); }, subscribe(fn: any) { listeners.add(fn); return () => listeners.delete(fn); }, subscribeClose: () => () => {}, rpc: async (method: string) => { calls.push(method); return { data: [] }; } };
  const client = new CodexClient({} as any, { available: async () => true, connect: async () => stream });
  client.onUsage = (device, frame) => usage.push({ device, frame });
  await client.quota('local');
  for (const listener of listeners) listener({ method: 'thread/tokenUsage/updated', params: { threadId: 'unopened', tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, totalTokens: 120 } } } });
  assert.equal(usage.length, 1); assert.equal(usage[0].frame.session_id, 'unopened');
  assert.deepEqual(calls, ['account/rateLimits/read', 'account/read']); client.suspend();
});


test('a failed draft preflight is retryable with the same key but a lost write is not', async () => {
  const tasks = new TaskDeduplicator();
  let checks = 0, writes = 0;
  const run = () => tasks.run('draft', { text: 'hello' }, async () => {
    writes++;
    throw Error('lost reply');
  }, async () => { if (++checks === 1) throw Error('Tunnel timeout'); });
  await Promise.all([assert.rejects(run(), /Tunnel timeout/), assert.rejects(run(), /Tunnel timeout/)]);
  assert.equal(checks, 1);
  assert.equal(writes, 0);
  await assert.rejects(run(), /lost reply/);
  await assert.rejects(run(), /lost reply/);
  assert.equal(checks, 2);
  assert.equal(writes, 1);
});

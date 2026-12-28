import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { agentApi as create, manageApi as manage } from '../src/agent-api.mjs';

const manageApi = manage as (b: any, input: any) => any;
const agentApi = create as (b: any, options: any) => any;

function setup(t: { after(fn: () => void): void }, slow = false) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('sharing', { enabled: true, deviceId: 'd1', cwd: '/w' });
  const calls: any[] = [];
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const agent = {
    isolatedChat: true,
    async ask(o: any) {
      calls.push(o);
      o.created({ sessionId: o.previous || 's' + calls.length, cwd: o.previousCwd || (o.worktree ? '/wt/' + calls.length : o.config.cwd) });
      o.status('执行中');
      if (slow) await gate;
      return '答复：' + o.text;
    },
  };
  const life = new AbortController();
  t.after(() => life.abort());
  const api = agentApi(b, { agent: () => agent, signal: life.signal, wait: 50 });
  manageApi(b, { op: 'enable', enabled: true });
  const chat = manageApi(b, { op: 'create', name: '外部团队' }).token;
  const exec = manageApi(b, { op: 'create', name: '同事', allow: ['execute'] }).token;
  return { b, api, calls, chat, exec, release, agent };
}
const mcp = (api: any, token: string, body: any) =>
  api.request({ method: 'POST', path: '/mcp', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
const call = (api: any, token: string, name: string, args: any) =>
  mcp(api, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).then((r: any) => JSON.parse(r.body).result);

test('tokens authenticate, are stored as hashes and can be revoked', async (t) => {
  const { b, api, chat } = setup(t);
  assert.ok(!JSON.stringify(b.setting('agentApi')).includes(chat));
  assert.equal((await api.request({ method: 'POST', path: '/mcp', headers: {}, body: '{}' })).status, 401);
  assert.equal((await mcp(api, chat + 'x', {})).status, 401);
  const init = JSON.parse((await mcp(api, chat, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).body);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const list = JSON.parse((await mcp(api, chat, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body);
  assert.deepEqual(list.result.tools.map((x: any) => x.name), ['ask', 'get_result']);
  const id = manageApi(b, { op: 'list' }).tokens[0].id;
  manageApi(b, { op: 'revoke', id });
  assert.equal((await mcp(api, chat, { jsonrpc: '2.0', id: 3, method: 'ping' })).status, 401);
  manageApi(b, { op: 'enable', enabled: false });
});

test('MCP ask runs the shared Agent as the token holder and continues a conversation', async (t) => {
  const { b, api, calls, chat } = setup(t);
  const first = await call(api, chat, 'ask', { question: '同步为什么慢' });
  assert.match(first.content[0].text, /^答复：同步为什么慢/);
  assert.equal(calls[0].speaker.name, '外部团队');
  assert.deepEqual(calls[0].speaker.permissions, ['chat']);
  assert.equal(calls[0].worktree, false);
  assert.equal(b.q('SELECT session FROM shared_chats').length, 1);
  const conversation = /会话：([\w-]+)/.exec(first.content[0].text)![1];
  await call(api, chat, 'ask', { question: '再说细一点', conversation });
  assert.equal(calls[1].previous, 's1');
  const denied = await call(api, chat, 'review_pr', { pr: '942' });
  assert.equal(denied.isError, true);
  assert.equal(calls.length, 2);
  assert.equal(manageApi(b, { op: 'list' }).audit.length, 2);
});

test('long MCP work returns a task id, then get_result returns the answer', async (t) => {
  const { api, calls, exec, chat, release } = setup(t, true);
  const started = await call(api, exec, 'review_pr', { pr: 'https://github.com/slax-lab/slax-reader/pull/942' });
  const task = /任务 (T-[\w-]+)/.exec(started.content[0].text)![1];
  assert.equal(calls[0].worktree, true);
  assert.match(calls[0].text, /审查这个 PR/);
  assert.equal((await call(api, chat, 'get_result', { task })).isError, true);
  release();
  const done = await call(api, exec, 'get_result', { task });
  assert.match(done.content[0].text, /^答复：审查这个 PR/);
});

test('OpenAI chat completions stream progress as reasoning and the answer as content', async (t) => {
  const { api, calls, chat } = setup(t);
  const models = JSON.parse((await api.request({ method: 'GET', path: '/openai/v1/models', headers: { authorization: 'Bearer ' + chat }, body: '' })).body);
  assert.equal(models.data[0].id, 'shared-agent');
  const send = (messages: any[], stream: boolean) =>
    api.request({ method: 'POST', path: '/openai/v1/chat/completions', headers: { authorization: 'Bearer ' + chat }, body: JSON.stringify({ model: 'shared-agent', stream, messages }) });
  const head = await send([{ role: 'system', content: 'x' }, { role: 'user', content: '你好' }], true);
  assert.equal(head.headers['Content-Type'], 'text/event-stream');
  await new Promise((r) => setTimeout(r, 10));
  const out = api.poll({ stream: head.stream, cursor: 0 });
  assert.equal(out.done, true);
  const text = out.chunks.join('');
  assert.match(text, /"reasoning_content":"· 执行中/);
  assert.match(text, /"content":"答复：你好"/);
  assert.ok(text.endsWith('data: [DONE]\n\n'));
  const next = await send([{ role: 'user', content: '你好' }, { role: 'assistant', content: '答复：你好' }, { role: 'user', content: '继续' }], false);
  await new Promise((r) => setTimeout(r, 10));
  const body = JSON.parse(api.poll({ stream: next.stream, cursor: 0 }).chunks.join(''));
  assert.equal(body.choices[0].message.content, '答复：继续');
  assert.equal(calls[1].previous, 's1');
  assert.equal(calls[1].text, '继续');
});

const user = (content: string) => ({ role: 'user', content });
const request = (api: any, token: string, body: any, headers = {}) =>
  api.request({ method: body ? 'POST' : 'GET', path: '/openai/v1/' + (body ? 'chat/completions' : 'models'),
    headers: { authorization: 'Bearer ' + token, ...headers }, body: JSON.stringify(body) });

async function complete(api: any, token: string, body: any, headers = {}) {
  const head = await request(api, token, body, headers);
  assert.equal(head.status, 200, head.body);
  await new Promise((resolve) => setImmediate(resolve));
  const out = api.poll({ stream: head.stream, cursor: 0 });
  assert.equal(out.done, true);
  return { id: head.headers['X-Conversation-Id'], body: JSON.parse(out.chunks.join('')) };
}

test('model grants on one key route each call to its share, including MCP discovery and execution', async (t) => {
  const { api, b, chat, calls } = setup(t);
  const id = manageApi(b, { op: 'list' }).tokens[0].id;
  b.set('sharing:other', { enabled: true, deviceId: 'd2', cwd: '/other', model: 'actual', runtimePermission: 'auto', prompt: 'private' });
  const models = [
    { model: 'docs', shareId: '', allow: ['chat'] },
    { model: 'team/reviewer', shareId: 'other', allow: ['execute'] },
  ];
  const save = (rows: any[]) => manageApi(b, { op: 'update', name: 'Alice', id, models: rows });
  assert.throws(() => save([models[0], models[0]]), /重复/);
  assert.throws(() => save([]));
  assert.throws(() => save([{ ...models[0], shareId: 'absent' }]));
  assert.throws(() => save([{ ...models[0], model: 'a b' }]));
  assert.throws(() => save(Array(17).fill(models[0])));
  const saved = save(models);
  assert.doesNotMatch(JSON.stringify(saved), /private|tka_|"hash"/);
  const list = async () => JSON.parse((await request(api, chat, null)).body).data.map((v: any) => v.id);
  assert.deepEqual(await list(), ['docs', 'team/reviewer']);
  for (const model of ['shared-agent', 'actual', undefined])
    assert.equal((await request(api, chat, { model, messages: [user('no')] })).status, 404);
  const discovered = JSON.parse((await mcp(api, chat, { id: 2, method: 'tools/list' })).body).result.tools;
  assert.deepEqual(discovered.map((x: any) => x.name), ['ask', 'review_pr', 'query_ops', 'fix_pr', 'get_result']);
  assert.deepEqual(discovered[1].inputSchema.properties.model.enum, ['team/reviewer']);
  assert.ok(discovered[1].inputSchema.required.includes('model'));
  assert.ok((await call(api, chat, 'review_pr', { model: 'docs', pr: '5' })).isError);
  assert.ok((await call(api, chat, 'review_pr', { pr: '5' })).isError);
  assert.equal(calls.length, 0);
  const asked = await call(api, chat, 'ask', { question: 'docs', conversation: 'upstream' });
  assert.equal(asked.structuredContent.model, 'docs');
  assert.equal(calls[0].config.deviceId, 'd1');
  const result = await complete(api, chat, { model: 'team/reviewer', conversation_id: 'upstream', messages: [user('test')] });
  assert.equal(result.body.model, 'team/reviewer');
  assert.equal(calls[1].previous, undefined);
  assert.equal(calls[1].config.model, 'actual');
  assert.equal(calls[1].config.deviceId, 'd2');
  assert.equal(calls[1].worktree, true);
  const review = await call(api, chat, 'review_pr', { pr: '5', model: 'team/reviewer' });
  assert.equal(review.structuredContent.model, 'team/reviewer');
  assert.ok(!review.isError);
  save([models[0], { ...models[1], allow: ['chat'] }]);
  await complete(api, chat, { model: 'team/reviewer', conversation_id: 'upstream', messages: [user('new')] });
  assert.equal(calls.at(-1).previous, undefined);
  assert.equal(calls.at(-1).worktree, false);
  assert.ok((await call(api, chat, 'get_result', { task: review.structuredContent.task })).isError);
  b.set('sharing:other', { enabled: false });
  assert.deepEqual(await list(), ['docs']);
  assert.ok((await call(api, chat, 'ask', { model: 'team/reviewer', question: 'no' })).isError);
});

test('legacy credentials still authenticate with their original permissions after the upgrade', async (t) => {
  const { b, api, calls, exec } = setup(t);
  const token = b.setting('agentApi').tokens[1];
  delete token.models;
  token.allow = ['chat', 'execute'];
  b.set('agentApi', { enabled: true, tokens: [token] });
  assert.deepEqual(manageApi(b, { op: 'list' }).tokens[0].models, [{ model: 'shared-agent', shareId: '', allow: token.allow }]);
  await complete(api, exec, { model: 'shared-agent', messages: [user('hello')] });
  assert.equal(calls[0].worktree, true);
});

test('new upstream chats, forks, identical openings, explicit IDs and different callers remain isolated', async (t) => {
  const { api, calls, chat, exec, b } = setup(t);
  const send = (messages: any[], options = {}, headers = {}) => complete(api, chat, { messages, ...options }, headers);
  const first = await send([user('hello')]);
  const second = await send([user('hello')]);
  assert.ok(first.id && second.id && first.id !== second.id);
  assert.equal(calls[1].previous, undefined);
  // Ambiguous history cannot select either session.
  await send([user('hello'), { role: 'assistant', content: '答复：hello' }, user('more')]);
  assert.equal(calls[2].previous, undefined);
  assert.match(calls[2].text, /hello/);
  await send([user('more')], {}, { 'x-conversation-id': first.id });
  assert.equal(calls[3].previous, 's1');
  await send([user('different')], { conversation_id: second.id });
  assert.equal(calls[4].previous, 's2');
  await complete(api, exec, { conversation_id: second.id, messages: [user('different')] });
  assert.equal(calls[5].previous, undefined);
  await send([user('hello'), { role: 'assistant', content: 'alternative' }, user('fork')]);
  assert.equal(calls[6].previous, undefined);
  b.set('sharing', { ...b.sharing(), prompt: 'new role' });
  await send([user('new')], { conversation_id: first.id });
  assert.equal(calls[7].previous, undefined);
  assert.equal((await request(api, chat, { messages: [user('test')], conversation_id: {} })).status, 400);
});

test('only recover missing API worktrees before submission and retain the original project roots', async (t) => {
  const { b, api, calls, exec, agent } = setup(t);
  b.set('sharing', { ...b.sharing(), additionalDirs: ['/tools'] });
  const send = () => complete(api, exec, { conversation_id: 'one', messages: [user('go')] });
  await send();
  const row = b.q("SELECT body FROM settings WHERE key GLOB 'shared/api/*'")[0];
  assert.deepEqual(JSON.parse(String(row.body)).roots, ['/w', '/tools']);
  b.run('DELETE FROM shared_checkouts');
  await send();
  assert.equal(calls.at(-1).previous, undefined);
  const ask = agent.ask;
  agent.ask = async (o: any) => {
    if (o.previous) throw Error('附加 worktree 已变化，请开启新对话');
    return ask(o);
  };
  await send();
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).previous, undefined);
  agent.ask = async (o: any) => {
    await ask(o);
    throw Error('附加 worktree 已变化，请开启新对话');
  };
  assert.match((await send()).body.choices[0].message.content, /处理失败/);
  assert.equal(calls.length, 4);
});

test('reject concurrent requests on one chat, stream tool steps once and keep tool data private', async (t) => {
  const { api, chat, agent, release } = setup(t, true);
  const ask = agent.ask;
  agent.ask = async (o: any) => {
    o.status('Bash · secret-command');
    o.onTool({ name: 'Read', status: 'started', index: 0, input: 'secret-input' });
    const result = await ask(o);
    o.onTool({ name: 'Read', status: 'failed', index: 0, output: 'secret-output' });
    return result;
  };
  const body = { stream: true, conversation_id: 'busy', messages: [user('probe')] };
  const head = await request(api, chat, body);
  assert.equal((await request(api, chat, body)).status, 409);
  const first = api.poll({ stream: head.stream, cursor: 0 });
  assert.equal(first.done, false);
  assert.match(first.chunks.join(''), /"agent_tool":\{"name":"Read","status":"started"/);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  const rest = api.poll({ stream: head.stream, cursor: first.cursor });
  assert.equal(rest.done, true);
  assert.match(rest.chunks.join(''), /"status":"failed"/);
  assert.doesNotMatch(rest.chunks.join(''), /"status":"started"/);
  assert.doesNotMatch([...first.chunks, ...rest.chunks].join(''), /secret-|tool_calls/);
});

test('recreating the default Agent cannot inherit the removed share’s keys', async (t) => {
  const { b, api, chat, calls } = setup(t);
  const { removeShare } = await import('../src/shares.mjs');
  b.set('sharing', { ...b.sharing(), account: 'bot', revision: 'v1', runtimePermission: 'full-access' });
  await call(api, chat, 'ask', { question: 'hello' });
  assert.equal(calls[0].config.runtimePermission, undefined);
  removeShare(b, { shareId: '', revision: 'v1' });
  b.set('sharing', { enabled: true, account: 'new', deviceId: 'd1', cwd: '/other' });
  assert.deepEqual(JSON.parse((await request(api, chat, null)).body).data, []);
  assert.ok((await call(api, chat, 'ask', { question: 'not allowed' })).isError);
  assert.equal(calls.length, 1);
});

test('rename changes the published model ID in place without restoring a stale grant or replacing the key', async (t) => {
  const { b, api, calls, chat } = setup(t);
  const { id, hash } = b.setting('agentApi').tokens[0];
  const rename = (from: string, model: string) =>
    manageApi(b, { op: 'rename', id, from, model, shareId: 'other', allow: ['execute'] });
  assert.throws(() => rename('shared-agent', 'bad name'));
  const result = rename('shared-agent', '团队/问答-01');
  assert.equal(result.token, undefined);
  assert.equal(b.setting('agentApi').tokens[0].hash, hash);
  assert.throws(() => rename('shared-agent', 'stale'), /刷新/);
  assert.deepEqual(JSON.parse((await request(api, chat, null)).body).data.map((m: any) => m.id), ['团队/问答-01']);
  assert.equal((await request(api, chat, { model: 'shared-agent', messages: [user('no')] })).status, 404);
  const current = await complete(api, chat, { model: '团队/问答-01', messages: [user('yes')] });
  assert.equal(current.body.model, '团队/问答-01');
  assert.equal(calls[0].config.deviceId, 'd1');
  assert.deepEqual(calls[0].speaker.permissions, ['chat']);
  const list = JSON.parse((await mcp(api, chat, { id: 1, method: 'tools/list' })).body);
  assert.deepEqual(list.result.tools[0].inputSchema.properties.model.enum, ['团队/问答-01']);
  assert.ok((await call(api, chat, 'review_pr', { model: '团队/问答-01', pr: '1' })).isError);
});

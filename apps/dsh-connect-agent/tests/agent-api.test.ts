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
      o.created({ sessionId: o.previous || 's' + calls.length, cwd: o.previousCwd || (o.worktree ? '/wt/' + calls.length : '/w') });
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
  return { b, api, calls, chat, exec, release };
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
  assert.deepEqual(list.result.tools.map((x: any) => x.name), ['ask', 'review_pr', 'query_ops', 'fix_pr', 'get_result']);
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

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isolatedAgent, reserve } from './sharing.mjs';

// The shared Agent as an MCP server and an OpenAI-compatible model, reached
// through the Agento relay. Each access token is one caller with its own
// permissions; the share's Skill and prompt still decide what the Agent does.
const KEY = 'agentApi';
const AUDIT = 'agentApi/audit';
const MODEL = 'shared-agent';
const WAIT = 40000;
const json = (status, value, headers = {}) => ({
  status,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(value),
});
const hash = (token) => createHash('sha256').update(token).digest('hex');
const grantsOf = (allow) => (Array.isArray(allow) && allow.includes('execute') ? ['chat', 'execute'] : ['chat']);
const channelOf = (token, conversation) =>
  'shared/api/' + JSON.stringify([token.id, conversation, token.allow.includes('execute')]);

export const apiSettings = (b) => {
  const v = b.setting(KEY);
  return { enabled: v.enabled === true, tokens: Array.isArray(v.tokens) ? v.tokens : [] };
};

export function listApi(b) {
  const cfg = apiSettings(b);
  return {
    enabled: cfg.enabled,
    tokens: cfg.tokens.map(({ id, name, allow, createdAt, lastUsed }) => ({ id, name, allow, createdAt, lastUsed })),
    audit: (b.setting(AUDIT).rows || []).slice(-50).reverse(),
  };
}

export function manageApi(b, input) {
  const cfg = apiSettings(b);
  if (input.op === 'enable') b.set(KEY, { ...cfg, enabled: input.enabled === true });
  else if (input.op === 'create') {
    const name = String(input.name || '').trim().slice(0, 60);
    if (!name) throw Error('请填写调用方名称');
    if (cfg.tokens.length >= 32) throw Error('最多 32 个访问凭证');
    const token = 'tka_' + randomBytes(32).toString('base64url');
    const entry = { id: randomUUID().slice(0, 8), name, hash: hash(token), allow: grantsOf(input.allow), createdAt: Date.now() };
    b.set(KEY, { ...cfg, tokens: [...cfg.tokens, entry] });
    return { ...listApi(b), token };
  } else if (input.op === 'revoke') b.set(KEY, { ...cfg, tokens: cfg.tokens.filter((t) => t.id !== input.id) });
  else if (input.op !== 'list') throw Error('未知操作');
  return listApi(b);
}

function callerOf(b, headers) {
  const cfg = apiSettings(b);
  const m = /^Bearer\s+(tka_[\w-]{43})$/.exec(headers.authorization || '');
  if (!cfg.enabled || !m) return;
  const want = Buffer.from(hash(m[1]), 'hex');
  return cfg.tokens.find((t) => {
    const have = Buffer.from(t.hash, 'hex');
    return have.length === want.length && timingSafeEqual(have, want);
  });
}

function audit(b, row) {
  b.set(AUDIT, { rows: [...(b.setting(AUDIT).rows || []), row].slice(-200) });
}

export const tools = [
  {
    name: 'ask',
    description:
      'Ask the shared Agent a question about Slax Reader. Pass conversation from an earlier answer to continue it.',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: { question: { type: 'string' }, conversation: { type: 'string' } },
    },
  },
  {
    name: 'review_pr',
    description:
      'Review a slax-lab/slax-reader pull request with the owner’s review rules. Needs execute access. Returns a task id when not done within 40 seconds.',
    inputSchema: {
      type: 'object',
      required: ['pr'],
      properties: { pr: { type: 'string', description: 'PR URL or number' }, focus: { type: 'string' } },
    },
  },
  {
    name: 'query_ops',
    description: 'Read-only investigation of Slax Reader production data, logs and alerts. Needs execute access.',
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' } } },
  },
  {
    name: 'fix_pr',
    description: 'Fix a Slax Reader problem on a new branch and open a pull request. Needs execute access.',
    inputSchema: { type: 'object', required: ['problem'], properties: { problem: { type: 'string' } } },
  },
  {
    name: 'get_result',
    description: 'Wait up to 40 seconds for a task started by another tool and return its status or answer.',
    inputSchema: { type: 'object', required: ['task'], properties: { task: { type: 'string' } } },
  },
];
const prompts = {
  ask: (a) => a.question,
  review_pr: (a) => '审查这个 PR：' + a.pr + (a.focus ? '\n重点：' + a.focus : ''),
  query_ops: (a) => '只读排查线上：' + a.question,
  fix_pr: (a) => '修复并提交 PR：' + a.problem,
};
const fieldOf = { ask: 'question', review_pr: 'pr', query_ops: 'question', fix_pr: 'problem' };

export function agentApi(b, { agent, signal: life, wait: limit = WAIT }) {
  const jobs = new Map();
  const streams = new Map();
  const prune = () => {
    const old = Date.now() - 6 * 3600000;
    for (const [id, j] of jobs) if (j.end && j.end < old) jobs.delete(id);
    for (const [id, s] of streams) if (s.done && s.at < Date.now() - 600000) streams.delete(id);
  };

  function start(token, kind, text, conversation, keep) {
    prune();
    const share = b.sharing('');
    if (!share.enabled || !share.deviceId) throw Error('共享 Agent 未启用');
    const running = [...jobs.values()].filter((j) => !j.end);
    if (running.filter((j) => j.token === token.id).length >= 2 || running.length >= 4)
      throw Error('正在处理的任务过多，请稍后再试');
    const run = token.allow.includes('execute');
    const conv = /^[\w-]{1,64}$/.test(conversation || '') ? conversation : randomUUID();
    const channel = channelOf(token, conv);
    const prior = b.setting(channel);
    if (running.some((j) => j.channel === channel)) throw Error('这个对话还在处理上一条消息');
    const job = {
      id: 'T-' + randomUUID().slice(0, 8),
      token: token.id,
      conversation: keep || conv,
      channel,
      kind,
      status: '排队中',
      reply: '',
      partial: '',
      start: Date.now(),
      waiters: new Set(),
      abort: new AbortController(),
    };
    jobs.set(job.id, job);
    const notify = () => {
      for (const w of [...job.waiters]) w();
    };
    const finish = (patch) => {
      Object.assign(job, patch, { end: Date.now() });
      // A new chat keeps its Agent conversation under the chat's stable key.
      if (keep && !job.error) b.set(channelOf(token, keep), b.setting(channel));
      audit(b, {
        at: job.start,
        caller: token.name,
        kind,
        text: Array.from(text).slice(0, 120).join(''),
        status: job.error ? '失败' : '完成',
        seconds: Math.round((job.end - job.start) / 1000),
      });
      notify();
    };
    const cfg = apiSettings(b);
    b.set(KEY, { ...cfg, tokens: cfg.tokens.map((t) => (t.id === token.id ? { ...t, lastUsed: Date.now() } : t)) });
    Promise.resolve()
      .then(() =>
        isolatedAgent(agent()).ask({
          config: { ...share, sessionOnly: true },
          previous: prior.sessionId,
          previousCwd: prior.cwd,
          previousAdditionalDirs: prior.additionalDirs,
          execute: false,
          worktree: run,
          speaker: { openId: 'api:' + token.id, name: token.name, chat: 'api', permissions: token.allow },
          text,
          partial: (t) => {
            job.partial = t;
            notify();
          },
          status: (s) => {
            job.status = s;
            notify();
          },
          signal: AbortSignal.any([life, job.abort.signal, AbortSignal.timeout(run ? 3600000 : 600000)]),
          created: ({ sessionId, cwd, additionalDirs }) =>
            b.tx(() => {
              reserve(
                b,
                { ...share, sessionOnly: !run },
                { sessionId, cwd },
                prior.sessionId ? prior : undefined,
                run ? undefined : channel,
              );
              b.set(channel, { sessionId, cwd, additionalDirs });
            }),
        }),
      )
      .then((reply) => finish({ reply: String(reply || ''), status: '已完成' }))
      .catch((e) => finish({ error: job.abort.signal.aborted ? '已取消' : e?.message || '处理失败', status: '失败' }));
    return job;
  }

  const wait = (job, ms) =>
    job.end
      ? Promise.resolve()
      : new Promise((resolve) => {
          const done = () => {
            if (!job.end) return;
            clearTimeout(timer);
            job.waiters.delete(done);
            resolve();
          };
          const timer = setTimeout(() => {
            job.waiters.delete(done);
            resolve();
          }, ms);
          job.waiters.add(done);
        });

  const result = (job) => {
    if (job.error) return { content: [{ type: 'text', text: '失败：' + job.error }], isError: true };
    if (job.end) return { content: [{ type: 'text', text: job.reply + '\n\n（会话：' + job.conversation + '）' }] };
    const progress = job.partial ? '\n\n当前进度：\n' + Array.from(job.partial).slice(-1500).join('') : '';
    return {
      content: [{ type: 'text', text: '任务 ' + job.id + ' 仍在进行（' + job.status + '）。稍后用 get_result 查询。' + progress }],
    };
  };

  async function mcp(token, req) {
    let msg;
    try {
      msg = JSON.parse(req.body);
    } catch {
      return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg))
      return json(400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    const { id, method, params = {} } = msg;
    if (id === undefined) return { status: 202, headers: {}, body: '' };
    const ok = (r) => json(200, { jsonrpc: '2.0', id, result: r });
    const fail = (text) => ok({ content: [{ type: 'text', text }], isError: true });
    if (method === 'initialize') {
      const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
      return ok({
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'toagent-shared-agent', version: '1' },
      });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools });
    if (method !== 'tools/call')
      return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    const name = params.name,
      args = params.arguments || {};
    if (name === 'get_result') {
      const job = jobs.get(String(args.task || ''));
      if (!job || job.token !== token.id) return fail('未找到这个任务');
      await wait(job, limit);
      return ok(result(job));
    }
    if (!prompts[name]) return json(200, { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } });
    const field = args[fieldOf[name]];
    if (typeof field !== 'string' || !field.trim() || field.length > 6000) return fail('参数无效');
    if (name !== 'ask' && !token.allow.includes('execute')) return fail('这个访问凭证没有执行权限，只能使用 ask。');
    let job;
    try {
      job = start(token, name, prompts[name](args), name === 'ask' ? args.conversation : undefined);
    } catch (e) {
      return fail(e.message);
    }
    await wait(job, limit);
    return ok(result(job));
  }

  // The last user message is the prompt. Earlier turns live in the Agent's own
  // conversation, keyed by the first user message of the chat.
  function openai(token, req, path) {
    if (path.endsWith('/models'))
      return json(200, { object: 'list', data: [{ id: MODEL, object: 'model', created: 0, owned_by: 'toagent' }] });
    if (!path.endsWith('/chat/completions') || req.method !== 'POST')
      return json(404, { error: { message: 'Not found' } });
    let body;
    try {
      body = JSON.parse(req.body);
    } catch {
      return json(400, { error: { message: 'Invalid JSON' } });
    }
    const text = (m) =>
      typeof m?.content === 'string'
        ? m.content
        : Array.isArray(m?.content)
          ? m.content
              .filter((p) => p?.type === 'text')
              .map((p) => p.text)
              .join('\n')
          : '';
    const users = (Array.isArray(body.messages) ? body.messages : []).filter((m) => m?.role === 'user');
    const prompt = text(users.at(-1)).trim();
    if (!prompt || prompt.length > 12000) return json(400, { error: { message: '请提供用户消息' } });
    const key = createHash('sha256').update(token.id + '\n' + text(users[0])).digest('hex').slice(0, 32);
    let job;
    try {
      job = users.length > 1 ? start(token, 'chat', prompt, key) : start(token, 'chat', prompt, undefined, key);
    } catch (e) {
      return json(429, { error: { message: e.message } });
    }
    const id = 'chatcmpl-' + job.id.slice(2);
    const created = Math.floor(Date.now() / 1000);
    const sse = body.stream === true;
    const stream = { id: randomUUID(), job, chunks: [], done: false, at: Date.now(), status: '' };
    streams.set(stream.id, stream);
    const chunk = (delta, finish = null) =>
      'data: ' +
      JSON.stringify({ id, object: 'chat.completion.chunk', created, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] }) +
      '\n\n';
    const update = () => {
      if (stream.done) return;
      if (sse) {
        if (!stream.chunks.length) stream.chunks.push(chunk({ role: 'assistant', content: '' }));
        if (job.status !== stream.status) {
          stream.status = job.status;
          stream.chunks.push(chunk({ reasoning_content: '· ' + job.status + '\n' }));
        }
      }
      if (!job.end) return;
      const answer = job.error ? '处理失败：' + job.error : job.reply;
      if (sse) stream.chunks.push(chunk({ content: answer }), chunk({}, 'stop'), 'data: [DONE]\n\n');
      else
        stream.chunks.push(
          JSON.stringify({
            id,
            object: 'chat.completion',
            created,
            model: MODEL,
            choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
          }),
        );
      stream.done = true;
      stream.at = Date.now();
      job.waiters.delete(update);
    };
    job.waiters.add(update);
    update();
    return {
      status: 200,
      headers: sse ? { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } : { 'Content-Type': 'application/json' },
      stream: stream.id,
      keepalive: sse ? ': keepalive\n\n' : ' ',
    };
  }

  return {
    async request(req) {
      const path = String(req.path || '').replace(/\/+$/, '');
      const token = callerOf(b, req.headers || {});
      if (!token)
        return json(401, { error: { message: '访问凭证无效或已吊销' } }, { 'WWW-Authenticate': 'Bearer realm="toagent"' });
      if (path === '/mcp') return req.method === 'POST' ? mcp(token, req) : json(405, { error: { message: 'Use POST' } });
      if (path.startsWith('/openai/v1/') || path.startsWith('/v1/')) return openai(token, req, path);
      return json(404, { error: { message: 'Not found' } });
    },
    poll({ stream, cursor }) {
      const s = streams.get(stream);
      if (!s) return { chunks: [], cursor, done: true };
      const at = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
      return { chunks: s.chunks.slice(at), cursor: s.chunks.length, done: s.done };
    },
    cancel({ stream }) {
      const s = streams.get(stream);
      if (s && !s.job.end) s.job.abort.abort();
      streams.delete(stream);
    },
  };
}

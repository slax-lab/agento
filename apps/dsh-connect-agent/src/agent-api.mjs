import { randomUUID } from 'node:crypto';
import { isolatedAgent, reserve } from './sharing.mjs';
import { audit, callerOf, hash, markUsed, routes } from './api-access.mjs';
import { chatInput, conversationFor, scopeFor, withHistory } from './api-conversations.mjs';
export { apiSettings, listApi, manageApi } from './api-access.mjs';

const WAIT = 40000;
const json = (status, value, headers = {}) => ({
  status,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(value),
});
export const tools = [
  {
    name: 'ask',
    description:
      'Ask the shared Agent a question in its configured workspace. Pass conversation from an earlier answer to continue it.',
    inputSchema: {
      type: 'object',
      required: ['question'],
      properties: { question: { type: 'string' }, conversation: { type: 'string' } },
    },
  },
  {
    name: 'review_pr',
    description:
      'Review a pull request with the owner’s review rules. Needs execute access. Returns a task id when not done within 40 seconds.',
    inputSchema: {
      type: 'object',
      required: ['pr'],
      properties: { pr: { type: 'string', description: 'PR URL or number' }, focus: { type: 'string' } },
    },
  },
  {
    name: 'query_ops',
    description: 'Read-only investigation of production data, logs and alerts. Needs execute access.',
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' } } },
  },
  {
    name: 'fix_pr',
    description: 'Fix a problem on a new branch and open a pull request. Needs execute access.',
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

const toolLine = (tool) => '· ' + tool.name + ' · ' + ({ started: '开始', completed: '完成', failed: '失败' })[tool.status] + '\n';

function publicFailure(error, signal) {
  if (signal.aborted) return '任务超时或已停止，请核对原对话';
  if (/^(共享会话尚未就绪|共享会话已断开|会话权限不可用|请启用支持共享的 Agento 插件|任务未成功结束|没有可转发的最终回复|设备不支持所选权限或模型)$/.test(error?.message))
    return error.message;
  return '请联系负责人核对设备与共享会话，或开启新对话';
}

function available(b, route) {
  const share = b.sharing(route.shareId);
  return share.enabled && share.deviceId;
}

function visibleTools(models, first) {
  return tools.flatMap((tool) => {
    if (tool.name === 'get_result') return [tool];
    const allowed = models.filter((r) => tool.name === 'ask' || r.allow.includes('execute')).map((r) => r.model);
    if (!allowed.length) return [];
    const model = { type: 'string', enum: allowed, description: 'Shared Agent model name' };
    const schema = tool.inputSchema;
    const required = allowed.includes(first) ? schema.required : [...schema.required, 'model'];
    return [{ ...tool, inputSchema: { ...schema, required, properties: { ...schema.properties, model } } }];
  });
}

export function agentApi(b, { agent, signal: life, wait: limit = WAIT }) {
  const jobs = new Map();
  const streams = new Map();
  const prune = () => {
    const old = Date.now() - 6 * 3600000;
    for (const [id, j] of jobs) if (j.end && j.end < old) jobs.delete(id);
    for (const [id, s] of streams) if (s.done && s.at < Date.now() - 600000) streams.delete(id);
  };

  function start(token, route, kind, text, id, history) {
    prune();
    const share = b.sharing(route.shareId);
    if (!share.enabled || !share.deviceId) throw Error('共享 Agent 未启用');
    const running = [...jobs.values()].filter((j) => !j.end);
    if (running.filter((j) => j.token === token.id).length >= 2 || running.length >= 4)
      throw Error('正在处理的任务过多，请稍后再试');
    const run = route.allow.includes('execute');
    const scope = scopeFor(token, route, share);
    const { channel, conversation, prior } = conversationFor(b, scope, share, run, id, history);
    if (running.some((j) => j.channel === channel)) throw Error('这个对话还在处理上一条消息');
    const job = {
      id: 'T-' + randomUUID(),
      token: token.id,
      conversation,
      scope,
      model: route.model,
      tools: [],
      channel,
      kind,
      status: '排队中',
      reply: '',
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
      if (life.aborted) return notify();
      if (history && !job.error) {
        const saved = b.setting(channel);
        const transcript = [...history, ['user', text], ['assistant', job.reply.trim()]];
        if (saved.sessionId) b.set(channel, { ...saved, history: hash(JSON.stringify([scope, transcript])) });
      }
      audit(b, {
        at: job.start,
        caller: token.name,
        model: route.model,
        kind,
        text: Array.from(text).slice(0, 120).join(''),
        status: job.error ? '失败' : '完成',
        seconds: Math.round((job.end - job.start) / 1000),
      });
      notify();
    };
    markUsed(b, token);
    const signal = AbortSignal.any([life, job.abort.signal, AbortSignal.timeout(run ? 3600000 : 600000)]);
    let created = false;
    const ask = (previous) => {
      signal.throwIfAborted();
      return isolatedAgent(agent()).ask({
        // Use the provider's chat mode for question-only credentials. A
        // permissive execution share must not silently elevate those callers.
        config: { ...share, sessionOnly: true, ...(!run && { runtimePermission: undefined }) },
        previous: previous.sessionId,
        previousCwd: previous.cwd,
        previousAdditionalDirs: previous.additionalDirs,
        execute: false,
        worktree: run,
        speaker: { openId: 'api:' + token.id, name: token.name, chat: 'api', permissions: route.allow },
        text: previous.sessionId ? text : withHistory(history, text),
        onTool: ({ name, status, index }) => {
          job.tools.push({ name, status, index });
          notify();
        },
        status: (s) => {
          // Older hosts include commands and tool arguments in phase descriptions.
          job.status = ['等待负责人处理', '思考中', '执行中'].includes(s) ? s : '执行中';
          notify();
        },
        signal,
        created: ({ sessionId, cwd, additionalDirs }) =>
          b.tx(() => {
            signal.throwIfAborted();
            created = true;
            reserve(b, { ...share, sessionOnly: !run }, { sessionId, cwd },
              previous.sessionId ? previous : undefined, run ? undefined : channel);
            b.set(channel, { sessionId, cwd, additionalDirs, conversation,
              ...(run && { roots: [share.cwd, ...(share.additionalDirs || [])] }) });
          }),
      });
    };
    Promise.resolve()
      .then(() => ask(prior))
      .catch((error) => {
        // Never repeat a submitted task. Only recover a checkout lost before send.
        if (!created && run && prior.sessionId &&
            /^(附加|原共享) worktree 已变化，请开启新对话$/.test(error.message)) return ask({});
        throw error;
      })
      .then((reply) => finish({ reply: String(reply || ''), status: '已完成' }))
      .catch((e) => finish({ error: job.abort.signal.aborted ? '已取消' : publicFailure(e, signal), status: '失败' }));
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
    const info = { task: job.id, conversation: job.conversation, model: job.model, status: job.status, tools: job.tools.slice(-50) };
    const progress = info.tools.slice(-5).map(toolLine).join('');
    const text = job.error ? '失败：' + job.error : job.end
      ? job.reply + '\n\n（会话：' + job.conversation + '）'
      : '任务 ' + job.id + ' 仍在进行（' + job.status + '）。稍后用 get_result 查询。\n' + progress;
    return { content: [{ type: 'text', text }], structuredContent: info, ...(job.error && { isError: true }) };
  };

  async function mcp(token, req) {
    let msg;
    try {
      msg = JSON.parse(req.body);
    } catch {
      return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.params === null)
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
    const models = routes(token).filter((r) => available(b, r));
    if (method === 'tools/list') return ok({ tools: visibleTools(models, routes(token)[0]?.model) });
    if (method !== 'tools/call')
      return json(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    const name = params.name,
      args = params.arguments || {};
    if (typeof args !== 'object' || Array.isArray(args)) return fail('参数无效');
    if (name === 'get_result') {
      const job = jobs.get(String(args.task || ''));
      if (!job || job.token !== token.id || !models.some((r) => scopeFor(token, r, b.sharing(r.shareId)) === job.scope)) return fail('未找到这个任务');
      await wait(job, limit);
      return ok(result(job));
    }
    if (typeof name !== 'string' || !Object.hasOwn(prompts, name)) return json(200, { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } });
    const field = args[fieldOf[name]];
    if (typeof field !== 'string' || !field.trim() || field.length > 6000 ||
      (args.focus != null && (typeof args.focus !== 'string' || args.focus.length > 6000))) return fail('参数无效');
    const route = args.model === undefined ? routes(token)[0] : models.find((r) => r.model === args.model);
    if (!route || !available(b, route)) return fail('模型不可用，请检查 model 或联系负责人');
    if (name !== 'ask' && !route.allow.includes('execute')) return fail('这个访问凭证没有执行权限，只能使用 ask。');
    let job;
    try {
      job = start(token, route, name, prompts[name](args), name === 'ask' ? args.conversation : undefined);
    } catch (e) {
      return fail(e.message);
    }
    await wait(job, limit);
    return ok(result(job));
  }

  function openai(token, req, path) {
    const models = routes(token).filter((r) => available(b, r));
    const url = path.replace(/^\/openai/, '');
    if (url === '/v1/models' && req.method === 'GET')
      return json(200, { object: 'list', data: models.map(({ model }) => ({ id: model, object: 'model', created: 0, owned_by: 'toagent' })) });
    if (url !== '/v1/chat/completions' || req.method !== 'POST')
      return json(404, { error: { message: 'Not found' } });
    let body;
    try {
      body = JSON.parse(req.body);
    } catch {
      return json(400, { error: { message: 'Invalid JSON' } });
    }
    const route = body?.model === undefined && routes(token).length === 1 ? models[0] : models.find((r) => r.model === body?.model);
    if (!route) return json(404, { error: { code: 'model_not_found', message: '模型不可用，请从 /models 选择有权访问的模型' } });
    let job;
    try {
      const { id, history, prompt } = chatInput(body, req.headers);
      job = start(token, route, 'chat', prompt, id, history);
    } catch (e) {
      const status = e.message.includes('任务过多') ? 429 : e.message.includes('上一条') ? 409 : 400;
      return json(status, { error: { message: e.message } });
    }
    const id = 'chatcmpl-' + job.id.slice(2);
    const created = Math.floor(Date.now() / 1000);
    const sse = body.stream === true;
    const stream = { id: randomUUID(), job, chunks: [], done: false, at: Date.now(), status: '', tools: 0 };
    streams.set(stream.id, stream);
    const chunk = (delta, finish = null) =>
      'data: ' +
      JSON.stringify({ id, object: 'chat.completion.chunk', created, model: route.model, choices: [{ index: 0, delta, finish_reason: finish }] }) +
      '\n\n';
    const update = () => {
      if (stream.done) return;
      if (sse) {
        if (!stream.chunks.length) stream.chunks.push(chunk({ role: 'assistant', content: '' }));
        while (stream.tools < job.tools.length) {
          const tool = job.tools[stream.tools++];
          stream.chunks.push(chunk({ reasoning_content: toolLine(tool), agent_tool: tool }));
        }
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
            agent_tools: job.tools,
            created,
            model: route.model,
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
      headers: {
        'X-Conversation-Id': job.conversation,
        ...(sse ? { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } : { 'Content-Type': 'application/json' }),
      },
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
      if (!s) throw Error('共享 Agent 响应已过期');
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

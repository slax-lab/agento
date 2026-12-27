// Only the local engine produces these requests. Never expose this adapter on
// the HTTP or phone router, or accept a method name from a paired machine.
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { artifactLimit } from '@agento/core/artifacts';
const sessionMethods = new Set([
  'updateQueue',
  'resumeQueue',
  'selectModel',
  'prompt',
  'attachment',
  'cancel',
  'rename',
  'fork',
  'events',
]);
const available = (source, id) =>
  typeof id === 'string' && !!id && !id.startsWith('agent-connect-') && !source.hidden(id);

// The private desktop bridge always sends paths relative to the session.
// Only the native DSH scope may choose a 0.4 execution host and its root.
function workspaceTarget(scope, path) {
  if (scope.roots === undefined) return path;
  const binding = Array.isArray(scope.roots) && scope.roots.length === 1 && scope.roots[0];
  const { host, rootDir } = binding || {};
  if (typeof rootDir !== 'string' || !rootDir.startsWith('/') || posix.resolve(rootDir) === '/' ||
      !['local', 'exec-host'].includes(host?.kind) ||
      (host.kind === 'exec-host' && (typeof host.id !== 'string' || !host.id)))
    throw Error('会话工作区不可用');
  return { path: posix.join(rootDir, path), ...(host.kind === 'exec-host' && { hostId: host.id }) };
}

export async function localDSH(source, { endpoint, args = {}, signal, emit }) {
  if (source.disposed || source.recovering) throw Error('DSH 正在重连');
  const ctx = source.ctx,
    sessions = ctx.sessionController;
  const { request, agentId, workspaceFileScopeId } = args;
  if (endpoint === 'rootsSupported') return !!source.nativeRoots?.supported();
  if (endpoint === 'roots' && available(source, args.sessionId))
    return source.nativeRoots.save(args.sessionId, args.cwd, args.additionalDirs);
  if (endpoint === 'session/observeState' || endpoint === 'job/list') {
    const sessionId = args.request?.sessionId ?? args.request?.address?.sessionId;
    if (!available(source, sessionId)) throw Error('无法观察该会话');
    const jobs = endpoint === 'job/list';
    const stream = jobs
      ? ctx.get('jobController')?.list({ sessionId }, signal)
      : sessions.observeState?.({ sessionId }, signal);
    if (!stream) return;
    for await (const frame of stream) {
      if (signal.aborted || !available(source, sessionId)) break;
      if (jobs) emit({ type: 'jobs', sessionId, jobs: frame.jobs.filter((j) => j.owner === sessionId) });
      else emit({ type: 'queue', sessionId, items: frame.queue || [] });
    }
    return;
  }
  if (endpoint === 'job') {
    const { sessionId, jobId, op } = args;
    if (!available(source, sessionId)) throw Error('任务不可用');
    const service = ctx.get('jobController');
    if (!service) throw Error('请启用 DSH 任务服务');
    const req = { sessionId, jobId };
    const controller = new AbortController();
    try {
      let output = '',
        total = 0;
      for await (const f of service.follow(req, AbortSignal.any([signal, controller.signal]))) {
        if (f.type === 'opened') {
          if (f.job.owner !== sessionId) throw Error('任务不属于此对话');
          if (op === 'stop') return service.kill(req);
          total = f.job.output.total;
          if (total === f.from) break;
        } else if (f.type === 'output') {
          output = (output + f.chunks.map((c) => c.text).join('')).slice(-65536);
          if (f.next >= total) break;
        } else break;
      }
      return { output };
    } finally {
      controller.abort();
    }
  }
  if (endpoint === 'session/control') {
    for await (const value of sessions.control(signal)) {
      if (signal.aborted) break;
      if (value.type === 'baseline' || available(source, value.sessionId)) emit(value);
    }
    return;
  }
  if (endpoint === '$events') return events(source, signal, emit);
  if (endpoint === '$events/result') {
    const item = source.nativeEvents?.get(args.eventId);
    if (!item || item.clientId !== args.clientId || !available(source, item.session))
      throw Error('请求已失效');
    item.finish(args.outcome);
    return;
  }
  if (endpoint === 'listen' && available(source, args.sessionId)) return listen(source, args, signal);
  if (endpoint === 'archiveIndex')
    return { ids: [...ctx.workspaceRegistry.archivedSessionIds].filter((id) => available(source, id)) };
  if (endpoint === 'sessionStatus/follow') {
    if (!source.nativeStatus) return;
    for await (const value of source.nativeStatus.follow(signal)) {
      if (signal.aborted) break;
      if (value.type === 'baseline')
        emit({ type: 'baseline', items: value.items.filter((row) => available(source, row.sessionId)) });
      else if (available(source, value.state?.sessionId)) emit(value);
    }
    return;
  }
  if (endpoint === 'sessionStatus/mark') {
    if (!available(source, args.sessionId) || !source.nativeStatus) throw Error('无法标记该会话');
    return source.nativeStatus.mark(args.sessionId, args.action);
  }
  if (endpoint === 'session/list') {
    await source.preferences.ready;
    const list = await sessions.list({}, signal);
    return {
      items: list.items.filter(
        (row) => available(source, row.sessionId) && !row.blank && !row.parentSessionId,
      ),
    };
  }
  if (endpoint === 'session/create') return sessions.create({ cwd: request.cwd });
  if (endpoint === 'models/catalog') {
    const llm = ctx.get('llm');
    const groups = await Promise.all(
      llm.listProviders().map(async ({ id, name }) => ({
        id,
        name,
        models: await llm.listModels(id).catch(() => []),
      })),
    );
    return { groups, default: ctx.get('agentDefaultModel')?.currentSelection() };
  }
  if (endpoint === 'permissionPresets/catalog') return ctx.get('permissionPresets').catalog();
  if (endpoint === 'session/events' && request?.address?.kind === 'subagent') {
    const a = request.address;
    if (!available(source, a.parentSessionId) || !available(source, a.childSessionId))
      throw Error('会话不可用');
    return sessions.events(request, signal);
  }
  const id = request?.address?.sessionId ?? request?.sessionId ?? agentId ?? workspaceFileScopeId;
  if (!available(source, id)) throw Error('仅可访问已共享的原生 DSH 会话');
  if (endpoint === 'commands/list') return ctx.commands.list(ctx.agents.get(id));
  if (endpoint === 'commands/execute' && ['/plan', '/plan off', '/compact'].includes(args.line))
    return ctx.commands.execute(ctx.agents.get(id), args.line, [], signal);
  if (endpoint === 'session/follow') {
    for await (const value of sessions.follow(request, signal)) {
      if (signal.aborted || !available(source, id)) break;
      emit(value);
    }
    return;
  }
  const [namespace, method] = endpoint.split('/');
  if (endpoint === 'session/resumeQueue' && typeof sessions.resumeQueue !== 'function')
    throw Error('当前 DSH 版本不支持恢复队列，请在原设备处理');
  if (namespace === 'session' && sessionMethods.has(method)) return sessions[method](request, signal);
  if (endpoint === 'workspace/archiveSession') return ctx.workspaceController.archiveSession(request);
  if (endpoint === 'workspace/unarchiveSession') return ctx.workspaceController.unarchiveSession(request);
  if (endpoint === 'permissionPresets/set') return ctx.get('permissionPresets').setPreset(request);
  if (endpoint === 'skills/list') return ctx.get('sessionSkillCatalog').list(request, signal);
  if (endpoint === 'workspaceFiles/list' || endpoint === 'workspaceFiles/readBytes') {
    if (workspaceFileScopeId !== id || args.location !== undefined || typeof args.path !== 'string' || !args.path ||
        /^(?:\/|[a-z][\w+.-]*:)|[\\\0\r\n]/i.test(args.path) || args.path.split('/').includes('..'))
      throw Error('只能访问当前会话工作区内的文件');
    const scope = await ctx.workspaceFiles.scopeOf(id, signal);
    if (!scope || scope.sessionId !== id || !available(source, id)) throw Error('会话工作区不可用');
    const target = workspaceTarget(scope, args.path);
    if (method === 'list') {
      const listing = await ctx.workspaceFiles.list(scope, target, signal);
      signal?.throwIfAborted();
      if (source.disposed || source.recovering || !available(source, id)) throw Error('会话工作区不可用');
      return listing;
    }
    if (args.options?.range || args.options?.baseFile) throw Error('文件读取范围无效');
    // DSH returns native bytes in-process. Normalize here, before the host
    // bridge serializes them. Check the actual view even after a size preflight.
    const stat = await ctx.workspaceFiles.stat?.(scope, target, signal);
    if (stat?.bytes > artifactLimit) throw Error('工件超过 8 MB 预览上限');
    const result = await ctx.workspaceFiles.readBytes(scope, target, {}, signal);
    signal?.throwIfAborted();
    if (source.disposed || source.recovering || !available(source, id)) throw Error('会话工作区不可用');
    const data = result?.data;
    if (!ArrayBuffer.isView(data) || data.BYTES_PER_ELEMENT !== 1) throw Error('DSH 未返回文件字节');
    if (data.byteLength > artifactLimit || result.bytes > artifactLimit) throw Error('工件超过 8 MB 预览上限');
    if ((result.offset ?? 0) !== 0 || result.eof === false || (result.bytes != null && result.bytes !== data.byteLength))
      throw Error('文件读取不完整，请刷新后重试');
    return { dataBase64: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') };
  }
  if (namespace === 'goals') {
    const goals = ctx.get('goals'),
      agent = ctx.agents.get(id);
    if (!agent || !goals) throw Error('对话尚未加载目标服务');
    if (method === 'get') return goals.get(agent);
    if (method === 'create') return goals.remoteExportCreate(agent, request);
    if (method === 'edit') return goals.edit(agent, args.ref, request);
    if (['pause', 'resume', 'complete', 'clear'].includes(method)) return goals[method](agent, args.ref);
  }
  throw Error('未开放此 DSH 操作');
}

// A writer must be watching this exact session. On disconnect hand the
// request back to DSH's next handler without making a decision.
async function events(source, signal, emit) {
  const clientId = randomUUID();
  const pending = (source.nativeEvents ??= new Map());
  const disposers = ['approval/request', 'user-questions/request'].map((event) =>
    source.ctx.on(
      event,
      async (r, next) => {
        const session = r.agent?.session?.id;
        if (signal.aborted || !source.nativeListeners?.get(session)?.writers || !available(source, session))
          return next();
        const eventId = randomUUID();
        const stop = AbortSignal.any([signal, AbortSignal.timeout(120000), ...(r.signal ? [r.signal] : [])]);
        if (stop.aborted) return next();
        const result = await new Promise((resolve) => {
          const cancel = () => finish();
          const finish = (outcome) => {
            if (!pending.delete(eventId)) return;
            stop.removeEventListener('abort', cancel);
            resolve(outcome);
            emit({ type: 'cancel', eventId });
          };
          pending.set(eventId, { clientId, session, finish });
          stop.addEventListener('abort', cancel, { once: true });
          const { toolName, callId, reason, questions } = r;
          emit({
            type: 'waterfall',
            clientId,
            eventId,
            agentId: session,
            event,
            request: { toolName, callId, reason, questions },
          });
        });
        return result?.kind === 'result' ? result.value : next();
      },
      { global: true, prepend: true },
    ),
  );
  emit({ type: 'ready', clientId });
  try {
    if (!signal.aborted) await new Promise((done) => signal.addEventListener('abort', done, { once: true }));
  } finally {
    for (const dispose of disposers) dispose();
  }
}

function listen(source, { sessionId, write }, signal) {
  if (signal.aborted) return;
  const watchers = (source.nativeListeners ??= new Map());
  let state = watchers.get(sessionId);
  if (!state) {
    state = { count: 0, writers: 0 };
    watchers.set(sessionId, state);
  }
  state.count++;
  if (write) state.writers++;
  signal.addEventListener(
    'abort',
    () => {
      if (write && !--state.writers)
        for (const req of source.nativeEvents?.values() || []) if (req.session === sessionId) req.finish();
      if (!--state.count) watchers.delete(sessionId);
    },
    { once: true },
  );
}

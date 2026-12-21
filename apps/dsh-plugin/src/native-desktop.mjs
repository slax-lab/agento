// Only the local engine produces these requests. Never expose this adapter on
// the HTTP or phone router, or accept a method name from a paired machine.
const sessionMethods = new Set(['selectModel', 'prompt', 'attachment', 'cancel', 'rename', 'fork', 'page']);
const available = (source, id) =>
  typeof id === 'string' && !!id && !id.startsWith('agent-connect-') && !source.hidden(id);

export async function localDSH(source, { endpoint, args = {}, signal, emit }) {
  if (source.disposed || source.recovering) throw Error('DSH 正在重连');
  const ctx = source.ctx,
    sessions = ctx.sessionController;
  const { request, agentId, workspaceFileScopeId } = args;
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
  const id = request?.address?.sessionId ?? request?.sessionId ?? agentId ?? workspaceFileScopeId;
  if (!available(source, id)) throw Error('仅可访问已共享的原生 DSH 会话');
  if (endpoint === 'session/follow') {
    for await (const value of sessions.follow(request, signal)) {
      if (signal.aborted || !available(source, id)) break;
      emit(value);
    }
    return;
  }
  const [namespace, method] = endpoint.split('/');
  if (namespace === 'session' && sessionMethods.has(method)) return sessions[method](request, signal);
  if (endpoint === 'workspace/archiveSession') return ctx.workspaceController.archiveSession(request);
  if (endpoint === 'workspace/unarchiveSession') return ctx.workspaceController.unarchiveSession(request);
  if (endpoint === 'permissionPresets/set') return ctx.get('permissionPresets').setPreset(request);
  if (endpoint === 'skills/list') return ctx.get('sessionSkillCatalog').list(request, signal);
  if (endpoint === 'workspaceFiles/list' || endpoint === 'workspaceFiles/readBytes') {
    const scope = await ctx.workspaceFiles.scopeOf(id, signal);
    if (!scope || scope.sessionId !== id) throw Error('会话工作区不可用');
    return method === 'list'
      ? ctx.workspaceFiles.list(scope, args.path, signal)
      : ctx.workspaceFiles.readBytes(scope, args.path, {}, signal);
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

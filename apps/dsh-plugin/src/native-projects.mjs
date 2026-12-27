import { realpath, stat } from 'node:fs/promises';
import { workspaceRoots } from '@agento/core/project-folders';

// DSH 0.4 moved the working directory off the Workspace entity. Read it
// afresh from its environment, never from a projected sidebar heading.
export function nativeWorkspacePath(registry, workspace) {
  if (!workspace || workspace.id?.startsWith('agent-connect-') || workspace.workspaceId?.startsWith('agent-connect-')) return;
  const environment = workspace.defaultEnvironmentId;
  if (environment?.startsWith('agent-connect-')) return;
  const path = environment == null ? workspace.path : registry.environments?.mainDirectory(environment);
  if (typeof path === 'string' && path.startsWith('/')) return path;
}

export function registryProjects(registry) {
  return registry.list().flatMap(workspace => {
    const path = nativeWorkspacePath(registry, workspace);
    return path ? [{ path, workspace }] : [];
  });
}

// DSH owns the primary cwd, mode, tools and prompt. Additional grants belong
// only to the exact native session and expire on dispose or a workspace move.
export function nativeProjects(ctx) {
  const active = new Map();
  const policy = () => ctx.get('sandboxPolicy');
  const directory = (session) => ctx.get('workingDirectory')?.get(session) ?? session.header.cwd;
  const supported = () => typeof policy()?.registerWritableRoot === 'function';
  const owner = (session) =>
    !session.id.startsWith('agent-connect-') && !ctx.get('workingDirectory')?.host(session);
  let records = {},
    writes = Promise.resolve(),
    closed = false,
    unit;
  const ready = ctx.storage.backend
    .get('json')
    .kv.open({ name: 'agent_connect_projects', version: 1, tables: [], hasGlobal: true })
    .then(async (store) => {
      unit = store;
      records = (await unit.loadAll()).global || {};
    })
    .catch(() => {
      unit = null;
    });
  const drop = (id) => {
    const old = active.get(id);
    active.delete(id);
    for (const remove of old?.disposers || []) remove();
  };
  const apply = (session, roots) => {
    drop(session.id);
    if (!roots) return;
    const disposers = [];
    try {
      for (const path of roots.slice(1)) disposers.push(policy().registerWritableRoot(session, path));
      active.set(session.id, { session, roots, disposers });
    } catch (e) {
      for (const remove of disposers) remove();
      throw e;
    }
  };
  function compatible(session, roots) {
    return !closed && supported() && owner(session) && roots?.[0] === directory(session);
  }
  const restore = async (agent) => {
    await ready;
    await writes;
    const { session } = agent;
    const roots = records[session.id];
    if (!roots || !compatible(session, roots) || active.get(session.id)?.session === session) return;
    try {
      apply(session, workspaceRoots(roots[0], roots.slice(1)));
    } catch {
      ctx.logger.warn('附加项目未恢复，请检查设备和目录');
    }
  };
  ctx.on(
    'agent/created',
    async ({ agent }) => {
      await restore(agent);
    },
    { global: true },
  );
  ctx.on(
    'agent/disposed',
    ({ agent }) => {
      if (active.get(agent.session.id)?.session === agent.session) drop(agent.session.id);
    },
    { global: true },
  );
  ctx.on(
    'session/event',
    (session, event) => {
      if (event.type !== 'workspace-root/change' || active.get(session.id)?.session !== session) return;
      drop(session.id);
      writes = writes
        .then(async () => {
          delete records[session.id];
          await unit.setGlobal(records);
        })
        .catch(() => ctx.logger.warn('无法清除旧工作区的附加项目记录'));
    },
    { global: true },
  );
  for (const agent of ctx.agents.list()) void restore(agent);
  ctx.effect(() => async () => {
    closed = true;
    for (const id of active.keys()) drop(id);
    await writes;
    await ready;
    await unit?.close();
  });
  ctx.inject(['systemPrompt'], (scope) =>
    scope.systemPrompt.context({
      name: 'agento:projects',
      order: scope.systemPrompt.getContextOrder('SANDBOX_POLICY') + 1,
      text: ({ agent }) => {
        const state = agent && active.get(agent.session.id);
        return state && state.session === agent.session && compatible(agent.session, state.roots)
          ? 'Additional workspace directories (paths only, subject to the current DSH sandbox policy): ' +
              JSON.stringify(state.roots.slice(1))
          : '';
      },
    }),
  );
  function save(id, cwd, additionalDirs) {
    const op = writes.then(async () => {
      await ready;
      const agent = ctx.agents.get(id),
        session = agent?.session;
      const validate = () => {
        if (
          !session ||
          ctx.agents.get(id) !== agent ||
          !unit ||
          !compatible(session, [cwd]) ||
          agent.status !== 'idle' ||
          !ctx.get('sessionQuery')?.getListMetadata(session).blank
        )
          throw Error('请在当前本机 DSH 新对话中选择附加项目');
      };
      validate();
      const roots = workspaceRoots(cwd, additionalDirs);
      const physical = await Promise.all(
        roots.map(async (p) => {
          const path = await realpath(p);
          if (path === '/' || !(await stat(path)).isDirectory()) throw Error('请选择有效项目目录');
          return path;
        }),
      );
      workspaceRoots(physical[0], physical.slice(1));
      validate();
      const next = { ...records };
      if (additionalDirs.length) next[id] = [cwd, ...physical.slice(1)];
      else delete next[id];
      const old = active.get(id)?.roots;
      apply(session, next[id]);
      try {
        await unit.setGlobal(next);
        records = next;
      } catch (e) {
        apply(session, old);
        throw e;
      }
      return { cwd, additionalDirs: next[id]?.slice(1) || [] };
    });
    writes = op.catch(() => {});
    return op;
  }
  return { supported, save };
}

import { randomUUID } from 'node:crypto';
import { goalView } from './goal-view.mjs';
import { applyControls } from './native-operations.mjs';
import { nativeCall } from './session-mirror.mjs';

// Agent lookup is redirected only for imported IDs. Native agents still arrive
// as their original Agent instances and keep all of DSH's lifecycle semantics.
const imported = (id) => typeof id === 'string' && id.startsWith('agent-connect-');

async function goalAction(source, id, name, args) {
  const thread = source.threads.get(id);
  if (!thread) {
    if (name === 'get') return undefined;
    throw Error('请重新打开该会话');
  }
  const mirror = thread.mirror;
  const current = mirror.values.goal;
  const kimi = source.rows.get(id)?.row.provider?.startsWith('kimi');
  const view = (v) =>
    v
      ? {
          ...v.goal,
          createdAt: v.createdAt,
          updatedAt: v.updatedAt,
          roundsStarted: v.roundsStarted,
          activation: v.goal.phase === 'active' ? 'armed' : 'disarmed',
        }
      : undefined;
  if (name === 'get') return view(current);
  const create = name === 'create' || name === 'remoteExportCreate';
  const ref = args[0],
    input = create ? ref : args[1];
  if (create ? current : !current || ref?.id !== current.goal.id || ref.revision !== current.goal.revision)
    throw Error('目标已变化，请刷新');
  if (input?.maxGoalRounds != null) throw Error('此 Agent 未提供轮数限制');
  const op =
    create || name === 'edit'
      ? 'setGoal'
      : { pause: 'pauseGoal', resume: 'resumeGoal', clear: 'clearGoal', complete: 'completeGoal' }[name];
  if (!op || (kimi && (name === 'edit' || name === 'complete'))) throw Error('远端未提供该目标操作');
  const text = input?.objective?.trim();
  if (op === 'setGoal' && !text) throw Error('目标不能为空');
  if (kimi) {
    await nativeCall(source, id, create ? { op: 'configure', options: { goal: text } } : { op });
    // Kimi confirms a goal on its subscription, never echo an optimistic status.
    if (name !== 'clear') await mirror.waitForGoal(current);
  } else {
    const fresh = await nativeCall(source, id, { op: 'getGoal' });
    if (
      fresh?.objective !== current?.goal.objective ||
      (fresh && goalView(id, fresh, current)?.goal.revision !== current?.goal.revision)
    )
      throw Error('远端目标已变化，请刷新');
    const goal = await nativeCall(source, id, { op, text });
    mirror.goal(name === 'clear' ? null : goal);
  }
  if (name === 'clear') return ref;
  const next = view(mirror.values.goal);
  if (!next) throw Error('远端尚未返回目标');
  return create ? { ref: { id: next.id, revision: next.revision } } : next;
}

export function goalText(text) {
  const match = /^\s*\/(?:ac-)?goal(?:\s+|$)([\s\S]*)$/i.exec(text);
  if (!match) return;
  const objective = match[1].trim();
  if (!objective || objective.length > 12000) throw Error('请在 /goal 后填写目标，最多 12000 字');
  return objective;
}

export async function commandAction(source, id, name, line, attachments) {
  const entry = source.rows.get(id);
  if (!entry?.summary.agentAvailable) return name === 'list' ? [] : undefined;
  const f = await source.call('studio', { action: 'capabilities', key: entry.row.id });
  const available = [
    ...(f.goal ? [{ name:'goal', description:'设置持续目标并立即发送' }] : []),
    ...(f.plan ? [{ name: 'plan', description: '切换远程计划模式' }] : []),
    ...(f.compact ? [{ name: 'compact', description: '压缩远程上下文' }] : []),
    ...(f.swarm ? [{ name: 'swarm', description: '切换 Kimi 集群模式' }] : []),
  ];
  if (name === 'list') return available;
  const [, action, arg] = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(line.trim()) || [];
  if (!available.some((c) => c.name === action)) return undefined;
  const commandId = randomUUID();
  try {
    if (attachments?.length) throw Error('此命令不接受附件');
    if (action === 'goal') {
      goalText(line);
      await source.write('prompt', {sessionId:id, requestId:commandId, content:[{type:'text',text:line}]});
    } else if (action === 'compact')
      await source.call('studio', { action: 'compact', key: entry.row.id, text: arg });
    else {
      if (arg && !['on', 'off'].includes(arg)) throw Error('请使用 on 或 off');
      await applyControls(source, id, { ...source.controls.get(id), [action]: arg !== 'off' });
    }
    return { commandId, result: { kind: 'success' } };
  } catch (e) {
    return { commandId, result: { kind: 'error', text: e.message } };
  }
}

export function installSessionEndpoints(ctx, source) {
  for (const [namespace, serviceKey, names] of [
    ['commands', 'agentConnectCommands', ['list', 'execute']],
    [
      'goals',
      'agentConnectGoals',
      ['get', 'edit', 'pause', 'resume', 'clear', 'complete', 'remoteExportCreate', 'create'],
    ],
  ])
    ctx.inject([namespace], (c) => {
      const endpoint = {};
      endpoint.typertRemote = Object.freeze({ service: endpoint, serviceKey, namespace });
      for (const name of names)
        endpoint[name] = function (id, ...args) {
          const invocation = this.ctx?.invocation || c.invocation;
          const native = invocation ? c.extend({ invocation }).get(namespace) : c[namespace];
          if (!imported(id)) return native[name](id, ...args);
          if (invocation?.peer?.principal && invocation.peer.principal.kind !== 'owner')
            throw Error('仅桌面所有者可用');
          return namespace === 'commands'
            ? commandAction(source, id, name, ...args)
            : goalAction(source, id, name, args);
        };
      c.provide(serviceKey, endpoint);
    });
}

import { agentProfile } from '@agento/core/agent-profiles';
import { enabled } from './enhancements.mjs';
import { visiblePrompt } from '@agento/core/hub';
import { nativeCall } from './session-mirror.mjs';

export async function applyControls(source, id, input) {
  const entry = source.rows.get(id);
  if (!entry?.summary.agentAvailable) throw Error('设备离线');
  const { permission, mode, skillName, plan, swarm, tower, goal } = input;
  const f = await source.call('studio', { action: 'capabilities', key: entry.row.id });
  if (
    (permission && !f.permissions?.some((p) => p.id === permission)) ||
    (mode && !f.modes.some((m) => m.id === mode)) ||
    (skillName && !f.skills.some((s) => s.name === skillName)) ||
    [plan, swarm, tower].some(
      (x, i) => x != null && (typeof x !== 'boolean' || ![f.plan, f.swarm, f.tower][i]),
    ) ||
    (goal && (!f.goal || typeof goal !== 'string' || goal.length > 12000 || !goal.trim()))
  )
    throw Error('当前 Agent 不支持这个选项');
  const values = {
    permission: permission || undefined,
    mode: mode || undefined,
    skillName: skillName || undefined,
  };
  const thread = source.threads.get(id);
  const updates = { plan, swarm, tower, goal: goal?.trim() || undefined };
  if (agentProfile(entry.row).protocol === 'kimi' && f.nativeActions?.includes('configure')) {
    if (Object.values(updates).some((v) => v != null)) {
      const agent = await nativeCall(source, id, { op: 'configure', options: updates });
      if (
        (plan != null && agent?.plan_mode !== plan) ||
        (swarm != null && agent?.swarm_mode !== swarm) ||
        (tower != null && agent?.tower_mode !== tower)
      )
        throw Error('远端没有应用所选模式，请刷新');
      if (thread && agent) thread.mirror.profile(agent);
    }
  } else Object.assign(values, updates);
  if (source.rows.get(id)?.row.id !== entry.row.id) throw Error('会话已变化');
  if (Object.hasOwn(input, 'permission')) await source.access?.save(entry.row, values.permission);
  else values.permission = source.controls.get(id)?.permission;
  if (source.rows.get(id)?.row.cwd !== entry.row.cwd) throw Error('项目已变化');
  source.controls.set(id, values);
  source.changed?.(id);
  if (thread) thread.mirror.update(thread, {});
  return {};
}

const reads = new Set([
  'search',
  'discover',
  'context',
  'usage', 'dailyUsage', 'workflow',
  'branches',
  'artifacts',
  'artifactBytes',
  'items',
  'changes',
  'file',
  'timeline',
  'realtime',
  'voices',
  'attachments',
  'plugins',
  'occurrences',
  'wait',
]);
const writes = new Set([
  'enableWorkflow', 'disableWorkflow',
  'pauseGoal',
  'resumeGoal',
  'clearGoal',
  'continue',
  'reload',
  'retryWorktree',
  'cancelWorktree',
  'useLocal',
  'recreateWorktree',
  'oauth',
  'authComplete',
  'authCancel',
]);
export async function sessionOperation(source, id, p) {
  const thread = source.threads.get(id);
  const c = thread?.history.conversation;
  if (!thread?.live || !c) throw Error('请等待对话恢复连接');
  const { op } = p;
  if(op==='artifactBytes'&&!enabled(source.preferences?.state,'download'))throw Error('请先开启远程文件下载');
  if (op === 'approvedPlan') {
    const last = c.turns.at(-1);
    const proposal = last?.items.find((i) => i.type === 'plan' && i.item_id === p.id && i.status === 'ended');
    if (
      p.confirm !== id ||
      !proposal?.text ||
      last.status === 'running' ||
      source.remoteRunning(id) ||
      c.interactions.length ||
      source.queues.get(id)?.items.length ||
      thread.mirror.rows.length
    )
      throw Error('计划已变化，请重新查看');
    const result = await nativeCall(source, id, { op, text: proposal.text });
    if (!result.prompt || source.remoteRunning(id) || c !== thread.history.conversation)
      throw Error('对话已变化，请重新查看计划');
    return { prompt: result.prompt };
  }
  if (op === 'queue') {
    const mirror = thread.mirror;
    if (!mirror.nativeQueue) return { rows: [] };
    await mirror.refresh();
    return { rows: mirror.rows, hasMore: mirror.hasMore, canStart: !!mirror.nativeWriter };
  }
  if (op === 'queueChange') {
    if (!['start', 'up', 'down', 'remove', 'steer'].includes(p.change) || p.confirm !== p.id)
      throw Error('请确认排队消息');
    return thread.mirror.change(p.id, { kind: p.change });
  }
  if (!reads.has(op) && (!writes.has(op) || p.confirm !== id)) throw Error('未确认或无效的远端操作');
  if (op === 'continue') {
    const last = c.turns.at(-1);
    if (
      !last ||
      p.id !== last.turn_id ||
      source.remoteRunning(id) ||
      c.interactions.length ||
      source.queues.get(id)?.items.length ||
      thread.mirror.rows.length
    )
      throw Error('任务状态已变化');
  }
  if (op === 'changes' || op === 'file') {
    if (!Number.isSafeInteger(p.turn) || !thread.history.turns().some((t) => t.turn_number === p.turn))
      throw Error('请先加载这一轮记录');
  }
  if (['reload', 'retryWorktree', 'cancelWorktree', 'useLocal', 'recreateWorktree'].includes(op)) {
    const live = await nativeCall(source, id, { op: 'wait', timeout: 0 });
    const wt = live.session?.worktree;
    const allowed =
      op === 'reload' ||
      (op === 'cancelWorktree' && wt?.setup?.status === 'running') ||
      (op === 'recreateWorktree' && wt?.missing) ||
      (['retryWorktree', 'useLocal'].includes(op) && ['failed', 'stopped'].includes(wt?.setup?.status));
    if (!allowed || live.session?.activity === 'turn' || live.pending_interactions?.length)
      throw Error('远端工作树或会话状态已改变');
  }
  if (op === 'oauth') {
    const status = await source.call('studio', { action: 'mcpStatus', key: thread.history.row.id });
    if (!status.servers?.some((s) => s.name === p.id)) throw Error('该会话未提供此 MCP 服务');
  }
  if ((op === 'authComplete' || op === 'authCancel') && (!p.id || thread.authFlow !== p.id))
    throw Error('授权已失效');
  const result = await nativeCall(source, id, {
    op,
    id: p.id,
    turn: p.turn,
    path: p.path,
    phase: p.phase,
    cursor: p.cursor,
    text: p.text,
    timeout: p.timeout,
  });
  if (op === 'oauth') {
    if (result.status === 'already-authorized') return { authorized: true };
    const url = new URL(result.authorization_url || result.authorizationUrl || result.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error('服务未提供有效授权链接');
    thread.authFlow = result.flow_id;
    return { url: url.href, flow: thread.authFlow };
  }
  if(op==='artifacts'&&!enabled(source.preferences?.state,'download'))for(const item of result.rows)item.download=false;
  if (op === 'authComplete' || op === 'authCancel') thread.authFlow = undefined;
  if (writes.has(op)) return { accepted: true };
  if (op === 'wait')
    return {
      running: result.session?.activity === 'turn',
      pending: result.pending_interactions?.length || 0,
      outcome: result.session?.last_turn_outcome,
      worktree: result.session?.worktree && {
        setup: result.session.worktree.setup?.status,
        missing: result.session.worktree.missing,
        branch: result.session.worktree.branch,
      },
    };
  if (op === 'search') {
    const { deviceId, provider } = thread.history.row;
    const index = new Map(
      [...source.rows.values()]
        .filter((e) => e.row.deviceId === deviceId && e.row.provider === provider)
        .map((e) => [e.row.remoteId, e]),
    );
    const rows = [];
    for (const hit of result.items || result.data || []) {
      const entry = index.get(hit.session_id || hit.thread?.id);
      if (entry && hit.snippet && !hit.snippet.includes('agent_connect_'))
        rows.push({
          id: entry.summary.sessionId,
          name: entry.row.title,
          text: visiblePrompt(hit.snippet).slice(0, 600),
        });
    }
    return { rows, cursor: result.nextCursor || (result.has_more && result.page_token) };
  }
  if (op === 'occurrences')
    return {
      rows: result.data.map((r) => ({ text: visiblePrompt(r.snippet), turn: r.turnId })),
      cursor: result.nextCursor,
    };
  if (op === 'voices')
    return {
      rows: Object.entries(result.voices || {})
        .filter(([, v]) => Array.isArray(v))
        .flatMap(([type, list]) => list.map((name) => ({ name, type }))),
    };
  if (op === 'attachments')
    return {
      rows: result.data.map((a) => ({ type: a.attachmentType, id: a.id, createdAt: a.createdAt })),
      cursor: result.nextCursor,
    };
  if (op === 'plugins') {
    const plugins = result.plugins || result.marketplaces?.flatMap((m) => m.plugins || []) || [];
    return {
      rows: plugins.map((p) => ({
        name: p.display_name || p.name || p.id,
        description: p.description || p.interface?.shortDescription,
        enabled: p.enabled,
        installed: p.installed,
      })),
    };
  }
  if (op === 'timeline' || op === 'realtime')
    return {
      rows: result.data.map((e) => ({
        type: e.item?.type || e.type,
        turn: e.turnId,
        time: e.startedAt || e.completedAt || e.observedAtMs,
        text: ['agentMessage', 'plan'].includes(e.item?.type) ? e.item.text : e.transcript,
      })),
      cursor: result.nextCursor,
    };
  return result;
}

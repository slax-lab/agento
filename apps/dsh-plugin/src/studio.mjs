import { sessionId, visibleUserText } from './history.mjs';
import { taskPlan, dispatchGroup } from './task-group.mjs';
import { draftTargets } from './draft-routing.mjs';
import { overview, readFleet, readInsights } from './insights.mjs';

const sessionActions = new Set([
  'activity',
  'job',
  'child',
  'capabilities',
  'goal',
  'parent',
  'handoffPreview',
  'handoff',
  'mcpStatus',
  'artifact',
  'review',
  'compact',
  'delete',
  'archive',
  'fork',
]);
const settings = new Set(['access', 'accessSave', 'mcpCopy', 'localGet', 'localSave', 'phone', 'options', 'projectFolders']);
const valid = (s, n = 4096) => typeof s === 'string' && s.length <= n;
const visible = (id) => id && (id.startsWith('assistant:') ? id : sessionId(id));

function messages(turns, history) {
  return turns.flatMap((t) =>
    t.items
      .filter((i) => ['user_message', 'assistant_message', 'subagent'].includes(i.type))
      .map((i) => ({
        turn: t.turn_id,
        ...(history && {
          seq: history.known.get(t.turn_id + ':turn'),
          number: history.number(t),
          ...(i.type === 'user_message' && i === history.rewindOpener(t) && { opener: true }),
          messageId: sessionId(JSON.stringify([history.row.id, t.turn_id, i.item_id])),
        }),
        type: i.type,
        done: t.status !== 'running',
        id: i.item_id,
        text:
          i.type === 'user_message' ? visibleUserText(i.text) : String(i.text || i.input_text || i.name || ''),
        output: i.type === 'subagent' ? String(i.output || '').slice(-4096) : undefined,
        state: i.status,
      })),
  );
}

// No passthrough for arbitrary protocol commands or native paths. Session IDs
// must resolve in the currently paired view before any private action.
export async function runTool(source, input) {
  const { action, sessionId: id } = input;
  const row = source.rows.get(id)?.row;
  const call = (p) => source.call('studio', p);
  if (action === 'archives') {
    void source.archives.refresh();
    return {};
  }
  if (action === 'contextOverview') return overview(source);
  if (action === 'contextFleet') return readFleet(source, id);
  if (action === 'contextInsight') return readInsights(source, input);
  if (action === 'tasks') {
    const rows = await call({ action, source: row?.id || id, all: input.all === true });
    return rows.map(({ source: origin, taskId, ...r }) => ({
      ...r,
      target: visible(taskId),
      source: source.localIds.has(origin) ? origin : visible(origin),
    }));
  }
  if (action === 'phoneState') return source.call('phoneState');
  if (action === 'mapModel' && valid(input.provider, 100) && valid(input.raw, 300) && valid(input.target, 300))
    return source.call('mapModel', { provider: input.provider, raw: input.raw, target: input.target });
  if (settings.has(action)) return call(input);
  if (action === 'agentTargets') {
    return draftTargets(source).devices.filter(d => d.online && !d.local).map(d => ({
      agent: d.agent,
    }));
  }
  if (action === 'dispatchGroup') {
    if (!row && !source.localIds.has(id)) throw Error('请先打开来源对话');
    const plan = taskPlan(input, draftTargets(source).devices);
    const results = await dispatchGroup(plan, member => source.call('dshDispatch', { source: row?.id || id, ...member }));
    // An index refresh failure cannot turn an accepted submission into a retry.
    void source.call('index').then(index => source.updateIndex(index)).catch(() => {});
    return results.map(r => ({ ...r, target: visible(r.target) }));
  }
  if (action === 'dispatchTask') {
    const { deviceId, cwd, text, requestKey } = input;
    if (
      (!row && !source.localIds.has(id)) ||
      !valid(text, 200000) ||
      !text.trim() ||
      !valid(cwd) ||
      !cwd.startsWith('/') ||
      !valid(requestKey, 100)
    )
      throw Error('请指定来源对话、目标和任务');
    const result = await source.call('dshDispatch', {
      source: row?.id || id,
      deviceId,
      cwd,
      prompt: text,
      requestKey,
    });
    source.updateIndex(await source.call('index'));
    return { id: visible(result.conversationId) };
  }
  if (!row) throw Error('此操作需要已配对的 Agent 对话');
  if (action === 'rewindPreview' || action === 'rollback') {
    if (!valid(input.messageId, 128)) throw Error('无效的消息');
    return source.rewind(id, input);
  }
  if (action === 'controls') {
    const { permission, mode, skillName, plan, goal } = input;
    const f = await call({ action: 'capabilities', key: row.id });
    if (
      (permission && !f.permissions?.some((p) => p.id === permission)) ||
      (mode && !f.modes.some((m) => m.id === mode)) ||
      (skillName && !f.skills.some((s) => s.name === skillName)) ||
      (plan && !f.plan) ||
      (goal && (!f.goal || !valid(goal, 12000)))
    )
      throw Error('当前 Agent 不支持这个选项');
    source.controls.set(id, {
      permission: permission || undefined,
      mode: mode || undefined,
      skillName: skillName || undefined,
      plan: plan || undefined,
      goal: goal?.trim() || undefined,
    });
    return {};
  }
  if (action === 'transcript') {
    const { thread, done } = source.acquire(id);
    try {
      await thread.watch;
      const h = thread.history;
      if (!h.initialized && !thread.closed)
        await new Promise((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            thread.listeners.delete(check);
            resolve();
          };
          const check = () => {
            if (h.initialized || thread.closed) finish();
          };
          const timer = setTimeout(finish, 1400);
          thread.listeners.add(check);
        });
      if (input.older && h.hasMore) await source.page({ address: { sessionId: id }, beforeSeq: h.base });
      return {
        ready: h.initialized,
        title: row.title,
        items: messages(h.turns(), h),
        more: h.hasMore,
        status: h.status,
        running: row.isRunning || h.conversation.turns.at(-1)?.status === 'running',
      };
    } finally {
      done();
    }
  }
  if (!sessionActions.has(action)) throw Error('不支持的操作');
  if (['delete', 'archive'].includes(action) && (input.confirm !== id || row.isRunning))
    throw Error('请先停止任务并确认操作');
  if (action === 'archive') {
    await source.archives.change(id, false);
    return {};
  }
  if (action === 'fork') {
    if (input.turn !== undefined && !valid(input.turn)) throw Error('无效的分叉位置');
    const child = await source.fork(id, { turn: input.turn });
    return { id: child.sessionId };
  }
  const result = await call({ ...input, key: row.id });
  if (action === 'parent' || action === 'child')
    return (
      result && {
        items: messages(result.turns),
        cursor: result.cursor,
        status: result.status,
        name: result.name,
      }
    );
  if (action === 'capabilities')
    return {
      ...result,
      controls: source.controls.get(id),
      targets: draftTargets(source).devices.filter((d) => d.online),
    };
  if (['handoff', 'delete', 'archive'].includes(action)) {
    source.updateIndex(await source.call('index'));
    return { id: visible(result?.key || result?.id) };
  }
  return result ?? {};
}

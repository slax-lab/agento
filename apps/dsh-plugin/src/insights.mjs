import { agentProfile, sourceAgent } from '@agento/core/agent-profiles';
import { splitMedia } from '@agento/core/media';
import { contextUsage } from '@agento/core/context';
import { activity } from '@agento/core/activity';
import { normalizeTokens } from '@agento/core/usage';
import { sessionId, visibleUserText } from './history.mjs';

const clip = (value, max = 180) => (typeof value === 'string' ? value.slice(0, max) : '');
const counts = () => ({ user: 0, assistant: 0, tool: 0, agents: 0, system: 0 });
const bounded = (value, size = 90) => value.slice(-size).reverse();
const plain = (str) => (typeof str === 'string' ? str.replace(/data:[^,\s]+;base64,[\w+/=]+/gi, '[附件]') : '');
const readable = (str) => visibleUserText(splitMedia(plain(str)).text);
const maxTurns = 120;
const cache = new WeakMap();

function analyzeTurn(turn, format) {
  // Finished turns use structural sharing in ChatSync. Never keep a second
  // copy of a transcript or reparse all old tool output on each text delta.
  const saved = cache.get(turn);
  if (saved?.format === format) return saved.result;
  const parts = counts(),
    events = [];
  let title = '',
    files = 0,
    tools = 0;
  for (const item of turn.items || []) {
    let category,
      label,
      body = '',
      output = '';
    if (item.type === 'user_message') {
      category = 'user';
      label = '提问';
      body = readable(item.text);
      title ||= clip(body, 96);
    } else if (item.type === 'assistant_message' || item.type === 'plan') {
      category = 'assistant';
      label = item.type === 'plan' ? '计划' : '回复';
      body = plain(item.text);
    } else if (item.type === 'subagent' || (item.type === 'notification' && item.agent_id)) {
      category = 'agents';
      label = item.name || 'Agent 回报';
      body = readable(item.input_text || item.body);
      output = readable(item.output || item.answer);
    } else if (item.type === 'tool_call' || item.type === 'file_change') {
      category = 'tool';
      label = item.name || '工具';
      tools++;
      body = plain(item.input_text);
      output = plain(item.output);
      if (item.type === 'file_change' && Array.isArray(item.changes)) {
        files += item.changes.length;
        label = '修改文件 · ' + item.changes.length;
        body =
          item.changes
            .slice(0, 8)
            .map((f) => clip(f?.path))
            .filter(Boolean)
            .join('、') || body;
      }
    } else if (item.type === 'system') {
      category = 'system';
      label = item.name || '系统事件';
      body = readable(item.text || item.input_text);
    } else continue;
    const size = body.length + output.length;
    parts[category] += size;
    events.push({
      category,
      label: clip(label, 64),
      size,
      detail: clip(body || (category === 'agents' && output), 240),
      status: clip(item.status, 48),
    });
  }
  const result = {
    id: turn.turn_id,
    title,
    parts,
    tools,
    files,
    events: bounded(events, 32),
    chars: Object.values(parts).reduce((a, b) => a + b, 0),
    time: turn.ended_at || turn.started_at,
    status: turn.outcome || turn.status,
    usage: normalizeTokens(turn.usage, format),
  };
  if (turn.status !== 'running') cache.set(turn, { format, result });
  return result;
}

export function summarizeContext(conversation, provider, samples = new Map()) {
  const turns = conversation.turns || [];
  const format = provider.startsWith('codex') ? 'codex' : provider?.startsWith('kimi') ? 'kimi' : 'claude';
  const parts = counts(),
    recent = [],
    events = [];
  let tools = 0,
    files = 0,
    measured = 0;
  const tokens = { input: 0, output: 0, cached: 0, total: 0 };
  for (const [index, turn] of turns.entries()) {
    const info = analyzeTurn(turn, format);
    for (const key of Object.keys(parts)) parts[key] += info.parts[key];
    if (info.usage) {
      measured++;
      for (const k of Object.keys(tokens)) tokens[k] += info.usage[k];
    }
    tools += info.tools;
    files += info.files;
    if (index < turns.length - maxTurns) continue;
    const { events: items, ...entry } = info;
    const number = index + 1;
    recent.push({ ...entry, number, window: samples.get(turn.turn_id) });
    for (const item of items.slice().reverse()) events.push({ ...item, number });
  }
  const { children, jobs } = activity(conversation);
  const current = conversation.context;
  const window = contextUsage(current?.used, current?.total, current?.estimated);
  // The Codex total is cumulative across turns. Do not add turn counters,
  // cached input, or child usage to it a second time.
  const total = normalizeTokens(conversation.usage?.total, format);
  const worker = (a) => ({
    id: a.id,
    name: clip(a.role || a.path || a.id, 88),
    status: clip(a.status, 48),
    model: clip(a.model, 100),
    effort: clip(a.effort, 32),
    prompt: clip(readable(a.prompt)),
    message: clip(readable(a.message)),
    action: clip(a.action, 48),
  });
  return {
    window,
    usage: total || (measured ? tokens : undefined),
    cumulative: !!total,
    measured,
    model: clip(conversation.model, 128),
    effort: clip(conversation.effort, 36),
    compacting: !!conversation.compacting,
    tools,
    files,
    parts,
    count: turns.length,
    turns: recent,
    events: bounded(events, 120),
    children: children.slice(0, 100).map(worker),
    childCount: children.length,
    jobs: jobs
      .slice(0, 60)
      .map((j) => ({
        id: j.id,
        name: clip(readable(j.command || j.kind)),
        status: clip(j.status),
        active: j.active,
        background: !!j.background,
        owner: clip(j.owner, 88),
        message: clip(readable(j.message)),
      })),
    jobCount: jobs.length,
  };
}

// The overview reads the existing index only. No fan-out to Agent processes,
// no session acquisition, and no history reads for unselected conversations.
export function overview(source) {
  const sessions = [];
  for (const [id, { summary }] of source.rows) {
    const { title, agentConnectOrigin: o } = summary.projections.values;
    const history = source.threads.get(id)?.history;
    const c = history?.initialized ? history.conversation : source.insightCache?.get(id);
    sessions.push({
      id,
      title: clip(title, 140),
      agent: o.agent,
      provider: o.provider,
      device: o.device,
      deviceId: o.id,
      online: summary.agentAvailable,
      running: summary.running,
      updatedAt: summary.updatedAt,
      model: clip(c?.model, 100),
      context: c?.context,
      cached: !history?.initialized,
    });
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

function linkedTasks(source, id, tasks) {
  const links = [];
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const from = task.source && (source.localIds.has(task.source) ? task.source : sessionId(task.source));
    const to = task.taskId && (source.localIds.has(task.taskId) ? task.taskId : sessionId(task.taskId));
    if (from !== id && to !== id) continue;
    const target = from === id ? to : from;
    const peer = source.rows.get(target);
    if (target && !peer && !source.localIds.has(target)) continue;
    links.push({
      id: task.id,
      target,
      incoming: to === id,
      status: task.status,
      name: clip(peer?.summary.projections.values.title || (to === id ? 'DSH' : task.deviceName), 90),
      detail: clip(readable(task.summary || task.reason || task.prompt)),
    });
  }
  return bounded(links, 40);
}

function checkedEntry(source, id, row) {
  const current = source.rows.get(id);
  if (!current || (row && (current.row.id !== row.id || current.row.deviceId !== row.deviceId)))
    throw Error('当前会话不可用或授权发生变化，请检查设备配对');
  return current;
}

export async function readFleet(source, id) {
  const { row } = checkedEntry(source, id);
  const result = await source.call('studio', { action: 'contextFleet', key: row.id });
  const { summary } = checkedEntry(source, id, row);
  const terminals = summary.agentAvailable && Array.isArray(result.terminals) ? result.terminals : [];
  return {
    links: linkedTasks(source, id, result.tasks),
    jobs: terminals.slice(0, 50).map((t) => ({
      id: JSON.stringify([t.processId, t.itemId]),
      name: clip(plain(t.command)) || '终端',
      status: 'running',
      owner: 'main',
      background: true,
    })),
    note: result.more ? '仅显示前 50 个后台终端。' : result.note,
  };
}

export async function readInsights(source, input) {
  const id = input.sessionId;
  const { row } = checkedEntry(source, id);
  const allowed = () => checkedEntry(source, id, row).summary.agentAvailable;
  const { thread, done } = source.acquire(id);
  try {
    await thread.watch;
    const h = thread.history;
    if (input.child !== undefined) {
      if (!allowed()) throw Error('设备离线，暂时无法读取子 Agent');
      const child = input.child;
      if (typeof child !== 'string' || !activity(h.conversation).children.some((a) => a.id === child))
        throw Error('无法确认该子 Agent 属于当前会话');
      const cursor = input.cursor;
      if (
        cursor != null &&
        !(['kimi', 'dsh'].includes(agentProfile(row).protocol)
          ? Number.isSafeInteger(cursor)
          : typeof cursor === 'string' && cursor.length <= 4096)
      )
        throw Error('无效的子 Agent 分页位置');
      const page = await source.call('studio', {
        action: 'child',
        key: row.id,
        child,
        ...(cursor != null && { cursor }),
      });
      if (!allowed()) throw Error('设备已离线');
      return {
        ...summarizeContext({ turns: page.turns }, sourceAgent(row)),
        more: page.cursor != null && page.cursor !== cursor,
        cursor: page.cursor,
        agent: clip(page.name),
        device: source.rows.get(id).summary.projections.values.agentConnectOrigin.device,
      };
    }
    if (input.older === true && h.hasMore && allowed())
      await source.page({ address: { sessionId: id }, beforeSeq: h.base });
    const { summary } = checkedEntry(source, id, row);
    const origin = summary.projections.values.agentConnectOrigin;
    const online = summary.agentAvailable;
    return {
      ...summarizeContext({ ...h.conversation, turns: h.turns() }, sourceAgent(row), h.contextSamples),
      ready: h.initialized,
      online,
      running: online && (summary.running || h.conversation.turns.at(-1)?.status === 'running'),
      title: summary.projections.values.title,
      agent: origin.agent,
      device: origin.device,
      more: h.hasMore,
      status: h.status,
    };
  } finally {
    done();
  }
}

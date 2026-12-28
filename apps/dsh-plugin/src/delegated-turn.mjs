import { agentProfile } from '@agento/core/agent-profiles';

const user = (item) => item.type === 'user_message';
const streaming = (turn) => turn.status === 'running' || turn.turn_id === 'stream';

// Stream JSON persists one record per message. Its opener ends before the
// first tool even runs. Only the result of this invocation can finish it.
function streamTurn(turns, start) {
  const opener = turns[start];
  const messages = [opener];
  for (let i = start + 1; i < turns.length; i++) {
    const next = turns[i];
    if (next.items.some(user)) break;
    messages.push(next);
  }
  const last = messages.at(-1);
  const live = messages.some(streaming);
  const ended = !live && !!(last.outcome || last.error);
  const final = ended ? last.items.filter((i) => i.type === 'assistant_message') : [];
  return {
    ...opener,
    status: ended ? 'ended' : 'running',
    outcome: ended ? last.outcome : undefined,
    error: last.error,
    items: [...opener.items.filter(user), ...messages.flatMap((t) => t.items.filter((i) => i.type === 'tool_call')), ...final],
  };
}

// Kimi ends a turn while background tasks run, then resumes the same request
// in turns opened by task notices. An ended turn reports what follows in
// `continuation`: "turn" or "background" means this request is not done.
// Hosts that omit it fall back to the task list.
export const prompt = (i) => user(i) && (!i.origin || ['user', 'skill', 'plugin_command'].includes(i.origin.kind));
const pending = (t) => t.status === 'ended' && ['turn', 'background'].includes(t.continuation);
const marked = (t) => t.items.some((i) => user(i) && /^\[Agento [a-f0-9-]{36}\]/.test(i.text || ''));
function kimiChain(turns, start, tasks) {
  const chain = [turns[start]];
  for (let i = start + 1; i < turns.length; i++) {
    const prev = chain.at(-1);
    if (marked(turns[i]) || (prev.continuation ? !pending(prev) : turns[i].items.some(prompt))) break;
    chain.push(turns[i]);
  }
  const last = chain.at(-1);
  const busy =
    chain.some((t) => t.status === 'running') ||
    pending(last) ||
    (!last.continuation &&
      (tasks || []).some((t) => (t.agent_id || 'main') === 'main' && t.status !== 'ended'));
  const failed = chain.find((t) => t.error || (t.outcome && t.outcome !== 'completed'));
  // A turn that ended with no more foreground work ("background" or "none")
  // carries a reply for the user; turns ended with "turn" carry progress notes.
  const replies = [
    ...new Set(
      chain
        .filter((t) => t.status === 'ended' && ['background', 'none'].includes(t.continuation))
        .map((t) => t.items.findLast(finalReply)?.text?.trim())
        .filter(Boolean),
    ),
  ];
  return {
    ...last,
    ...(replies.length && { replies }),
    ...(busy && { status: 'running' }),
    ...(failed && { error: failed.error, outcome: failed.outcome }),
    steps: chain.flatMap((t) => t.steps || []),
    items: [...turns[start].items.filter(user), ...chain.flatMap((t) => t.items.filter((i) => !user(i)))],
  };
}

export function delegatedTurn(device, turns, matches, tasks = undefined) {
  const start = turns.findIndex(matches);
  if (start < 0) return;
  const profile = agentProfile(device);
  if (profile.messageTurns) return streamTurn(turns, start);
  if (profile.protocol === 'kimi') return kimiChain(turns, start, tasks);
  return turns[start];
}

// External clients get category and lifecycle only. Tool names from custom
// servers can contain private project names, and arguments may hold secrets.
const publicTools = new Set([
  'Read', 'Write', 'Edit', 'Grep', 'Glob', 'Bash', 'WebSearch', 'WebFetch', 'FetchURL',
  'Search', 'Agent', 'AgentSwarm', 'Task', 'Skill', 'TodoList', 'SetTodoList', 'NotifyUser',
  'read', 'write', 'edit', 'grep', 'glob', 'bash', 'apply_patch', 'exec_command', 'update_plan', '终端',
]);

export function toolProgress(emit) {
  const seen = new Map();
  return (turn) => {
    if (!turn) return;
    for (const [position, item] of turn.items.entries()) {
      if (item.type !== 'tool_call') continue;
      const id = item.item_id ?? item.call_id ?? position;
      let call = seen.get(id);
      if (!call) {
        call = { index: seen.size, name: publicTools.has(item.name) ? item.name : '工具' };
        seen.set(id, call);
        emit({ index: call.index, name: call.name, status: 'started' });
      }
      if (call.done) continue;
      const failed = item.error || item.is_error || item.outcome === 'failed' ||
        ['failed', 'error', 'cancelled', 'interrupted'].includes(item.status);
      if (!failed && !['ended', 'completed', 'success', 'done'].includes(item.status)) continue;
      emit({ index: call.index, name: call.name, status: failed ? 'failed' : 'completed' });
      call.done = true;
    }
  };
}

// One short line for the requester while the Agent works. Prefer what the
// Agent says it is doing (progress title, current todo) over raw tool input.
const input = (item) => {
  if (item.input && typeof item.input === 'object') return item.input;
  try {
    return JSON.parse(item.input_text || '');
  } catch {
    return {};
  }
};
const brief = (v) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
export function turnPhase(turn) {
  if (!turn || turn.status !== 'running') return;
  let tool;
  let note;
  for (const item of turn.items) {
    if (item.type !== 'tool_call') continue;
    const args = input(item);
    if (item.name === 'NotifyUser' && brief(args.title)) note = brief(args.title);
    else if (['TodoList', 'SetTodoList', 'update_plan'].includes(item.name)) {
      const list = args.todos || args.plan || [];
      const now = Array.isArray(list) && list.find((t) => ['in_progress', 'in-progress'].includes(t?.status));
      if (now) note = brief(now.title || now.step || now.content);
    }
    tool = item;
  }
  const last = turn.items.at(-1);
  const running = tool && tool === last && tool.status === 'running';
  const detail = running
    ? brief(tool.name) + (brief(input(tool).description || input(tool).command) ? ' · ' + brief(input(tool).description || input(tool).command) : '')
    : last?.type === 'reasoning'
      ? '思考中'
      : '';
  return [note, detail].filter(Boolean).join(' · ') || '执行中';
}

export const finalReply = (item) =>
  item?.type === 'assistant_message' &&
  !item.questions?.length &&
  item.delivery !== 'async' &&
  (!item.phase || item.phase === 'final_answer') &&
  item.text?.trim();

// A private host bridge for toagent. The projected DSH journal keeps each
// message separate so fork and rewind retain native message IDs.
export function messageProgress(source, sessionId, marker) {
  const thread = source.threads.get(sessionId);
  const history = thread?.history;
  if (!history || !agentProfile(history.row).messageTurns) return;
  if (!thread.live || thread.closed) return { result: { status: '连接中断' } };
  const state = history.conversation;
  const matches = (t) => t.items.some((i) => user(i) && i.text?.startsWith(marker));
  const turn = delegatedTurn(history.row, state.turns, matches, state.tasks);
  if (!turn) return { result: null };
  const ownTurn = matches(state.turns.findLast((t) => t.items.some(prompt)));
  if (turn.error || (turn.outcome && turn.outcome !== 'completed'))
    return { ownTurn, result: { status: '执行失败', stage: 'todo' } };
  if (turn.status === 'running')
    return { ownTurn, result: { status: state.interactions?.length ? '待回答' : '执行中' } };
  const answer = (turn.replies?.join('\n\n') || turn.items.findLast(finalReply)?.text?.trim())?.slice(0, 12000);
  return { ownTurn, result: { status: '等待验收', stage: 'review', ...(answer && { answer }) } };
}

// A board card can follow any conversation without writing to it. Report
// whether the latest request is still being worked on (a Kimi chain counts
// as one request) and, once settled, its answer and a stable end marker.
export function sessionState(source, sessionId) {
  const thread = source.threads.get(sessionId);
  const history = thread?.history;
  if (!history || !thread.live || thread.closed || !history.initialized) return;
  const state = history.conversation;
  const start = state.turns.findLastIndex((t) => t.items.some(prompt));
  if (start < 0) return { busy: false, end: null };
  const turn = delegatedTurn(history.row, state.turns, (t) => t === state.turns[start], state.tasks);
  const waiting = !!state.interactions?.length;
  if (turn.status === 'running' || waiting) return { busy: true, waiting };
  const answer = (turn.replies?.join('\n\n') || turn.items.findLast(finalReply)?.text?.trim())?.slice(0, 12000);
  return {
    busy: false,
    end: start + ':' + (state.turns.at(-1)?.turn_id ?? ''),
    failed: !!(turn.error || (turn.outcome && turn.outcome !== 'completed')),
    ...(answer && { answer }),
  };
}

// OpenCode expands skill commands into the stored prompt. Match only the
// original arguments after its native skill preamble, never a marker quoted
// in the middle of a normal message.
export function sharedPrompt(device, skill, text) {
  if (!skill) return text;
  const prefix = '/' + skill + ' ';
  if (text.startsWith(prefix)) return text.slice(prefix.length);
  if (agentProfile(device).protocol !== 'opencode') return text;
  const base = text.indexOf('\n\nBase directory for this skill: ');
  if (base < 0) return text;
  const header =
    /^\n\nBase directory for this skill: [^\n]+\nRelative paths in this skill \(e\.g\., scripts\/, references\/\) are relative to this base directory\.\n\n/.exec(
      text.slice(base),
    );
  return header ? text.slice(base + header[0].length) : text;
}

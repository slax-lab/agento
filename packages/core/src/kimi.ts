import { kimiServer, kimiTool } from './kimi-mcp';
import { kimiActions, kimiNative, kimiProfile, profileChange, type NativeRequest } from './session-native';
import { projectPath, projectFolders, confirmRoots, matchWorkspace, namedWorkspace, workspaceName, type NamedWorkspace } from './project-folders';
import { codexWindow, retainCodexText, superseded } from './codex-history';
import { fileBytes, mediaSuffix } from './media';
import { HostGates, RateLimitError, retryAfterMs } from './request-governor';
import { readAccountQuota, kimiQuotaAccount, kimiQuota } from './quota';
import { checkedArtifact, type ArtifactFile } from './artifacts';
import { contextUsage, codexContext, type ContextUsage } from './context';
// Direct Kimi Remote client. No agent process or relay runs in this app.
import { type AgentCapabilities, type SendOptions, type DeviceOptions, type SessionAction, type ModelOption, textAttachments } from './agent';
type FileUpload = { name: string; data: string; boundary: string; mime: string };
type KimiServer = { name: string; url: string; headers: { Authorization: string }; transport: 'http' };
export type Tokens = { accessToken: string; refreshToken: string; expiresAt: number; deviceId: string };
export type Device = { nativeHost?:boolean; fileAccess?:boolean; browseOnly?: boolean; device_id: string; alias: string; host_name?: string; status: string; platform?: string; pairing?: 'paired' | 'unpaired' | 'unknown'; pairingError?: string; checkFailed?: boolean };
/** Host generation, separate from the receiving hub's own readVersion. */
export type ForwardedRead = { version: number; unread: boolean; manual?: boolean; completion?: string; failed?: boolean };
export type ForwardedLayout = { hidden?:boolean; pin?:number; mode?:string; rank?:number;
  folder?:{id:string;name:string;pinned:boolean;order:number;rank:number} };
export type Session = { layout?:ForwardedLayout; forwardedRead?: ForwardedRead; id: string; title: string; cwd?: string; metadata?: { cwd?: string; agento_shared?:boolean }; last_prompt?: string; updated_at: string; user_message_at?: string; activity?: string; pending_interaction?: string; workspace_id?: string; unread?: boolean; manualUnread?: boolean };
export type Frame = Record<string, any>;
export type Item = { item_id: string; type: string; text?: string; name?: string; input_text?: string; output?: string; status?: string; [key: string]: any };
export type Turn = { turn_id: string; ordinal: number; items: Item[]; status?: string; [key: string]: any };
/** What the host reports as in effect for the conversation, so menus show real values instead of "default". */
export type ActiveSettings = { model?: string; effort?: string; permission?: string };
export type PlanStep = { step: string; status: string };
export type Progress = { entries: PlanStep[]; explanation?: string; at?: number };
export type Conversation = { planMode?: boolean; swarm?: boolean; tower?: boolean; profileRevision?: number; planTurn?: string; plans?: Record<string,Progress>; childPlans?: Record<string, Progress>; queueRevision?: number; model?: string; effort?: string; permission?: string; diffs?: Record<string, string>; turns: Turn[]; interactions: Frame[]; hasMore: boolean; agentId?: string; error?: string; plan?: any[]; goal?: any; usage?: any; context?: ContextUsage; status?: string; compacting?: boolean; tasks?: Frame[]; endedTasks?: Frame[]; notice?: { level: string; title: string; detail?: string; code?: string } };
export type Socket = { send(data: string): void; close(): void; onopen: null | (() => void); onmessage: null | ((event: { data: string }) => void); onclose: null | (() => void); onerror: null | (() => void) };
export type Runtime = {
  local?(): Promise<{origin:string; token:string}>;
  binary?(url: string, headers: Record<string, string>): Promise<ArtifactFile & { status: number; errorMessage?: string }>;
  request(url: string, options?: { method?: string; headers?: Record<string, string>; body?: string; file?: FileUpload }): Promise<{ status: number; text: string; retryAfter?: string }>;
  socket(url: string, token: string): Socket;
  load(): Promise<Tokens | null>; save(tokens: Tokens | null): Promise<void>; uuid(): string;
  trace?(event: string, data: Record<string, string | number | boolean>): void;
};
/** Kimi Code Server `/api/v1/models` items, keeping the provider and reasoning levels the host advertises. */
export function kimiModels(items: any[]): ModelOption[] {
  return (Array.isArray(items) ? items : []).filter(m => typeof m?.model === 'string' && m.model).map(m => {
    const caps: string[] = Array.isArray(m.capabilities) ? m.capabilities : [];
    const efforts = Array.isArray(m.support_efforts) ? m.support_efforts.filter((e: unknown) => typeof e === 'string' && e) : [];
    const thinking = caps.includes('always_thinking') ? 'always' as const : caps.includes('thinking') || efforts.length || m.adaptive_thinking === true ? 'toggle' as const : 'none' as const;
    return { id: m.model, ...(m.is_default === true && { isDefault: true }), name: m.display_name || m.model, ...(m.provider ? { group: String(m.provider) } : {}), ...(efforts.length ? { efforts, defaultEffort: efforts.includes(m.default_effort) ? m.default_effort : efforts[Math.floor(efforts.length / 2)] } : {}), thinking };
  });
}
/** Kimi Code's own wording for its permission modes. */
const kimiPermissionDetail: Record<string, string> = { manual: '仅自动读取，其余操作逐一向你确认', yolo: '自动完成常规修改和命令；高危操作、提问和计划仍会问你', auto: '所有操作和判断自动完成；只有计划模式下的计划仍会等你审阅' };
function kimiPermissions(api: any): { id: string; name: string; detail?: string }[] {
  const body = api.paths?.['/api/v1/sessions/{session_id}/prompts']?.post?.requestBody?.content?.['application/json']?.schema;
  const prompt = body?.$ref ? api.components?.schemas?.[body.$ref.split('/').pop()]?.properties : body?.properties;
  return (kimiProfile(api).permission_mode?.enum ?? prompt?.permission_mode?.enum ?? []).map((id:string) => ({ id, name:({ manual:'始终询问', yolo:'必要时询问', auto:'完全自动' } as Record<string,string>)[id] || id, detail:kimiPermissionDetail[id] }));
}
export class ApiError extends Error { constructor(public status: number, public code: number, message: string) { super(message); } }
const AUTH = 'https://auth.kimi.com';
const REMOTE = 'https://code-rc.kimi.com';
const CLIENT = '17e5f671-d194-4dfb-9706-5516cb48c098'; // Public device-flow client, used by Kimi's remote web client.
/** Kimi requires `kind` on interaction replies: approvals carry `decision`, questions carry `answers`. */
export function kimiAnswer(body: unknown): Record<string, unknown> {
  const value = (body && typeof body === 'object' ? body : {}) as Record<string, any>;
  if (value.kind === 'approval' || value.kind === 'question') return value;
  if (typeof value.decision === 'string') {
    const out: Record<string, unknown> = { kind: 'approval', decision: value.decision };
    if (value.scope === 'session') out.scope = 'session';
    if (typeof value.feedback === 'string' && value.feedback.trim()) out.feedback = value.feedback.trim();
    if (typeof value.selected_label === 'string' && value.selected_label) out.selected_label = value.selected_label;
    return out;
  }
  // The host requires exactly one of `answers` and `dismissed`.
  if (value.dismissed === true) return { kind: 'question', dismissed: true, ...(value.method ? { method: value.method } : {}) };
  const answers: Record<string, unknown> = {};
  for (const [id, raw] of Object.entries((value.answers || {}) as Record<string, any>)) {
    const answer = raw || {};
    if (answer.kind === 'multiWithOther' || answer.kind === 'multi_with_other') answers[id] = { kind: 'multi_with_other', option_ids: answer.option_ids || [], other_text: answer.other_text ?? answer.text ?? '' };
    else answers[id] = answer;
  }
  return { kind: 'question', answers, ...(value.method ? { method: value.method } : {}) };
}
/**
 * Session actions the host dispatches. Kimi Code Server 2.7/2.8 runs more
 * `:{action}` routes than its generated OpenAPI lists; the bundled API reference
 * and dispatcher of 2.7/2.8 expose `:fork`, and 2.8 also `:undo` and `:compact`.
 * The compatibility rule is limited to those servers.
 */
export function kimiSessionActions(schema: any): Set<string> {
  const paths = schema?.paths || {}, actions = new Set<string>();
  for (const action of ['archive', 'delete', 'fork', 'undo', 'compact']) if (paths['/api/v1/sessions/{session_id}:' + action]?.post) actions.add(action);
  const legacy = schema?.info?.title === 'Kimi Code Server API' && paths['/api/v1/sessions/{session_id}:archive']?.post?.operationId === 'runSessionArchiveAction', version = String(schema?.info?.version || '');
  if (legacy && /^2\.(7|8)\./.test(version)) actions.add('fork');
  if (legacy && /^2\.8\./.test(version)) { actions.add('undo'); actions.add('compact'); }
  return actions;
}
/** Session file actions (`fs:git_status`, `fs:diff`, ...) share one dispatcher route. */
function kimiFsActions(schema: any) {
  const route = schema?.paths?.['/api/v1/sessions/{session_id}/{tail}']?.post;
  return /\bgit_status\b/.test(route?.description || '') && /\bdiff\b/.test(route?.description || '');
}
/** MCP rows from `/mcp/servers`, `/mcp/auth-statuses` and the session tool list (`/tools`). */
export function kimiMcpRows(servers: any[], auth: any[] = [], tools?: any[]) {
  // Tool rows name their server with characters outside [A-Za-z0-9_-] replaced by `_`.
  const counts = new Map<string, number>(), authStatus = new Map((Array.isArray(auth) ? auth : []).map(a => [a?.name, a?.auth_status]));
  for (const tool of tools || []) if (tool?.source === 'mcp' && tool.active !== false && typeof tool.mcp_server_id === 'string') counts.set(tool.mcp_server_id, (counts.get(tool.mcp_server_id) || 0) + 1);
  return (Array.isArray(servers) ? servers : []).filter(s => typeof s?.name === 'string' && s.name).map(s => {
    const loaded = counts.get(s.name.replace(/[^A-Za-z0-9_-]/g, '_')) ?? counts.get(s.name) ?? 0, login = authStatus.get(s.name);
    const status = s.config?.enabled === false ? '已停用' : login === 'oauth-required' ? '需要登录' : login === 'oauth-expired' ? '登录已过期' : login === 'unavailable' ? '不可用'
      : !tools ? '已配置' : loaded ? '已连接' : s.config?.deferred ? '按需加载' : '未连接';
    return { name: s.name, status, tools: loaded };
  });
}
// Subscribe errors the official client does not retry: invalid frame, missing session, session unavailable.
const permanentSubscribeCodes = new Set([40001, 40401, 40930]);
const kimiActionErrors: Record<number, string> = {
  40901: '请先停止当前任务，再执行此操作',
  40908: '这个项目不是 Git 仓库，或主机上没有可用的 git',
  40910: '当前有任务或上下文变更正在进行，或没有可压缩的历史',
  40911: '这一轮不能回退：它不是由用户输入开启，或回退范围跨越了上下文压缩',
  40932: '会话已被其他客户端更新，请先确认最新历史再回退',
};
const kimiActionError = (error: unknown) => error instanceof ApiError && kimiActionErrors[error.code] ? new ApiError(error.status, error.code, kimiActionErrors[error.code]) : error;
export const emptyConversation = (): Conversation => ({ turns: [], interactions: [], hasMore: false });

const stops = new Set(['interrupted', 'cancelled', 'canceled', 'aborted', 'stopped']);
export function interrupted(turn: Turn) {
  return stops.has(turn.outcome) || stops.has(turn.status ?? '');
}

// Codex does not persist an unfinished message on interrupt. Even a "full"
// read can end just before the last text we displayed. Only fill that gap
// within the same turn. Never manufacture a turn, tool, question or thought.
function keepReply(next: Turn, previous?: Turn): Turn {
  if (!previous || next === previous) return next;
  const stopped = interrupted(next) || (interrupted(previous) && next.status === 'ended');
  if (!stopped && !(next.status === 'running' && previous.status === 'running')) return next;
  if (next.items_complete !== undefined) return retainCodexText(next, previous);
  const reply = (i: Item) => i.type === 'assistant_message' && !i.questions?.length && i.delivery !== 'async';
  const previousAnswers = previous.items.filter(reply), last = previousAnswers.at(-1);
  if (!last?.text?.trim()) return next;
  const current = next.items.find(i => i.item_id === last.item_id);
  if (current) {
    if (!reply(current) || current.text === last.text || !last.text.startsWith(current.text || '')) return next;
    return { ...next, items: next.items.map(i => i === current ? { ...i, text: last.text } : i) };
  }
  // Replaying a rollout can regenerate item IDs. An equivalent or newer
  // assistant message already occupying this position takes precedence.
  const answers = next.items.filter(reply);
  const replacement = answers[previousAnswers.length - 1];
  if (answers.length === previousAnswers.length && replacement && last.text !== replacement.text &&
      last.text.startsWith(replacement.text || '') && !previousAnswers.some(i => i.item_id === replacement.item_id))
    return { ...next, items: next.items.map(i => i === replacement ? { ...i, text: last.text } : i) };
  if (answers.length >= previousAnswers.length || answers.some(i => i.text === last.text)) return next;
  return { ...next, items: [...next.items, last] };
}

export function retainReplies(turns: Turn[], prior: Turn[], codex = false) {
  if (!prior.length || !turns.length) return turns;
  const byId = new Map(prior.map(t => [t.turn_id, t]));
  return turns.map(t => {
    const old = byId.get(t.turn_id);
    if (codex && old && t.items_complete === false && old.items.length) {
      // A summary is a partial update. Keep the hydrated tools and intermediate
      // messages until a complete item page for this turn replaces them.
      const complete = old.items_complete && old.status === 'ended' && old.outcome === t.outcome;
      return retainCodexText({ ...t, items_complete: !!complete }, old, true);
    }
    return codex && old && old !== t ? retainCodexText(t, old) : keepReply(t, old);
  });
}
export function reduceFrame(state: Conversation, frame: Frame): Conversation {
  if (frame.type === 'profile.reset') return { ...state, profileRevision: undefined };
  if (frame.type === 'queue.changed') return { ...state, queueRevision: (state.queueRevision || 0) + 1 };
  if ((frame.type === 'model' && (!frame.agent_id || frame.agent_id === 'main')) || (frame.type === 'agent' && frame.agent_id === 'main')) {
    // Kimi `agent` frames carry the session's model, thinking level and permission mode; Codex
    // reports the same through `model` frames built from thread/resume.
    const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
    const model = text(frame.model), effort = text(frame.thinking?.effort ?? frame.thinking ?? frame.effort), permission = text(frame.permission_mode ?? frame.permission);
    const live = frame.type === 'agent' ? { ...(typeof frame.status === 'string' ? { status: frame.status } : {}), ...(typeof frame.compacting === 'boolean' ? { compacting: frame.compacting } : {}) } : {};
    const rev = Number.isSafeInteger(frame.profile_revision) ? frame.profile_revision : undefined;
    if (rev != null && state.profileRevision != null && rev < state.profileRevision) return { ...state, ...live };
    const settings = {
      ...(rev != null && { profileRevision: rev }),
      ...(typeof frame.plan_mode === 'boolean' && { planMode: frame.plan_mode }),
      ...(typeof frame.swarm_mode === 'boolean' && { swarm: frame.swarm_mode }),
      ...(typeof frame.tower_mode === 'boolean' && { tower: frame.tower_mode }),
    };
    if (model || effort || permission || Object.keys(live).length || Object.keys(settings).length) return { ...state, ...live, ...settings, ...(model && state.model && model !== state.model ? { effort: undefined } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(permission ? { permission } : {}) };
  }
  // Kimi re-sends pending interactions after every accepted subscription; ones
  // that ended while disconnected get no frame, so the reset clears them first.
  if (frame.type === 'interaction' && frame.reset === true) return { ...state, interactions: [] };
  if (frame.type === 'task.list' || frame.type === 'task' && frame.task_id) {
    const owner = frame.agent_id || 'main';
    const rest = (state.tasks || []).filter(t => (t.agent_id || 'main') !== owner || (frame.type === 'task' && t.task_id !== frame.task_id));
    if (frame.type === 'task.list') return { ...state, tasks: [...rest, ...(frame.tasks || []).filter((t: any) => t?.task_id).map((t: any) => ({ ...t, agent_id:owner }))] };
    const { type: _type, session_id: _session, event_created_at: _at, ...value } = frame;
    const task = { ...value, agent_id:owner };
    const ended = (state.endedTasks || []).filter(t => t.agent_id !== owner || t.task_id !== frame.task_id);
    return frame.status === 'ended' ? { ...state, tasks:rest, endedTasks:[task, ...ended].slice(0,40) } : { ...state, tasks:[...rest,task], endedTasks:ended };
  }
  if (frame.type === 'notice' && typeof frame.title === 'string') return { ...state, notice: { level: frame.level || 'info', title: frame.title, ...(frame.detail ? { detail: frame.detail } : {}), ...(frame.code ? { code: frame.code } : {}) } };
  // A finished step lands in `steps` by index; `retry` replaces the turn's copy and its absence clears it.
  if (frame.type === 'turn.updated') return { ...state, turns: state.turns.map(turn => {
    if (turn.turn_id !== frame.turn_id) return turn;
    const { retry: _retry, ...rest } = turn, next: Turn = { ...rest, ...(frame.retry ? { retry: frame.retry } : {}) };
    if (frame.step && Number.isInteger(frame.step.index)) { const steps = [...(turn.steps || [])]; steps[frame.step.index - 1] = frame.step; next.steps = steps; }
    return next;
  }) };
  if (frame.type === 'todo' || frame.type === 'plan') {
    const raw = frame.type === 'todo' ? frame.items : frame.entries;
    if (!Array.isArray(raw)) return state;
    const entries: PlanStep[] = raw.flatMap(i => {
      const step = i?.step ?? i?.title;
      return typeof step === 'string' && step.trim() ? [{ step, status: i.status === 'done' ? 'completed' : i.status }] : [];
    });
    const progress = { entries, ...(typeof frame.explanation === 'string' && { explanation: frame.explanation }),
      at: Date.parse(frame.event_created_at) || Date.now() };
    if (frame.agent_id && frame.agent_id !== 'main') {
      const childPlans = Object.fromEntries([...Object.entries(state.childPlans || {}).filter(([id]) => id !== frame.agent_id),
        [frame.agent_id,progress]].slice(-32));
      return { ...state, childPlans };
    }
    const turn = frame.turn_id || (frame.type === 'todo' ? 'main' : undefined);
    if (!turn) return { ...state, plan: entries };
    const plans = Object.fromEntries([...Object.entries(state.plans || {}).filter(([id]) => id !== turn), [turn, progress]].slice(-48));
    const current = state.turns.at(-1);
    if (frame.turn_id && current && current.turn_id !== turn && state.turns.some(t => t.turn_id === turn)) return { ...state, plans };
    return { ...state, plan: entries, planTurn: turn, plans };
  }
  if (frame.type === 'context') return { ...state, context: contextUsage(frame.context_tokens, frame.max_context_tokens, frame.estimated), usage: { ...state.usage, contextTokens: frame.context_tokens, maxContextTokens: frame.max_context_tokens } };
  if (frame.type === 'goal' || frame.type === 'goal.updated') return { ...state, goal: frame.goal };
  if (frame.type === 'usage' || frame.type === 'usage.updated') {
    const sample=frame.sample;
    const turns=sample ? state.turns.map(t=>t.turn_id===frame.turn_id ?
      {...t,decodeSamples:{...t.decodeSamples,[sample.total]:sample}}:t) : state.turns;
    return { ...state, turns, usage: frame.usage, ...(frame.usage?.last ? { context: codexContext(frame.usage) } : {}) };
  }
  if (frame.type === 'turns.failed') return { ...state, error: frame.msg || '无法加载会话' };
  // Latest aggregated unified diff for a turn (Codex turn/diff/updated).
  if (frame.type === 'turn.diff') return { ...state, diffs: { ...state.diffs, [frame.turn_id]: frame.diff || '' } };
  if (frame.type === 'interaction') return { ...state, interactions: [...state.interactions.filter(x => x.interaction_id !== frame.interaction_id), ...(frame.status === 'pending' ? [frame] : [])] };
  if (frame.type === 'turns') {
    const codex = frame.provider === 'codex';
    if (codex && !frame.turns.length && state.turns.length) return state;
    const samples=new Map(state.turns.filter(t=>t.decodeSamples).map(t=>[t.turn_id,t.decodeSamples]));
    const incoming = retainReplies(frame.turns, state.turns, codex).map(t => samples.has(t.turn_id) && !t.decodeSamples ?
      {...t,decodeSamples:samples.get(t.turn_id)} : t);
    const turns = codex && frame.history_replay !== false ? codexWindow(incoming, state.turns, frame.has_more) : incoming;
    const merged = frame.history_replay === false ? [...new Map([...state.turns, ...turns].map(t => [t.turn_id, t])).values()] : turns;
    const settled = codex ? merged.map((t, i) => i < merged.length - 1 ? superseded(t) : t) : merged;
    const active = settled.at(-1)?.turn_id;
    const snapshot = codex && active ? state.plans?.[active] : undefined;
    return { ...state, ...(codex && state.planTurn && active && state.planTurn !== active ? { plan: snapshot?.entries, planTurn: active } : {}), turns: settled, hasMore: frame.has_more, agentId: frame.agent_id, error: undefined };
  }
  if (frame.type === 'turns.removed') return { ...state, turns: state.turns.filter(t => !(frame.turn_ids || []).includes(t.turn_id)) };
  if (frame.type === 'turn.started' || frame.type === 'turn.ended') {
    const old = state.turns.find(t => t.turn_id === frame.turn.turn_id);
    const codex = frame.turn.items_complete !== undefined;
    // An empty reconnect page may have reset the transport's ordinal counter.
    // Keep late stops on their original turn even if the next prompt arrived.
    const ordinal = codex ? old?.ordinal ?? Math.max(frame.turn.ordinal, (state.turns.at(-1)?.ordinal ?? -1) + 1)
      : frame.turn.ordinal;
    // Even a "full" completion can omit previously emitted tool steps. A
    // terminal notification closes the live turn, it is not a deletion.
    const items = frame.turn.items?.length ? frame.turn.items : old?.items || [];
    const earlier = state.turns.filter(t => t !== old).map(t =>
      codex && t.ordinal < ordinal ? superseded(t) : t);
    const next = { ...frame.turn, ordinal, items, ...(old?.decodeSamples && {decodeSamples:old.decodeSamples}) };
    const received = codex && old && (frame.type === 'turn.ended' || frame.turn.items_complete === false)
      ? retainCodexText(next, old, true) : keepReply(next, old);
    const turns = [...earlier, received].sort((a, b) => a.ordinal - b.ordinal);
    return { ...state, ...(codex && state.planTurn && turns.at(-1) === received && state.planTurn !== received.turn_id
      ? { plan: state.plans?.[received.turn_id]?.entries, planTurn: received.turn_id } : {}), turns };
  }
  if (!frame.type?.startsWith('item.')) return state;
  return { ...state, turns: state.turns.map(turn => {
    if (turn.turn_id !== frame.turn_id) return turn;
    let items = turn.items;
    if (frame.type === 'item.started' || frame.type === 'item.ended') {
      const index = items.findIndex(i => i.item_id === frame.item.item_id ||
        (frame.item.provider === 'codex' && frame.item.type === 'user_message' && frame.item.clientId &&
          i.type === 'user_message' && i.clientId === frame.item.clientId));
      const before = items[index], incoming = frame.item;
      const item = before?.type === 'assistant_message' && incoming.type === before.type && before.text && !incoming.text && !incoming.questions?.length
        ? { ...incoming, text: before.text } : incoming;
      items = index < 0 ? [...items, item] : items.map((x, i) => i === index ? item : x);
    } else if (frame.type === 'item.removed') items = items.filter(i => i.item_id !== frame.item_id);
    else items = items.map(item => {
      if (item.item_id !== frame.item_id) return item;
      if (frame.type === 'item.updated') return { ...item, ...frame.set };
      if (frame.type === 'item.delta' && ['text', 'input_text', 'output'].includes(frame.field)) return { ...item, [frame.field]: (item[frame.field] || '') + frame.delta };
      return item;
    });
    return { ...turn, items };
  }) };
}

// Task commands share the subscribed session socket. A viewer renews a short
// output lease. Closing the pane or losing the socket never replays a command.
export class KimiTaskPort {
  private pending = new Map<string, (error?: string, task?: Frame) => void>();
  private tails = new Map<string, { text:string; offset:number; timer?: ReturnType<typeof setTimeout>; ready:Promise<Frame> }>();
  constructor(private session:string, private uuid:()=>string, private transmit:(s:string)=>boolean) {}
  private request(task:Frame, action:string):Promise<Frame> {
    const id = this.uuid();
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => this.pending.get(id)?.('任务请求超时，请刷新状态'), 12000);
      this.pending.set(id,(error,value) => {
        this.pending.delete(id); clearTimeout(timer);
        if (error) reject(Error(error)); else resolve(value || {});
      });
      if (!this.transmit(JSON.stringify({ type:'task.' + action, request_id:id, session_id:this.session, agent_id:task.agent_id || 'main',
        task_id:task.task_id, ...(action === 'watch' && {tail_bytes:32768}) }))) this.pending.get(id)?.('任务连接已断开');
    });
  }
  async run(task:Frame, action:'watch'|'stop'|'background') {
    if (!['watch','stop','background'].includes(action)) throw Error('未知任务操作');
    if (action !== 'watch') return this.request(task,action);
    const key = JSON.stringify([task.agent_id || 'main',task.task_id]);
    let tail = this.tails.get(key);
    if (!tail) {
      if (this.tails.size >= 6) throw Error('打开的输出过多，请稍后重试');
      tail = { text:'', offset:-1, ready:this.request(task,action) };
      this.tails.set(key,tail);
    }
    clearTimeout(tail.timer);
    tail.timer = setTimeout(() => { this.tails.delete(key); void this.request(task,'unwatch').catch(() => {}); }, 10000);
    try { await tail.ready; } catch (error) { clearTimeout(tail.timer); this.tails.delete(key); throw error; }
    return { output:tail.text, offset:tail.offset };
  }
  receive(frame:Frame) {
    if (frame.type === 'response') this.pending.get(frame.request_id)?.(frame.code === 0 ? undefined : frame.msg || '主机不支持此操作',frame.task);
    if (frame.type !== 'task.output' || frame.session_id !== this.session || typeof frame.text !== 'string') return;
    const tail = this.tails.get(JSON.stringify([frame.agent_id,frame.task_id]));
    if (!tail || !Number.isSafeInteger(frame.offset) || frame.offset <= tail.offset) return;
    tail.offset = frame.offset;
    tail.text = (tail.text + frame.text).slice(-32768);
  }
  close() {
    for (const tail of this.tails.values()) clearTimeout(tail.timer);
    this.tails.clear();
    for (const reject of this.pending.values()) reject('任务连接已断开，请刷新状态');
  }
}

export class KimiClient {
  private tokens: Tokens | null = null;
  private refreshing?: Promise<void>;
  private authGeneration = 0;
  private gates = new HostGates();
  private liveChats = new Map<Socket, string>();
  hasLiveConnection(device: string) {
    for (const id of this.liveChats.values()) if (id === device) return true;
    return false;
  }
  private handshakeRefreshAt = 0;
  constructor(private io: Runtime) {}
  resetConnections(device?: string) { this.gates.reset(device); }
  nudgeConnections() { this.gates.nudge(); }
  async restore() { this.tokens = await this.io.load(); return !!this.tokens; }
  async logout() { this.authGeneration++; this.tokens = null; this.modelMetadata.clear(); this.modelMetadataPending.clear(); this.schemas.clear(); this.management.clear(); this.catalogs.clear(); await this.io.save(null); }
  private deviceHeaders(deviceId: string) { return { 'X-Msh-Platform': 'kimi_code_cli', 'X-Msh-Version': '0.0.0', 'X-Msh-Device-Id': deviceId }; }
  private async oauth(path: string, values: Record<string, string>, deviceId: string) {
    const res = await this.io.request(AUTH + path, { method: 'POST', headers: { ...this.deviceHeaders(deviceId), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams({ client_id: CLIENT, ...values }).toString() });
    let data: any;
    try { data = JSON.parse(res.text); } catch { throw new Error(`Kimi 登录服务暂时不可用（${res.status}）`); }
    return { status: res.status, data };
  }
  async beginLogin() {
    const deviceId = this.io.uuid();
    const { status, data } = await this.oauth('/api/oauth/device_authorization', {}, deviceId);
    if (status !== 200 || !data.device_code) throw new Error('无法开始 Kimi 授权，请稍后重试');
    return { ...data, deviceId, deadline: Date.now() + Number(data.expires_in) * 1000 };
  }
  async pollLogin(flow: any): Promise<'pending' | 'slow_down' | 'success'> {
    const generation = this.authGeneration;
    if (Date.now() > flow.deadline) throw new Error('授权码已过期，请重新登录');
    const { status, data } = await this.oauth('/api/oauth/token', { device_code: flow.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, flow.deviceId);
    if (status === 200) {
      if (generation !== this.authGeneration) throw new Error('授权已取消');
      await this.acceptTokens(data, flow.deviceId); return 'success';
    }
    if (data.error === 'authorization_pending') return 'pending';
    if (data.error === 'slow_down') return 'slow_down';
    throw new Error(data.error === 'access_denied' ? '授权已取消' : '授权失败或已过期，请重试');
  }
  private async acceptTokens(data: any, deviceId: string) {
    if (!data.access_token || !data.refresh_token || !(Number(data.expires_in) > 0)) throw new Error('登录响应缺少有效凭据');
    this.tokens = { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + Number(data.expires_in) * 1000, deviceId };
    await this.io.save(this.tokens);
  }
  private async token(force = false): Promise<string> {
    if (this.io.local) return (await this.io.local()).token;
    if (!this.tokens) throw new ApiError(401, 0, '请先登录 Kimi');
    if (force || Date.now() > this.tokens.expiresAt - 60000) {
      if (!this.refreshing) this.refreshing = (async () => {
        const tokens = this.tokens!; const generation = this.authGeneration;
        const { status, data } = await this.oauth('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refreshToken }, tokens.deviceId);
        if (generation !== this.authGeneration) throw new Error('登录状态已改变');
        // Only a rejected grant ends the login; an unavailable or throttled auth
        // service is retried, otherwise every watcher would park as "expired".
        if (status === 429) throw new RateLimitError('Kimi 登录服务请求过于频繁，请稍后再试', 60000);
        if (status !== 200 && (!status || status >= 500)) throw new ApiError(status, 0, `Kimi 登录服务暂时不可用（${status}）`);
        if (status !== 200) throw new ApiError(status, 0, '登录已过期，请退出后重新授权');
        await this.acceptTokens(data, tokens.deviceId);
      })().finally(() => { this.refreshing = undefined; });
      await this.refreshing;
    }
    if (!this.tokens) throw new Error('登录已退出');
    return this.tokens.accessToken;
  }
  async request<T = any>(path: string, body?: unknown, file?: FileUpload, method?: 'DELETE'): Promise<T> {
    const local = await this.io.local?.();
    const run = (token: string) => this.io.request((local?.origin || REMOTE) + path, { ...(file && { file }), method: method || (body === undefined && !file ? 'GET' : 'POST'), headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let res = await run(local?.token ?? await this.token());
    if (!local && res.status === 401) res = await run(await this.token(true));
    if (res.status === 429) throw new RateLimitError('Kimi 请求过于频繁，请稍后再试', retryAfterMs(res.retryAfter));
    if (res.status === 204) return undefined as T;
    let data: any;
    try { data = JSON.parse(res.text); } catch { throw new ApiError(res.status, 0, '远程设备响应异常，请检查主机是否在线'); }
    if (res.status < 200 || res.status >= 300 || (typeof data.code === 'number' && data.code !== 0)) {
      const message = data.msg || data.error?.message || data.message || `请求失败（${res.status}）`;
      throw new ApiError(res.status, data.code || 0, message);
    }
    return 'code' in data ? data.data : data;
  }
  private path(device: string, tail: string) { return this.io?.local ? tail : `/devices/${encodeURIComponent(device)}${tail}`; }
  devices() { return this.request<{ devices: Device[] }>('/v1/remote/devices'); }
  private schemas = new Map<string, Promise<any>>();
  private schema(device: string) {
    if (!this.schemas.has(device)) this.schemas.set(device, this.request(this.path(device, '/openapi.json')).catch(error => { this.schemas.delete(device); throw error; }));
    return this.schemas.get(device)!;
  }
  async protocolInfo(device: string) {
    const api = await this.schema(device);
    const paths = Object.fromEntries(Object.entries(api.paths || {}).filter(([path]) => /sessions|workspace|fs|models/.test(path)));
    return { info: api.info, paths, schemas: api.components?.schemas };
  }
  async archivePage(device: string, cursor?: string) {
    const params = (await this.schema(device)).paths?.['/api/v1/sessions']?.get?.parameters || [];
    const supports = (name: string) => params.some((p: any) => p.name === name);
    const filter = supports('archived') ? 'archived=true' : supports('archived_only') ? 'archived_only=true' : '';
    if (!filter) throw Error('该 Kimi 主机没有提供归档列表');
    return this.request<{ items: Session[]; has_more: boolean; next_page_token?: string }>(this.path(device,
      '/api/v1/sessions?' + filter + '&page_size=100' + (cursor ? '&page_token=' + encodeURIComponent(cursor) : '')));
  }
  async unarchive(device: string, session: string) {
    const paths = (await this.schema(device)).paths;
    if (!paths?.['/api/v1/sessions/{session_id}:restore']?.post) throw Error('该 Kimi 主机没有提供恢复操作');
    const path = this.path(device, '/api/v1/sessions/' + encodeURIComponent(session));
    const restored = await this.request(path + ':restore', {});
    // A restored session keeps its original date. Reloading only the first
    // page can't recover its device binding on a forwarding computer.
    const match = (row: any): row is Session =>
      row?.id === session && !row.archived && typeof row.updated_at === 'string';
    const row = restored?.session ?? restored;
    if (match(row)) return row;
    if (paths['/api/v1/sessions/{session_id}']?.get) {
      const current = await this.request(path).catch(() => undefined);
      if (match(current)) return current;
    }
  }
  sessions(device: string, pageToken?: string) { return this.request<{ items: Session[]; has_more: boolean; next_page_token?: string; total?: number }>(this.path(device, '/api/v1/sessions?page_size=50' + (pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : ''))); }
  async initialTitle(device: string, session: string) {
    const api = await this.schema(device);
    if (!api.paths?.['/api/v1/sessions/{session_id}/title/generate']?.post) return null;
    const result = await this.request(this.path(device, '/api/v1/sessions/' + encodeURIComponent(session) + '/title/generate'),
      { force: false, source: 'user_prompts' });
    return typeof result?.title === 'string' ? result.title.trim() || null : null;
  }
  async promptPredictionStatus(device: string, enable?: boolean) {
    const meta = () => this.request(this.path(device, '/api/v1/meta'));
    const info = await meta();
    const state = info?.experimental_flags?.prompt_prediction;
    if (typeof state !== 'boolean') return 'unknown';
    const profile = info?.experimental_beta?.profile;
    const flag = info?.experimental_features?.find((f: any) => f.id === 'prompt_prediction');
    if (flag?.source === 'env') return state ? 'env-on' : 'env-off';
    if (!flag || !['cli', 'desktop'].includes(profile)) return state ? 'fixed-on' : 'fixed-off';
    if (typeof enable !== 'boolean' || state === enable) return state ? 'enabled' : 'disabled';
    // Update just the selected profile. Never expose other config fields to the UI.
    await this.request(this.path(device, '/api/v1/config'), {
      experimental: { [profile]: { prompt_prediction: enable } },
    });
    if ((await meta())?.experimental_flags?.prompt_prediction !== enable)
      throw Error('主机未应用输入预测设置，请检查 Kimi Code 配置');
    return enable ? 'enabled' : 'disabled';
  }
  async predictPrompt(device: string, session: string, turn: Turn, signal: AbortSignal) {
    if (!Number.isSafeInteger(turn.turn_number) || turn.turn_number < 0 || signal.aborted) return null;
    const api = await this.schema(device);
    // Kimi 2.8+ implements this experimental action but omits
    // it from OpenAPI. The server itself can decline by returning null.
    if (!api.paths?.['/api/v1/sessions/{session_id}:predict-prompt']?.post &&
        !(api.info?.title === 'Kimi Code Server API' && /^2\.(8|9|[1-9]\d+)\./.test(api.info.version))) return null;
    if (signal.aborted) return null;
    const path = this.path(device, '/api/v1/sessions/' + encodeURIComponent(session));
    const prediction_id = this.io.uuid();
    const cancel = () => { void this.request(path + ':cancel-prompt-prediction', { prediction_id, reason: 'session' }).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await this.request(path + ':predict-prompt', { prediction_id, expected_turn_id: turn.turn_number });
      return !signal.aborted && typeof result?.prediction === 'string' ? result.prediction : null;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  async multiProject(device: string) {
    const api = await this.schema(device);
    const fields = (path: string) => {
      const body = api.paths?.[path]?.post?.requestBody?.content?.['application/json']?.schema;
      return (body?.$ref ? api.components?.schemas?.[body.$ref.split('/').pop()] : body)?.properties;
    };
    return !!(fields('/api/v1/workspaces')?.additional_dirs && fields('/api/v1/sessions')?.workspace_id);
  }
  async namedWorkspaces(device:string) {
    if (!await this.multiProject(device)) throw Error('该 Kimi 版本不支持多项目工作区');
    const { items } = await this.request(this.path(device, '/api/v1/workspaces'));
    const rows: NamedWorkspace[] = [];
    for (const w of items) {
      if (w.kind !== 'managed') continue;
      try { rows.push(namedWorkspace(w.id,w.name,[w.root,...(w.additional_dirs || [])])); }
      catch { /* Skip unsupported workspace types. */ }
    }
    return rows;
  }
  private async workspace(device: string, root: string, dirs: string[], name?:string, id?:string) {
    if (name) {
      const match = matchWorkspace(await this.namedWorkspaces(device), name, [root,...dirs], id);
      if (match) return match.id;
    }
    const url = this.path(device, '/api/v1/workspaces');
    if (!name) {
      if (!await this.multiProject(device)) throw Error('该 Kimi 版本不支持多项目工作区');
      const { items } = await this.request(url);
      const existing = items.find((w: any) => w.id && w.root === root && w.kind === 'managed' &&
        JSON.stringify(w.additional_dirs || []) === JSON.stringify(dirs));
      if (existing) return existing.id as string;
    }
    const ws = await this.request(url, {
      root, additional_dirs: dirs, name: name || root.split('/').pop()?.slice(0,100), idempotency_key: this.io.uuid(),
    });
    if (!ws.id || ws.root !== root || (name && ws.name !== name)) throw Error('Kimi 工作区创建失败');
    confirmRoots(dirs, ws.additional_dirs || []);
    return ws.id as string;
  }
  async checkWorkspace(device: string, session: string, root: string, dirs: string[], isolated: boolean) {
    const current = await this.request(this.path(device, '/api/v1/sessions/' + encodeURIComponent(session)));
    const {items} = await this.request(this.path(device, '/api/v1/workspaces'));
    const ws = items.find((w: any) => w.id === current.workspace_id);
    if (!ws || ws.root !== root) throw Error('共享工作区已变化，请开启新对话');
    confirmRoots(dirs, ws.additional_dirs);
    if (isolated) {
      const trees = await this.request(this.path(device, '/api/v1/worktrees'));
      if (!dirs.every(path => trees.items.some((t: any) => t.path === path && t.origin === 'product' && !t.missing)))
        throw Error('附加 worktree 已变化，请开启新对话');
    }
  }
  async workspaceGit(device: string, multiple = false) {
    const {paths} = await this.schema(device);
    return !!paths?.['/api/v1/workspaces/{workspace_id}/git/branches']?.get &&
      (!multiple || !!(paths['/api/v1/worktrees']?.get && paths['/api/v1/sessions/{session_id}:delete']?.post)) &&
      await this.multiProject(device);
  }
  async createWorkspaceCheckouts(device: string, roots: string[], model: string | undefined, permission = 'manual') {
    if (!await this.canCreateWorktree(device) || !kimiPermissions(await this.schema(device)).some(x => x.id === permission))
      throw Error('该 Kimi 版本不支持独立工作区');
    if (!await this.workspaceGit(device, roots.length > 1)) throw Error('该 Kimi 版本未提供多项目独立检出接口');
    const repos = await Promise.all(roots.map(async root => {
      const id = await this.workspace(device, root, []);
      const git = await this.request(this.path(device, '/api/v1/workspaces/' + encodeURIComponent(id) + '/git/branches'));
      if (!git.is_repo || !git.head_branch || git.head_branch === 'HEAD') throw Error('请选择有本地分支的 Git 仓库：' + root);
      return {root,id,branch:git.head_branch};
    }));
    // Kimi provisions each checkout through a session. Remove the empty helper
    // only, keeping the checkout for the main managed workspace.
    const additionalDirs: string[] = [];
    for (const {id,root,branch} of repos.slice(1)) {
      const helper = await this.checkout(device, root, model, branch, undefined, id, permission);
      const result = await this.request(this.path(device, '/api/v1/sessions/' + encodeURIComponent(helper.id) + ':delete'),
        { remove_worktree: false, delete_branch: false });
      if (!result.deleted) throw Error('Kimi 未确认清理临时会话');
      additionalDirs.push((helper.cwd || helper.metadata?.cwd)!);
    }
    const {root,branch} = repos[0];
    const id = await this.workspace(device, root, additionalDirs);
    const session = await this.checkout(device, root, model, branch, undefined, id, permission);
    await this.checkWorkspace(device, session.id, root, additionalDirs, true);
    return {session, additionalDirs};
  }
  async canCreateWorktree(device: string) {
    const api = await this.schema(device);
    const body = api.paths?.['/api/v1/sessions']?.post?.requestBody?.content?.['application/json']?.schema;
    const schema = body?.$ref ? api.components?.schemas?.[body.$ref.split('/').pop()] : body;
    return !!schema?.properties?.worktree && (!!api.paths?.['/api/v1/sessions/{session_id}/fs:git_status']?.post ||
      await this.workspaceGit(device));
  }
  private async matchesTree(device: string, tree: any, cwd: string) {
    if (!tree?.path || !tree.branch) return false;
    // macOS can canonicalize /tmp to /private/tmp. Ask the remote inventory
    // instead of guessing whether two paths refer to the same checkout.
    const {items} = await this.request(this.path(device, '/api/v1/worktrees'));
    return items.some((t: any) => t.path === cwd && t.branch === tree.branch && t.origin === 'product' && !t.missing);
  }
  // The extra checkouts of a multi-project session live on its workspace.
  async sessionDirs(device: string, session: string): Promise<string[]> {
    const current = await this.request(this.path(device, '/api/v1/sessions/' + encodeURIComponent(session)));
    const {items} = await this.request(this.path(device, '/api/v1/workspaces'));
    const ws = items.find((w: any) => w.id === current?.workspace_id);
    if (!ws || !Array.isArray(ws.additional_dirs)) throw Error('未找到会话工作区');
    return ws.additional_dirs;
  }
  async releaseWorktrees(device:string,roots:string[],paths:string[],session:string){
    const url=this.path(device,'/api/v1/worktrees');
    const inventory=await this.request(url);
    const inspect=await this.request(url+':inspect',{paths});
    if(!session || !paths.length || paths.length!==roots.length || new Set(paths).size!==paths.length ||
      Object.keys(inspect.errors).length)throw Error('无法检查工作树');
    for(const [i,path] of paths.entries()){
      const match=(row:any)=>row.path===path;
      const tree=inventory.items.find(match), status=inspect.items.find(match);
      if(tree?.origin!=='product'||tree.repo_root!==roots[i] || tree.path===tree.repo_root ||
        status?.uncommitted_files!==0 || status.unpushed_commits!==0 || tree.branch!==status.branch ||
        [tree,status].some(row=>!Array.isArray(row.sessions)||row.sessions.some((s:any)=>s.busy!==false||s.id!==session)) ||
        (i===0 && !status.sessions.some((s:any)=>s.id===session)))throw Error('工作树仍在使用或存在未交付的改动');
    }
    for(const path of paths){
      const result=await this.request(url+':remove',{path,delete_branch:false});
      if(result?.removed!==true) throw Error('未确认工作树已移除');
    }
  }
  async checkWorktree(device: string, session: string, cwd: string) {
    const current = await this.request(this.path(device, '/api/v1/sessions/' + encodeURIComponent(session)));
    const tree = current?.worktree;
    if (current?.id !== session || (current.cwd || current.metadata?.cwd) !== cwd ||
        (tree?.path !== cwd && !await this.matchesTree(device, tree, cwd)) || tree.missing || tree.setup?.status !== 'ready')
      throw Error('原共享 worktree 已变化，请开启新对话');
  }
  async createWorktreeSession(device: string, cwd: string, reference: string, model: string | undefined, permission = 'manual') {
    if (!await this.canCreateWorktree(device) || !kimiPermissions(await this.schema(device)).some(x => x.id === permission))
      throw Error('当前 Kimi 不支持独立 worktree 或所选运行权限');
    const url = (id: string) => this.path(device, '/api/v1/sessions/' + encodeURIComponent(id));
    const { branch } = await this.request(url(reference) + '/fs:git_status', { root: cwd, include_pull_request: false });
    return this.checkout(device, cwd, model, branch, reference, undefined, permission);
  }
  private async checkout(device: string, cwd: string, model: string | undefined, branch: string, reference?: string, workspaceId?: string, permission = 'manual') {
    const url = (id: string) => this.path(device, '/api/v1/sessions/' + encodeURIComponent(id));
    if (typeof branch !== 'string' || !branch || branch === 'HEAD') throw Error('请先选择有本地分支的工作区');
    const created = await this.request(this.path(device, '/api/v1/sessions'), {
      ...(workspaceId ? {workspace_id: workspaceId} : {workspace_root: cwd}), metadata: { cwd }, agent_config: { model, permission_mode: permission },
      worktree: { source_branch: branch, include_local_changes: false, use_remote: false },
    });
    if (!created?.id || created.id === reference) throw Error('Kimi 没有创建新会话');
    const deadline = Date.now() + 70000;
    let current = created;
    while (current.worktree?.setup?.status === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1200));
      current = await this.request(url(created.id));
    }
    const path = current.cwd || current.metadata?.cwd;
    if ((workspaceId && current.workspace_id !== workspaceId) || current.id !== created.id || current.worktree?.setup?.status !== 'ready' || !path?.startsWith('/') ||
        path === cwd || (current.worktree.path !== path && !await this.matchesTree(device, current.worktree, path)) || current.worktree.missing)
      throw Error('Kimi 未确认新的 worktree，未发送任务');
    return current as Session;
  }
  async createSession(device: string, cwd: string, options?: import('./agent').CreateOptions) {
    const config: { model?: string; permission_mode?: string } = {};
    if (options?.model) config.model = options.model;
    if (options?.permission && kimiProfile(await this.schema(device), '/api/v1/sessions')
      .permission_mode?.enum?.includes(options.permission)) config.permission_mode = options.permission;
    const ws = (options?.workspaceRoots || options?.workspaceName) && await this.workspace(device, cwd,
      options.workspaceRoots?.slice(1) || [], options.workspaceName && workspaceName(options.workspaceName), options.workspaceId);
    const session = await this.request(this.path(device, '/api/v1/sessions'), {
      ...(ws && {workspace_id:ws}), metadata: { cwd, ...(options?.sharedSession && {agento_shared:true}) }, ...(Object.keys(config).length && { agent_config: config }),
    });
    if (ws && (session.workspace_id !== ws || (session.cwd || session.metadata?.cwd) !== cwd))
      throw Error('Kimi 未确认多项目工作区，未发送消息');
    return session as Session;
  }
  private async promptContent(device: string, text: string, options?: SendOptions) {
    const files = options?.attachments || [];
    // Hosts which advertise file inputs own and retain the bytes. Attach the
    // returned ID to this prompt, including images, in the original order.
    const api = files.length ? await this.schemas.get(device)?.catch(() => undefined) : undefined;
    const uploadFiles = !api?.paths || !!api.paths['/api/v1/files']?.post;
    const content: any[] = [{ type: 'text', text: text + (uploadFiles ? '' : textAttachments(options)) + mediaSuffix(options) }];
    for (const a of files) {
      const image = a.mime.startsWith('image/');
      if (!uploadFiles) {
        if (image) content.push({type:'image',name:a.name,source:{kind:'base64',media_type:a.mime,data:a.data}});
        else if (a.text == null) throw Error('此 Kimi 主机不支持文件上传');
        continue;
      }
      const upload = await this.request(this.path(device, '/api/v1/files'), undefined,
        { name: a.name, data: fileBytes(a), boundary: 'agentconnect-' + this.io.uuid(), mime: image ? a.mime : 'application/octet-stream' });
      if (!upload?.id || upload.size !== a.size) throw Error('Kimi 附件上传不完整');
      content.push(image
        ? { type:'image', name:a.name, source:{kind:'file',file_id:upload.id} }
        : { type:'file', file_id:upload.id, name:a.name, media_type:upload.media_type || a.mime, size:a.size });
    }
    return content;
  }
  async send(device: string, session: string, text: string, promptId: string, options?: SendOptions & {disabledTools?:string[]}) {
    const content = await this.promptContent(device, text, options);
    let config = profileChange(options || {});
    if (Object.keys(config).length) {
      const api = await this.schema(device);
      const profile = kimiProfile(api);
      if (options?.permission && !kimiPermissions(api).some(p => p.id === options.permission))
        throw Error('当前 Kimi 版本未提供所选权限');
      // KAP 2.9 moved these settings to the session profile. Older hosts
      // may only accept permission_mode on the individual prompt.
      if (Object.keys(profile).length) {
        const permission = profile.permission_mode ? options?.permission : undefined;
        const update = { ...options, permission };
        if (Object.keys(profileChange(update)).length) {
          const agent = await this.native(device, session, '', { op: 'configure', options: update });
          if (permission && agent?.permission_mode && agent.permission_mode !== permission)
            throw Error('Kimi 未应用所选权限，消息尚未发送');
        }
        config = !permission && options?.permission ? { permission_mode: options.permission } : {};
      } else if (options?.swarm != null || options?.tower != null ||
        ((options?.plan != null || options?.goal) && /^2\.(9|\d{2,})\./.test(api.info?.version || ''))) throw Error('当前 Kimi 版本未提供所选模式');
    }
    if(options?.disabledTools?.length && (await this.schema(device).catch(()=>null))?.components?.schemas?.PostSessionsPromptsRequest?.properties?.disabled_tools)
      Object.assign(config,{disabled_tools:options.disabledTools});
    return this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/prompts`), { content, prompt_id: promptId, ...(options?.skill ? { skills: [{ name: options.skill.name, path: options.skill.path }] } : {}), ...config, ...(options?.model ? { model: options.model } : {}), ...(options?.effort ? { thinking: options.effort } : {}) });
  }
  async quota(device: string) {
    return readAccountQuota(this.request(this.path(device, '/api/v1/oauth/usage')).then(kimiQuota),
      this.request(this.path(device, '/api/v1/oauth/userinfo')).then(kimiQuotaAccount));
  }
  async probeUsage(device: string) {
    // Probe the documented accounting endpoint, never enumerate sessions to
    // manufacture a device-wide total. This endpoint currently reports limits.
    await this.quota(device);
    return { state: 'events', detail: '已探测：额度接口可读；未提供设备级 Token 汇总' };
  }
  private modelMetadata = new Map<string, { model?: string; expires: number }>();
  private modelMetadataPending = new Map<string, Promise<string | undefined>>();
  async sessionModel(device: string, session: string): Promise<string | undefined> {
    const key = JSON.stringify([device, session]), cached = this.modelMetadata.get(key);
    if (cached && cached.expires > Date.now()) return cached.model;
    if (this.modelMetadataPending.has(key)) return this.modelMetadataPending.get(key)!;
    const generation = this.authGeneration;
    const task = (async () => {
      const api = await this.schema(device), route = api.paths?.['/api/v1/sessions/{session_id}/profile']?.post;
      let body = route?.requestBody?.content?.['application/json']?.schema;
      if (body?.$ref) body = api.components?.schemas?.[body.$ref.split('/').pop()];
      if (!body || (body.required || []).length) throw new Error('此 Kimi 版本未提供兼容的会话模型元数据查询');
      // Verified host semantics: an EMPTY profile body only reads session/agent
      // state. Never include agent_config/title/metadata, subscribe, or list turns.
      const value = await this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/profile`), {});
      if (generation !== this.authGeneration) throw new Error('登录状态已改变');
      if (value?.session?.id !== session) throw new Error('Kimi 会话模型元数据不匹配');
      const raw = value?.agent?.model;
      const model = typeof raw === 'string' && raw.trim() && raw.length <= 500 ? raw.trim() : undefined;
      if (this.modelMetadata.size >= 5000) this.modelMetadata.delete(this.modelMetadata.keys().next().value!);
      this.modelMetadata.set(key, { model, expires: Date.now() + (model ? 300000 : 30000) });
      return model;
    })().finally(() => { if (this.modelMetadataPending.get(key) === task) this.modelMetadataPending.delete(key); });
    this.modelMetadataPending.set(key, task); return task;
  }
  async directory(device: string, cwd: string, path: string) {
    if (cwd === '/' || (path !== cwd && !path.startsWith(cwd + '/')) || path.split('/').includes('..')) throw Error('文件不在项目内');
    const result = await this.request(this.path(device, '/api/v1/workspace/fs:list'), {
      workspace: cwd, path: path.slice(cwd.length + 1) || '.', depth: 1,
      show_hidden: true, follow_gitignore: false, limit: 1000,
    });
    return { entries: result.items.map((e: any) => ({
      name: e.name, type: e.kind === 'symlink' ? 'other' : e.kind, size: e.size,
    })), truncated: !!result.truncated };
  }
  async readAttachment(device: string, id: string, session?: string) {
    if (!/^f_[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('无效的 Kimi 附件');
    if (session) {
      const api = await this.schema(device).catch(() => undefined);
      if (api?.paths?.['/api/v1/sessions/{session_id}/media/{file_id}']?.get)
        return this.download(REMOTE + this.path(device, '/api/v1/sessions/' + encodeURIComponent(session) + '/media/' + id));
    }
    return this.download(REMOTE + this.path(device, '/api/v1/files/' + id));
  }
  async readFile(device: string, session: string, path: string, cwd: string) {
    if (!cwd.startsWith('/') || cwd === '/' || !path.startsWith('/') || path.split('/').includes('..')) throw Error('文件不在项目内');
    // The host resolves the path against the session's main and additional
    // directories, including final symlinks, and rejects anything outside.
    // Paths outside the main directory go as absolute paths, as Kimi Web does.
    const tail = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path;
    const url = REMOTE + this.path(device, '/api/v1/sessions/' + encodeURIComponent(session) + '/fs/' + tail.split('/').map(encodeURIComponent).join('/') + ':download?allow_external_symlinks=false');
    return this.download(url);
  }
  private async download(url: string) {
    if (!this.io.binary) throw new Error('当前平台尚未启用文件预览');
    const local = await this.io.local?.();
    const run = async (refresh = false) => this.io.binary!(local ? local.origin + url.slice(REMOTE.length) : url, { Authorization: `Bearer ${local?.token ?? await this.token(refresh)}` });
    let response = await run(); if (response.status === 401) response = await run(true);
    if (response.status !== 200) throw new Error(`Kimi 工件读取失败（HTTP ${response.status}）${response.errorMessage ? '：' + response.errorMessage : ''}`);
    return checkedArtifact(response);
  }
  async native(device: string, session: string, _cwd: string, action: NativeRequest) {
    return kimiNative(await this.schema(device), (path, data) => this.request(this.path(device, path), data), session, action);
  }
  async goal(device:string, session:string, objective?:string) {
    return this.native(device,session,'',objective ? { op:'configure',options:{goal:objective} } : {op:'clearGoal'});
  }
  async capabilities(device: string, session: string): Promise<AgentCapabilities> {
    const [skills, models, schema] = await Promise.allSettled([this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/skills`)), this.listModels(device), this.schema(device)]);
    const api = schema.status === 'fulfilled' ? schema.value : {}, body = api.paths?.['/api/v1/sessions/{session_id}/prompts']?.post?.requestBody?.content?.['application/json']?.schema;
    const prompt = body?.$ref ? api.components?.schemas?.[body.$ref.split('/').pop()]?.properties : body?.properties;
    const profile = kimiProfile(api), actions = kimiActions(api);
    const config = Object.keys(profile).length || /^2\.(9|\d{2,})\./.test(api.info?.version || '') ? profile : prompt;
    return { nativeActions:actions, nativeQueue:actions.includes('queue'), goalControl:!!profile.goal_control, swarm:!!profile.swarm_mode, tower:!!profile.tower_mode, permissions: kimiPermissions(api), images: true, binaryFiles: !!api.paths?.['/api/v1/files']?.post, files: true, plan: !!config?.plan_mode, goal: !!config?.goal_objective, steer: !!api.paths?.['/api/v1/sessions/{session_id}/steer']?.post, rollback: kimiSessionActions(api).has('undo'), compact: kimiSessionActions(api).has('compact'), workspaceFiles: !!api.paths?.['/api/v1/workspace/fs:list']?.post, workspaceDiff: kimiFsActions(api), modes: [], skills: skills.status === 'fulfilled' ? (skills.value.skills || []) : [], models: models.status === 'fulfilled' ? models.value : [] };
  }
  /** Host-wide defaults (`/api/v1/config`) that a new conversation starts with. */
  private async hostDefaults(device: string, schema: any): Promise<ActiveSettings> {
    if (!schema?.paths?.['/api/v1/config']?.get) return {};
    try {
      const config = await this.request(this.path(device, '/api/v1/config'));
      const thinking = config?.thinking, effort = thinking?.enabled === false ? 'off' : typeof thinking?.effort === 'string' ? thinking.effort : undefined;
      return { ...(typeof config?.default_model === 'string' ? { model: config.default_model } : {}), ...(effort ? { effort } : {}), ...(typeof config?.default_permission_mode === 'string' ? { permission: config.default_permission_mode } : {}) };
    } catch { return {}; }
  }
  // Device-wide. A draft, a background warmup and an open conversation can
  // share this request without waiting for skills, permissions or OpenAPI.
  private catalogs = new Map<string, { value: Promise<ModelOption[]>; until: number; models?: ModelOption[] }>();
  cachedModels(device: string) { return this.catalogs.get(device)?.models; }
  listModels(device: string) {
    const known = this.catalogs.get(device);
    if (known && known.until > Date.now()) return known.value;
    const value = this.request(this.path(device, '/api/v1/models')).then(page => kimiModels(page?.items));
    this.catalogs.set(device, { value, until: Date.now() + 60000 });
    const discard = () => { if (this.catalogs.get(device)?.value === value) this.catalogs.delete(device); };
    void value.then(rows => {
      const current = this.catalogs.get(device);
      if (!rows.length) discard();
      else if (current?.value === value) current.models = rows;
    }, discard);
    return value;
  }
  private management = new Map<string, Promise<DeviceOptions>>();
  deviceOptions(device: string, refresh = false): Promise<DeviceOptions> {
    if (refresh) { this.schemas.delete(device); this.management.delete(device); this.catalogs.delete(device); }
    const pending = this.management.get(device);
    if (pending) return pending;
    const schemaTask = this.schema(device);
    const task = (async (): Promise<DeviceOptions> => {
      const [models, schema, defaults] = await Promise.all([
        this.listModels(device).catch(() => []), schemaTask, schemaTask.then(api => this.hostDefaults(device, api)),
      ]);
      const paths = schema.paths || {}, actions: SessionAction[] = [];
      const supported = kimiSessionActions(schema);
      for (const action of ['archive', 'delete', 'fork'] as const) if (supported.has(action)) actions.push(action);
      if (paths['/api/v1/sessions/{session_id}/profile']?.post) actions.push('rename');
      const multiProject = await this.multiProject(device);
      return { actions, multiProject, namedWorkspaces: multiProject && !!paths['/api/v1/workspaces']?.get, permissions:kimiPermissions(schema), models, defaults, workspace: !!paths['/api/v1/fs:mkdir']?.post, dispatch: false, ...(!models.length && { note: '模型列表暂时不可用，会话管理仍可使用' }) };
    })().finally(() => { if (this.management.get(device) === task) this.management.delete(device); });
    this.management.set(device, task);
    return task;
  }
  async lastCompletedTurn(device: string, session: string): Promise<string> {
    const page = await this.request<{ turns: Turn[] }>(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/agents/main/turns?page_size=12`));
    const turn = [...(page.turns || [])].sort((a,b) => b.ordinal - a.ordinal)
      .find(t => t.kind !== 'system' && t.status === 'ended');
    if (!turn) throw Error('还没有已结束的轮次可以分叉');
    if (!Number.isSafeInteger(turn.turn_number) || turn.turn_number < 0)
      throw Error('当前 Kimi 未提供轮次编号，请在任务结束后分叉完整会话');
    return String(turn.turn_number);
  }
  async sessionAction(device: string, session: string, action: SessionAction, value?: string) {
    const schema = await this.schema(device);
    const supported = action === 'rename' ? schema.paths?.['/api/v1/sessions/{session_id}/profile']?.post
      : kimiSessionActions(schema).has(action);
    if (!supported) throw new Error('当前 Kimi 主机没有提供此会话操作');
    let body: Record<string, unknown> = action === 'rename' ? { title: value } : {};
    if (action === 'fork' && value !== undefined) {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('无效的 Kimi 分叉轮次');
      const input = schema.paths?.['/api/v1/sessions/{session_id}:fork']?.post?.requestBody?.content?.['application/json']?.schema;
      const props = input?.$ref ? schema.components?.schemas?.[input.$ref.split('/').pop()]?.properties : input?.properties;
      if (!props?.turn_index) throw Error('当前 Kimi 版本只支持完整分叉，请在任务结束后从会话菜单操作');
      body = { turn_index: Number(value) };
    }
    const path = '/api/v1/sessions/' + encodeURIComponent(session) + (action === 'rename' ? '/profile' : ':' + action);
    const result = await this.request(this.path(device, path), body);
    if (action === 'fork') return result.session || result;
  }
  async projectFolders(device: string, path?: string) {
    const query = path === undefined ? '' : '?path=' + encodeURIComponent(projectPath(path));
    const list = await this.request(this.path(device, '/api/v1/fs:browse' + query));
    return projectFolders(list.path, list.entries.filter((e: any) => e.is_dir === true && !e.is_symlink).map((e: any) => e.name));
  }
  async createWorkspace(device: string, path: string) {
    await this.request(this.path(device, '/api/v1/fs:mkdir'), { path });
    await this.request(this.path(device, '/api/v1/workspaces'), { root: path, idempotency_key: this.io.uuid() });
  }
  // Kimi Code Server cancels the active turn with `:cancel`; older hosts that
  // still advertise `:abort` keep working. The schema decides, not a guess.
  async abort(device: string, session: string) {
    const paths = (await this.schema(device).catch(() => ({})))?.paths || {};
    const route = paths['/api/v1/sessions/{session_id}:cancel']?.post || !paths['/api/v1/sessions/{session_id}:abort']?.post ? ':cancel' : ':abort';
    return this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}${route}`), route === ':cancel' ? { include_background: true } : {});
  }
  /** Injects text into the running turn at the host's next safe point (`/steer`). Never retried. */
  async steer(device: string, session: string, text: string, messageId: string, options?: SendOptions) {
    return this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/steer`), { prompt_id: messageId, content: await this.promptContent(device, text, options) });
  }
  /**
   * Removes the last `turns` user turns from the history with `:undo` (files stay
   * as they are). The host undoes a turn and every turn after it, so this picks
   * the earliest of the last `turns` turns that opened with user input.
   */
  async rollback(device: string, session: string, turns: number) {
    if (!Number.isInteger(turns) || turns < 1 || turns > 50) throw new Error('回退轮数无效');
    if (!kimiSessionActions(await this.schema(device)).has('undo')) throw new Error('当前 Kimi 主机没有提供回退');
    const page = await this.request<{ turns: Turn[] }>(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/agents/main/turns?page_size=100`));
    const history = [...(page?.turns || [])].sort((a, b) => a.ordinal - b.ordinal);
    if (history.some(t => t.status === 'running')) throw new Error('请先停止当前任务');
    const undoable = history.filter(t => {
      const opener = t.items?.[0];
      return t.kind !== 'system' && opener?.type === 'user_message' && opener.placement !== 'steer' && (!opener.origin || ['user', 'skill', 'plugin_command'].includes(opener.origin.kind));
    });
    const target = undoable[undoable.length - turns];
    if (!target) throw new Error('没有可回退的用户轮次');
    return this.undo(device, session, target.turn_id);
  }
  async revert(device: string, session: string, beforeTurnId: string, expectedTail: string) {
    if (!beforeTurnId || !expectedTail || !kimiSessionActions(await this.schema(device)).has('undo'))
      throw Error('当前 Kimi 主机没有提供回退');
    const path = `/api/v1/sessions/${encodeURIComponent(session)}/agents/main/turns?page_size=1`;
    const page = await this.request<{ turns: Turn[] }>(this.path(device, path));
    const last = page?.turns?.[0];
    if (last?.turn_id !== expectedTail) throw Error('对话已变化，请重新选择撤回位置');
    if (last.status === 'running') throw Error('请先停止当前任务');
    await this.undo(device, session, beforeTurnId);
  }
  private async undo(device: string, session: string, turnId: string) {
    try { return await this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}:undo`), { turn_id: turnId, agent_id: 'main' }); }
    catch (error) { throw kimiActionError(error); }
  }
  /** Starts a manual context compaction; progress arrives as `agent.compacting` and a system turn. */
  async compact(device: string, session: string, instruction?: string) {
    if (!kimiSessionActions(await this.schema(device)).has('compact')) throw new Error('当前 Kimi 主机没有提供上下文压缩');
    try { return await this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}:compact`), instruction?.trim() ? { instruction: instruction.trim() } : {}); }
    catch (error) { throw kimiActionError(error); }
  }
  /**
   * Uncommitted changes of the session's project against HEAD: `fs:git_status`
   * lists changed paths, then `fs:diff` reads each file (at most 60, 4 at a time,
   * so one refresh stays well under the relay's per-minute request budget).
   */
  async workspaceDiff(device: string, cwd: string, session?: string, forge = false) {
    if (!session) throw new Error('该对话没有可用的 Kimi 会话');
    if (!kimiFsActions(await this.schema(device))) throw new Error('当前 Kimi 主机没有提供工作区改动');
    const fs = (action: string, body: unknown) => this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/fs:${action}`), body).catch(error => { throw kimiActionError(error); });
    const status = await fs('git_status', { root: cwd, include_pull_request: forge });
    if (!status?.entries || typeof status.entries !== 'object' || Array.isArray(status.entries))
      throw Error('当前 Kimi 主机未返回 Git 工作区状态');
    const changed = Object.entries(status.entries as Record<string, string>).filter(([, state]) => !['clean', 'ignored'].includes(state)).map(([path]) => path).sort();
    const paths = changed.slice(0, 60), incomplete: string[] = [];
    const diffs: string[] = new Array(paths.length).fill('');
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, paths.length) }, async () => {
      while (next < paths.length) {
        const index = next++;
        const value = await fs('diff', { root: cwd, path: paths[index] }).catch(() => undefined);
        if (typeof value?.diff !== 'string' || !value.diff.trim() || value.truncated) incomplete.push(paths[index]);
        diffs[index] = typeof value?.diff === 'string' ? value.diff.replace(/\n?$/, '\n') : '';
      }
    }));
    return { ...(forge && { pullRequest: status?.pullRequest?.url ?? status?.pull_request?.url, remote: status?.remoteUrl ?? status?.originUrl, untracked: paths.filter(path => status?.entries?.[path] === 'untracked') }), sha: 'HEAD', diff: diffs.join(''), branch: typeof status?.branch === 'string' ? status.branch : undefined, ahead: status?.ahead, behind: status?.behind, changedCount: changed.length, incomplete: incomplete.sort() };
  }
  async checkMcp(device: string, server: KimiServer, op: 'test' | 'install' | 'remove', verify: () => Promise<void>) {
    const paths = (await this.schema(device)).paths;
    const route = '/api/v1/mcp/servers';
    if (!paths[route]?.get || !paths[route + ':test']?.post || !paths[route]?.post ||
        !paths[route + '/{name}']?.delete || !paths['/api/v1/tools']?.get)
      throw Error('这台 Kimi 主机未提供完整的 MCP 配置和检测接口');
    const list = () => this.request(this.path(device, route));
    const owned = (rows: any[]) => {
      if (!Array.isArray(rows)) throw Error('无法核对 Kimi MCP 配置');
      const same = rows.filter(s => s.name === kimiServer);
      if (!same.length) return false;
      const s = same[0];
      if (same.length !== 1 || s.source !== 'global' || !s.mutable || s.config?.transport !== 'http' ||
          s.config.url !== server.url || s.config.headers?.Authorization !== server.headers.Authorization)
        throw Error('已有其他同名 MCP 服务，请在 Kimi 中检查。未改动配置');
      if (op !== 'remove' && s.config.enabled === false) throw Error('请先在 Kimi 启用 agent-connect');
      return true;
    };
    const installed = owned(await list());
    if (op === 'remove') {
      if (installed) await this.request(this.path(device, route + '/' + kimiServer), undefined, undefined, 'DELETE');
      if (owned(await list())) throw Error('主机仍保留此服务');
      return;
    }
    if (!installed && op === 'test') return false;
    const result = await this.request(this.path(device, route + ':test'), installed ? { name: kimiServer } : { server })
      .catch(() => { throw Error('Kimi MCP 连接检测失败'); });
    if (result?.success !== true) throw Error('Kimi 连不到这台 Mac 的 MCP。跨机器时请先建立 SSH 反向转发');
    await verify();
    if (op === 'install' && !installed) {
      await this.request(this.path(device, route), server).catch(() => { throw Error('无法写入 Kimi MCP 配置'); });
      if (!owned(await list())) throw Error('未能确认主机已保存 MCP');
    }
    return installed;
  }
  async hasDispatchTool(device: string, session: string) {
    const { tools } = await this.request(this.path(device, '/api/v1/tools?session_id=' + encodeURIComponent(session)));
    return Array.isArray(tools) && tools.some(t => t.source === 'mcp' && t.active === true &&
      t.mcp_server_id === kimiServer && t.name === kimiTool);
  }
  /** Configured MCP servers with their login state and how many tools this session loaded from each. */
  async mcpStatus(device: string, session: string) {
    const [servers, auth, tools] = await Promise.allSettled([this.request(this.path(device, '/api/v1/mcp/servers')), this.request(this.path(device, '/api/v1/mcp/auth-statuses')), this.request(this.path(device, `/api/v1/tools?session_id=${encodeURIComponent(session)}`))]);
    if (servers.status === 'rejected') throw servers.reason;
    return kimiMcpRows(servers.value, auth.status === 'fulfilled' ? auth.value : [], tools.status === 'fulfilled' ? tools.value?.tools : undefined);
  }
  async childHistory(device: string, session: string, child: string, cursor?: number) {
    const page = await this.request<{turns: Turn[]; has_more: boolean}>(this.path(device,
      '/api/v1/sessions/' + encodeURIComponent(session) + '/agents/' + encodeURIComponent(child) + '/turns?page_size=12' +
      (Number.isSafeInteger(cursor) ? '&before_ordinal=' + cursor : '')));
    return { turns:page.turns, cursor: page.has_more ? page.turns[0]?.ordinal : undefined };
  }
  private taskPorts = new Map<string, KimiTaskPort>();
  taskCommand(device:string, session:string, task:Frame, action:'watch'|'stop'|'background') {
    const port = this.taskPorts.get(JSON.stringify([device,session]));
    if (!port) throw Error('任务连接正在恢复，请稍后重试');
    return port.run(task,action);
  }
  answer(device: string, session: string, interaction: string, body: unknown) { return this.request(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/interactions/${encodeURIComponent(interaction)}`), kimiAnswer(body)); }
  older(device: string, session: string, agent: string, ordinal: number) { return this.request<{ turns: Turn[]; has_more: boolean }>(this.path(device, `/api/v1/sessions/${encodeURIComponent(session)}/agents/${encodeURIComponent(agent)}/turns?before_ordinal=${ordinal}&page_size=30`)); }
  watch(device: string, session: string | undefined, onFrame: (frame: Frame) => void, onStatus: (state: string) => void) {
    let stopped = false, socket: Socket | undefined, attempts = 0, timer: ReturnType<typeof setTimeout> | undefined, unpark: (() => void) | undefined, teardown: (() => void) | undefined;
    // Consecutive sockets that closed before opening; a rejected upgrade (for
    // example a token revoked server-side) otherwise retries the same token forever.
    let unopened = 0;
    // All watchers of a host share one gate; fatal auth errors stop retries.
    const later = (error?: unknown) => {
      clearTimeout(timer); if (stopped) return;
      const state = error === undefined ? this.gates.check(device) : this.gates.failure(device, error);
      if (state.fatal) { onStatus(state.fatal); unpark?.(); unpark = this.gates.park(device, () => { unpark = undefined; if (!stopped) void connect(); }); return; }
      attempts++; timer = setTimeout(connect, Math.max(state.wait, 250));
    };
    const connect = async () => {
      if (stopped) return;
      teardown?.(); teardown = undefined;
      const gate = this.gates.check(device);
      if (gate.fatal || gate.wait > 0) { later(); return; }
      onStatus(attempts ? '正在重连' : '正在连接');
      try {
        const refresh = unopened >= 2 && Date.now() - this.handshakeRefreshAt > 300000;
        if (refresh) this.handshakeRefreshAt = Date.now();
        const local = await this.io.local?.();
        const token = local?.token ?? await this.token(refresh); if (stopped) return;
        if (refresh) unopened = 0;
        const ws = socket = this.io.socket((local?.origin || REMOTE).replace(/^http/, 'ws') + this.path(device, '/api/v1/ws'), token);
        let lastFrame = Date.now(), lastSent = Date.now(), opened = false, closed = false, healthy = false; const born = Date.now();
        // Device pings can continue even when the initial session snapshot
        // never arrives. Give that subscription its own deadline.
        let waitingSince: number | undefined;
        let subscribeId = '', subscribeRetries = 0, subscribeTimer: ReturnType<typeof setTimeout> | undefined;
        // The host pings every 10 s and drops clients that send nothing for 20 s;
        // a client that hears nothing for 25 s should reconnect. Answer pings and
        // send a pong at least every 10 s ourselves.
        const watchdog = setInterval(() => {
          if (waitingSince !== undefined && Date.now() - waitingSince >= 30000) { drop(); return; }
          if (Date.now() - lastFrame > 25000) { this.io.trace?.('connection', { provider: 'kimi', device, phase: 'watchdog', silent: Date.now() - lastFrame }); drop(); return; }
          if (opened && Date.now() - lastSent >= 10000) transmit('{"type":"pong"}');
        }, 5000);
        const portKey = JSON.stringify([device,session]);
        const port = new KimiTaskPort(session || '', () => this.io.uuid(), data => transmit(data));
        const cleanup = () => {
          this.liveChats.delete(ws);
          if (this.taskPorts.get(portKey) === port) this.taskPorts.delete(portKey);
          port.close(); clearInterval(watchdog); clearTimeout(subscribeTimer);
        };
        teardown = () => { if (closed) return; closed = true; cleanup(); try { ws.close(); } catch { /* already closed */ } };
        // onerror and onclose can both fire for one socket; only the first counts.
        const reconnect = () => {
          if (closed) return; closed = true; cleanup();
          if (socket === ws) socket = undefined;
          unopened = opened ? 0 : unopened + 1;
          this.io.trace?.('connection', { provider: 'kimi', device, phase: opened ? 'closed' : 'refused', lived: Date.now() - born, silent: Date.now() - lastFrame, healthy });
          if (stopped) return;
          onStatus('连接中断，自动重连');
          later(new Error('Kimi 连接中断'));
        };
        const drop = () => { if (closed) return; try { ws.close(); } catch { /* reconnect anyway */ } reconnect(); };
        const transmit = (data: string) => { if (closed) return false; try { ws.send(data); lastSent = Date.now(); return true; } catch { drop(); return false; } };
        // Additional KAP subscriptions share the socket but never the main transcript.
        const children = new Set<string>();
        const followChild = (id?: string) => {
          if (!session || !id || id === 'main' || children.has(id) || children.size >= 16) return;
          children.add(id);
          transmit(JSON.stringify({ type: 'subscribe', session_id: session, agent_ids: [id], request_id: this.io.uuid() }));
        };
        const subscribe = () => { if (!session || closed || stopped) return; waitingSince = Date.now(); subscribeId = this.io.uuid(); transmit(JSON.stringify({ type: 'subscribe', session_id: session, request_id: subscribeId })); };
        // Proof the connection works, not just that it opened: a subscription
        // snapshot, or the first ping that arrives ~10 s after connecting.
        const proven = () => { if (healthy) return; healthy = true; attempts = 0; this.gates.success(device); };
        ws.onopen = () => {
          if (stopped || closed) { teardown?.(); return; }
          opened = true; unopened = 0; lastFrame = lastSent = Date.now();
          if (session) subscribe(); else onStatus('已连接');
        };
        ws.onmessage = event => {
          if (stopped || closed) return;
          lastFrame = Date.now();
          let frame: Frame;
          try { frame = JSON.parse(event.data); } catch { return; }
          if (!frame || typeof frame !== 'object') return;
          // Every Kimi socket also receives the device catalog. Only the
          // device watcher should see lifecycle events for other sessions.
          if (session && frame.type === 'session' && frame.session?.id !== session) return;
          if (frame.type === 'ping') { transmit('{"type":"pong"}'); proven(); return; }
          if (frame.type === 'pong') return;
          if (frame.type === 'task.output' || frame.type === 'response' && frame.request_id !== subscribeId) {
            port.receive(frame); return;
          }
          if (frame.type === 'response') {
            if (!session || frame.request_id !== subscribeId) return;
            subscribeId = '';
            if (frame.code === 0) { emit({ type: 'profile.reset', session_id: session }); this.taskPorts.set(portKey,port); subscribeRetries = 0; emit({ type: 'interaction', reset: true, session_id: session }); return; }
            waitingSince = undefined;
            const message = frame.msg || '订阅失败';
            // Permanent errors are reported once; others retry on this socket like the official client.
            if (permanentSubscribeCodes.has(frame.code)) { onStatus(frame.code === 40401 ? '会话不存在或已删除' : message); emit({ type: 'turns.failed', session_id: session, code: frame.code, msg: frame.code === 40401 ? '会话不存在或已删除' : message }); return; }
            onStatus(message);
            const delay = subscribeRetries >= 8 ? 30000 : Math.min(4000, 250 * 2 ** subscribeRetries);
            subscribeRetries++; clearTimeout(subscribeTimer); subscribeTimer = setTimeout(subscribe, delay);
            return;
          }
          if (session && frame.session_id && frame.session_id !== session) return;
          if (session && frame.agent_id && frame.agent_id !== 'main') {
            if (children.has(frame.agent_id) && ['todo','task','task.list','interaction'].includes(frame.type)) emit(frame);
            return;
          }
          if (session && (frame.type === 'task.list' || frame.type === 'task')) {
            for (const task of frame.type === 'task.list' ? frame.tasks || [] : [frame])
              if (task.status !== 'ended') followChild(task.child_agent_id);
          }
          if (frame.type === 'turns') {
            waitingSince = undefined;
            if (session) this.liveChats.set(ws, device);
            proven();
            onStatus('已连接');
          }
          emit(frame);
        };
        const emit = (frame: Frame) => { try { onFrame(frame); } catch { /* a consumer error must not drop the connection */ } };
        ws.onclose = reconnect;
        ws.onerror = drop;
      } catch (error) {
        if (stopped) return;
        onStatus(error instanceof Error ? error.message : '连接失败');
        later(error);
      }
    };
    void connect();
    return () => { stopped = true; clearTimeout(timer); unpark?.(); teardown?.(); teardown = undefined; socket = undefined; };
  }
}

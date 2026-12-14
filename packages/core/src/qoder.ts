import type { Device, Frame, Session, Turn } from './kimi';
import { noCapabilities, textAttachments, type AgentCapabilities, type ChatAgent, type CreateOptions, type DeviceOptions, type ModelOption, type SendOptions, type SessionAction } from './agent';
import { SDKSubagents } from './sdk-subagents';
import { readAccountQuota, qoderQuotaAccount, qoderQuota, type AgentQuota } from './quota';

/** Transport to the Qoder web API: same origin, cookies and headers as qoder.com/m. */
export type QoderIO = {
  request(method: string, path: string, body?: unknown, deviceId?: string): Promise<{ status: number; text: string }>;
  stream(path: string, deviceId: string | undefined, onEvent: (chunk: string) => void, onClose: (message: string) => void, onOpen: () => void): { close(): void };
  load(): Promise<any>; save(value: any): Promise<void>; uuid(): string; logout(): Promise<void>;
  canRegister?(): boolean;
};
type Raw = { event_id?: string; session_id?: string; sequence_num?: number; event_type?: string; source?: string; payload?: any; created_at?: string };
type State = {
  session: Session; fresh: boolean; loaded: boolean; loading?: Promise<void>; turns: Turn[]; running: boolean; reducer: QoderTranscript;
  events: Map<string, Raw>; listeners: Set<(f: Frame) => void>; status: Set<(s: string) => void>; requests: Map<string, any>; caps: AgentCapabilities;
  lastSeq: number; firstSeq?: number; hasMore: boolean; stream?: { close(): void }; timer?: ReturnType<typeof setTimeout>; carry: { buffer: string }; retries: number;
  localSessionID?: string;
  historyThrough?: number; historyTimer?: ReturnType<typeof setTimeout>; historyTask?: Promise<void>; historyDirty?: boolean; generation: number;
  wasRunning?: boolean; device?: string; model?: string; usageMessages: Set<string>;
};

const text = (content: any): string => typeof content === 'string' ? content : (Array.isArray(content) ? content : []).map((b: any) => b?.text ?? '').join('');
const iso = (value: any): string => { if (value == null) return ''; if (typeof value === 'number') return new Date(value > 1e12 ? value : value * 1000).toISOString(); return String(value); };
const runningStatus = (value: any): boolean => value && typeof value === 'object' ? [value.worker_status, value.session_status].some(runningStatus) : ['running', 'working', 'busy'].includes(String(value ?? '').toLowerCase());
const eventKey = (e: Raw) => typeof e.sequence_num === 'number' ? `seq:${e.sequence_num}` : e.event_id ? `id:${e.event_id}` : e.payload?.uuid ? `uuid:${e.payload.uuid}` : undefined;
const sortedEvents = (events: Iterable<Raw>) => [...events].sort((a, b) => (a.sequence_num ?? 0) - (b.sequence_num ?? 0));
const hasMessage = (e: Raw) => {
  const p = e.payload, content = p?.message?.content;
  if (p?.type === 'user') return !!text(content).trim();
  if (p?.type === 'assistant') return Array.isArray(content) && content.some(b => b?.text || b?.thinking || b?.type === 'tool_use');
  return p?.type === 'stream_event' && p.event?.type === 'content_block_delta';
};
const modelOptions = (value: any): ModelOption[] => (Array.isArray(value) ? value : []).map((m: any) => { const id = m?.model_id || m?.modelId || m?.id || m; return typeof id === 'string' && id ? { id, name: String(m?.display_name || m?.displayName || m?.name || id) } : undefined; }).filter((m: ModelOption | undefined): m is ModelOption => !!m);

/** Turns the session event log into transcript turns; the same reducer serves history and live frames. */
export class QoderTranscript {
  private children = new SDKSubagents();
  turns: Turn[] = []; interactions: any[] = []; lastSeq = 0; private message?: { id: string; slots: Map<number, number> };
  push(e: Raw) {
    if (typeof e.sequence_num === 'number') this.lastSeq = Math.max(this.lastSeq, e.sequence_num);
    const p = this.children.consume(e.payload || {}, this.turns, e.event_id);
    if (!p) return;
    const type = e.event_type || p.type;
    if (type === 'control_response' || p.type === 'control_response') {
      const id = p.response?.request_id || p.request_id;
      if (id) this.interactions = this.interactions.filter(i => i.id !== id);
      return;
    }
    if (type === 'user' || p.type === 'user') {
      const blocks = Array.isArray(p.message?.content) ? p.message.content : null;
      const results = (blocks || []).filter((b: any) => b?.type === 'tool_result');
      for (const r of results) for (const item of this.turns.flatMap(t => t.items)) if (item.item_id.endsWith(':' + r.tool_use_id) || item.item_id === r.tool_use_id) { item.output = text(r.content); item.status = r.is_error ? 'error' : 'ended'; }
      const body = text(p.message?.content);
      if (!results.length || body) {
        const id = p.uuid || e.event_id || `u${this.turns.length}`;
        if (this.turns.some(t => t.turn_id === id)) return;
        this.turns.push({ turn_id: id, ordinal: this.turns.length, status: 'running', items: [{ item_id: id + '/0', type: 'user_message', text: body }] });
      }
      return;
    }
    if (type === 'assistant' || p.type === 'assistant') {
      const id = p.uuid || p.message?.id || e.event_id || `a${this.turns.length}`;
      if (this.turns.some(t => t.turn_id === id)) return;
      const blocks = Array.isArray(p.message?.content) ? p.message.content : [];
      const items = blocks.map((b: any, i: number) => ({ item_id: `${id}:${b.id || i}`, type: b.type === 'tool_use' ? 'tool_call' : b.type === 'thinking' ? 'reasoning' : 'assistant_message', text: b.text || b.thinking || '', name: b.name || '工具', input_text: b.input ? JSON.stringify(b.input, null, 2) : '', status: 'ended' }));
      const ids = [p.uuid, p.message?.id, e.event_id].filter(Boolean).map(String);
      let turn = this.turns.find(t => ids.some(id => t.turn_id === 'run:' + id || t.items.some(item => item.item_id.startsWith(id + ':'))));
      if (!turn && this.turns[this.turns.length - 1]?.status === 'running') turn = this.turns[this.turns.length - 1];
      const status = blocks.some((b: any) => b.type === 'tool_use') ? 'running' : 'ended';
      if (turn) {
        if (items.length) {
          const previous = turn.items, preserved = previous.filter(item => !ids.some(id => item.item_id.startsWith(id + ':')));
          turn.items = [...preserved, ...items.map((item: any) => { const old = previous.find(candidate => candidate.item_id === item.item_id); return old?.output != null ? { ...item, output: old.output, status: old.status } : item; })];
        }
        turn.status = status; for (const item of turn.items) if (status === 'ended' && item.status === 'running') item.status = 'ended';
      } else if (items.length) this.turns.push({ turn_id: id, ordinal: this.turns.length, status, items });
      if (this.message && ids.includes(this.message.id)) this.message = undefined;
      return;
    }
    if (type === 'stream_event') {
      const ev = p.event; if (!ev) return;
      const id = String(p.uuid || ev.message?.id || e.event_id || 'message');
      if (ev.type === 'message_start') { this.message = { id, slots: new Map() }; return; }
      if (!this.message || this.message.id !== id) this.message = { id, slots: new Map() };
      let turn = this.turns[this.turns.length - 1];
      if (!turn || turn.status !== 'running' || (turn.turn_id.startsWith('run:') && turn.turn_id !== 'run:' + id)) { turn = { turn_id: 'run:' + id, ordinal: this.turns.length, status: 'running', items: [] }; this.turns.push(turn); }
      const index = ev.index ?? 0, slot = this.message.slots.get(index), item = slot == null ? undefined : turn.items[slot];
      if (ev.type === 'content_block_start') {
        const cb = ev.content_block || {};
        const fresh = cb.type === 'tool_use' ? { item_id: `${id}:${cb.id || index}`, type: 'tool_call', name: cb.name || '工具', input_text: cb.input && Object.keys(cb.input).length ? JSON.stringify(cb.input, null, 2) : '', status: 'running' }
          : cb.type === 'thinking' ? { item_id: `${id}:${index}`, type: 'reasoning', text: '' } : { item_id: `${id}:${index}`, type: 'assistant_message', text: '' };
        turn.items.push(fresh); this.message.slots.set(index, turn.items.length - 1); return;
      }
      if (ev.type === 'content_block_delta' && item) {
        const d = ev.delta || {};
        if (d.type === 'text_delta') item.text = (item.text || '') + (d.text || '');
        else if (d.type === 'thinking_delta') item.text = (item.text || '') + (d.thinking || '');
        else if (d.type === 'input_json_delta') item.input_text = (item.input_text || '') + (d.partial_json || '');
        return;
      }
      if (ev.type === 'message_delta' && ev.delta?.stop_reason && ev.delta.stop_reason !== 'tool_use') {
        turn.status = 'ended'; for (const it of turn.items) if (it.status === 'running') it.status = 'ended'; this.message = undefined;
      }
      return;
    }
    if (type === 'result' || (type === 'system' && p.subtype === 'desktop_turn_completed')) {
      const turn = this.turns[this.turns.length - 1]; if (turn?.status === 'running') { turn.status = 'ended'; for (const item of turn.items) if (item.status === 'running') item.status = 'ended'; }
      this.message = undefined; return;
    }
    if (type === 'control_request') {
      const r = p.request || p, id = p.request_id;
      if (!id || this.interactions.some(i => i.id === id)) return;
      const subtype = String(r.subtype || '');
      if (subtype !== 'can_use_tool' && !Array.isArray(r.questions)) return;
      const name = r.tool_name || r.toolName || r.name || '操作';
      this.interactions.push({ id, kind: Array.isArray(r.questions) ? 'question' : 'approval', request: { tool_name: name, action: (r.title || r.description || name) + '\n' + JSON.stringify(r.input ?? r.details ?? r, null, 2), questions: r.questions } });
    }
  }
  get running() { const last = this.turns[this.turns.length - 1]; return !!last && last.status === 'running'; }
}

class QoderRequestError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export class QoderClient implements ChatAgent {
  private states = new Map<string, State>();
  private deviceId: string | undefined;
  private deviceModels = new Map<string, ModelOption[]>();
  private quotaTask?: Promise<AgentQuota>;
  constructor(private io: QoderIO) {}
  get authorized() { return true; }
  private restoreInterrupted = false;
  get retryRestore() { return this.restoreInterrupted && !!this.deviceId && this.io.canRegister?.() === false; }
  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.io.request(method, path, body, this.deviceId);
    let parsed: any = null; try { parsed = r.text ? JSON.parse(r.text) : null; } catch { parsed = null; }
    const apiError = parsed && typeof parsed === 'object' && typeof parsed.errorCode === 'string' && typeof parsed.errorMessage === 'string';
    if (r.status < 200 || r.status >= 300 || apiError) {
      const message = parsed && (parsed.errorMessage || parsed.message || parsed.error);
      throw new QoderRequestError(message || (r.status === 401 || r.status === 403 ? 'Qoder 登录已失效，请重新连接' : `Qoder 请求失败（${r.status}）`), r.status);
    }
    return parsed;
  }
  /** Registers this Mac as a web device once; the id rides on every remote call. */
  async restore() {
    // An inaccessible keychain entry must never trigger a replacement registration.
    this.restoreInterrupted = false;
    const saved = await this.io.load();
    this.deviceId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saved?.deviceId || '') ? saved.deviceId : undefined;
    if (!this.deviceId && this.io.canRegister?.() === false) return false;
    const me = await this.call('GET', '/api/v1/me').catch(error => {
      if (error instanceof QoderRequestError && [401, 403].includes(error.status)) return null;
      this.restoreInterrupted = !(error instanceof QoderRequestError) || error.status === 0 || error.status >= 500;
      throw error;
    });
    if (!me || typeof me !== 'object') return false;
    if (!this.deviceId) {
      const created = await this.call('POST', '/api/v1/mobile/devices', { platform: 'web', device_name: 'Agent Connect' });
      const id = String(created?.mobile_device_id || '').trim(); if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Qoder 设备注册失败');
      await this.io.save({ deviceId: id }); this.deviceId = id;
    }
    return true;
  }
  async devices() {
    const [environments, legacy] = await Promise.all([this.call('GET', '/api/v1/remote/environments?offset=0&limit=100'), this.call('GET', '/api/v1/remote/qoder/remote-control/legacy-devices').catch(() => ({ data: [] }))]);
    const rows = new Map<string, Device>();
    for (const e of [...(environments?.data || []), ...(legacy?.data || [])]) {
      const id = String(e.environment_id || e.id || '').trim(); if (!id || rows.has(id)) continue;
      const raw = String(e.connection_status || e.status || '').toLowerCase();
      const name = String(e.name || e.display_name || id);
      let alias = name;
      if (e.type === 'cloud') {
        const label = e.is_default === true ? 'Qoder 云端（默认）' : 'Qoder 云端';
        alias = e.is_default === true && name.trim().toLowerCase() === 'default' ? label : label + ' · ' + name;
      }
      rows.set(id, { device_id: id, alias, status: ['connected', 'idle', 'online', 'ready'].includes(raw) ? 'online' : 'offline' });
    }
    return { devices: [...rows.values()] };
  }
  private row(value: any): Session {
    const ctx = value.session_context || {}, meta = value.external_metadata || {}, title = String(value.title || '').trim();
    return { id: value.session_id, title: title && !/^qodercli:/i.test(title) ? title : 'Qoder 对话', cwd: ctx.cwd || ctx.project_name || '', last_prompt: '', updated_at: iso(value.last_end_turn_at ?? value.updated_at ?? value.created_at) || new Date().toISOString(), activity: runningStatus(value) ? 'turn' : value.session_status, pending_interaction: meta.pending_action || meta.pendingAction || value.pending_action || value.pendingAction ? 'approval' : undefined, unread: typeof value.unread === 'boolean' ? value.unread : undefined };
  }
  private add(session: Session, fresh = false): State {
    let s = this.states.get(session.id);
    if (!s) {
      const caps = { ...noCapabilities(), images: true, files: true };
      s = { session, fresh, loaded: fresh, turns: [], running: false, reducer: new QoderTranscript(), events: new Map(), listeners: new Set(), status: new Set(), requests: new Map(), caps, lastSeq: 0, hasMore: false, carry: { buffer: '' }, retries: 0, generation: 0, usageMessages: new Set() };
      this.states.set(session.id, s);
    } else if (!fresh) s.session = session;
    return s;
  }
  private state(id: string) { const s = this.states.get(id); if (!s) throw new Error('Qoder 会话不存在，请刷新'); return s; }
  archivePage(device: string, cursor?: string) { return this.sessions(device, cursor, true); }
  async sessions(device: string, cursor?: string, archived = false) {
    const at = Number(cursor) || 0;
    const query = new URLSearchParams({
      ...(archived ? { status: 'archived' } : { exclude_status: 'archived', pinned: 'false' }), sort_by: 'last_end_turn_at', offset: String(at), limit: '50',
      ...(device ? { environment_id: device } : {}),
    });
    const r = await this.call('GET', `/api/v1/remote/sessions?${query}`);
    const page: any[] = Array.isArray(r) ? r : (r?.data || []);
    const list = page.filter(x => !x.employee_id && (!device || x.environment_id === device) &&
      archived === (x.status === 'archived' || x.session_status === 'archived'));
    const items = list.map(x => this.row(x)); if (!archived) for (const row of items) this.add(row);
    const models = list.flatMap(x => modelOptions(x.external_metadata?.available_models ?? x.external_metadata?.availableModels));
    if (!archived && models.length) this.deviceModels.set(device, [...new Map(models.map(m => [m.id, m])).values()]);
    const hasMore = r?.has_more === true && page.length > 0;
    return { items, has_more: hasMore, next_page_token: hasMore ? String(at + page.length) : undefined };
  }
  async deviceOptions(device: string): Promise<DeviceOptions> { return { actions: ['archive', 'rename', 'delete'], models: this.deviceModels.get(device) || [], workspace: true, dispatch: false }; }
  async sessionAction(_device: string, id: string, action: SessionAction, value?: string) {
    const s = this.state(id); if (s.running && action !== 'rename') throw new Error('请先停止当前任务，再管理此会话');
    if (action === 'archive') await this.call('POST', `/api/v1/remote/sessions/${encodeURIComponent(id)}/archive`);
    else if (action === 'delete') await this.call('DELETE', `/api/v1/remote/sessions/${encodeURIComponent(id)}`);
    else if (action === 'rename') { if (!value?.trim()) return; await this.call('PATCH', `/api/v1/remote/sessions/${encodeURIComponent(id)}`, { title: value.trim().slice(0, 180) }); s.session.title = value.trim().slice(0, 180); return s.session; }
    else throw new Error('Qoder 未提供此会话操作');
    if (action !== 'archive') { this.close(s); this.states.delete(id); }
  }
  async setRead(_device: string, id: string, read: boolean) {
    const s = this.state(id); let lastSeq = s.lastSeq;
    if (read && !lastSeq) { const r = await this.call('GET', `/api/v1/remote/sessions/${encodeURIComponent(id)}/events?order=desc&limit=1`); lastSeq = r?.data?.[0]?.sequence_num || 0; }
    await this.call('POST', `/api/v1/remote/sessions/${encodeURIComponent(id)}/${read ? 'read' : 'unread'}`, read ? { last_seq: lastSeq } : undefined); return true;
  }
  async createSession(device: string, cwd: string, options?: CreateOptions) {
    const s = this.add({ id: 'draft:' + this.io.uuid(), title: '新对话', cwd, updated_at: new Date().toISOString() }, true);
    s.device = device; s.model = options?.model; return s.session;
  }
  private emit(s: State, frame: Frame) { for (const f of s.listeners) f({ session_id: s.session.id, agent_id: 'main', ...frame }); }
  private snapshot(s: State) { this.emit(s, { type: 'turns', turns: s.turns, has_more: s.hasMore }); }
  private publishInteractions(s: State) { for (const i of s.requests.values()) this.emit(s, { type: 'interaction', status: 'pending', kind: i.kind, interaction_id: i.id, request: i.request }); }
  private async control(s: State, request: any) {
    const id = this.io.uuid();
    await this.call('POST', `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}/events`, { events: [{ event_type: 'control_request', payload: { type: 'control_request', request_id: id, uuid: `control-request:${id}`, request } }] });
    return id;
  }
  private rebuild(s: State) {
    const reducer = new QoderTranscript(); for (const e of sortedEvents(s.events.values())) reducer.push(e);
    s.reducer = reducer; s.turns = reducer.turns; s.requests = new Map(reducer.interactions.map(i => [i.id, i]));
    s.lastSeq = Math.max(s.lastSeq, reducer.lastSeq);
  }
  // Desktop history is backfilled over REST. The stream can skip those rows and
  // deliver only a history_sync notification with a much higher sequence.
  private async readHistory(s: State, before?: number) {
    const generation = s.generation, incoming = new Map<string, Raw>();
    const hadHistory = s.turns.some(t => t.items.length), through = before == null && hadHistory ? s.historyThrough : undefined;
    let cursor = before, hasMore = false, highest: number | undefined;
    for (;;) {
      const query = 'order=desc&limit=200' + (cursor == null ? '' : '&after_sequence_num=' + cursor);
      const r = await this.call('GET', `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}/events?${query}`);
      if (generation !== s.generation) return;
      if (!Array.isArray(r?.data)) throw new Error('Qoder 返回的历史记录格式无效');
      const events: Raw[] = r.data;
      for (const e of events) { const key = eventKey(e); if (key) incoming.set(key, e); }
      const seq = events.flatMap(e => typeof e.sequence_num === 'number' ? [e.sequence_num] : []);
      if (seq.length) highest = Math.max(highest ?? 0, ...seq);
      const next: number | undefined = typeof r.next_after_sequence_num === 'number' ? r.next_after_sequence_num : seq.length ? Math.min(...seq) : undefined;
      hasMore = r.has_more === true && next != null && (cursor == null || next < cursor) && events.length > 0;
      cursor = next;
      if (!hasMore || cursor == null || (through == null ? events.some(hasMessage) : cursor <= through)) break;
    }
    for (const [key, e] of incoming) s.events.set(key, e);
    if (highest != null) s.historyThrough = Math.max(highest, s.historyThrough ?? 0);
    if (before != null || !hadHistory || s.firstSeq == null || (cursor != null && cursor <= s.firstSeq)) {
      s.firstSeq = cursor; s.hasMore = hasMore;
    }
    this.rebuild(s);
  }
  private scheduleHistory(s: State) {
    s.historyDirty = true;
    if (s.historyTimer || s.historyTask || !s.listeners.size) return;
    s.historyTimer = setTimeout(() => {
      s.historyTimer = undefined; s.historyDirty = false;
      const generation = s.generation, pending = new Map(s.requests);
      const task = this.readHistory(s).then(() => {
        if (s.generation !== generation) return;
        this.snapshot(s); this.publishInteractions(s);
        for (const id of pending.keys()) if (!s.requests.has(id)) this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: id });
      }, error => {
        if (s.generation === generation) for (const status of s.status) status(error instanceof Error ? error.message : '历史消息同步失败');
      }).finally(() => {
        if (s.historyTask !== task) return;
        s.historyTask = undefined; if (s.historyDirty) this.scheduleHistory(s);
      });
      s.historyTask = task;
    }, 200);
  }
  private async load(s: State) {
    if (s.loaded || s.fresh) return; if (s.loading) return s.loading;
    const task = (async () => {
      const generation = s.generation;
      const [, detail] = await Promise.all([
        this.readHistory(s),
        this.call('GET', `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}`).catch(() => null),
      ]);
      if (generation !== s.generation) return;
      if (detail) {
        s.localSessionID = detail.session_context?.local_session_id;
        s.session = { ...s.session, ...this.row(detail) }; s.running = runningStatus(detail);
        const meta = detail.external_metadata || {}, models = modelOptions(meta.available_models ?? meta.availableModels);
        if (models.length) { s.caps.models = models; if (s.device) this.deviceModels.set(s.device, models); }
        const permissions = (Array.isArray(meta.available_permission_modes) ? meta.available_permission_modes : Array.isArray(meta.availablePermissionModes) ? meta.availablePermissionModes : []).map((p: any) => { const id = p?.id || p?.mode || p; return typeof id === 'string' && id ? { id, name: String(p?.name || p?.display_name || id) } : undefined; }).filter((p: any) => !!p);
        if (permissions.length) s.caps.permissions = permissions;
        const model = meta.model || meta.current_model_info?.modelId || detail.session_context?.model;
        if (model) this.emit(s, { type: 'model', model, permission: meta.permission_mode || meta.permissionMode || meta.current_permission_mode || meta.currentPermissionMode });
      } else s.running = s.reducer.running;
      s.loaded = true;
    })().finally(() => { if (s.loading === task) s.loading = undefined; });
    s.loading = task;
    return task;
  }
  private usage(s: State, e: Raw) {
    const p = e.payload || {}, type = e.event_type || p.type, message = p.message;
    if (type === 'assistant' && message?.usage && (message.id || p.uuid) && !s.usageMessages.has(message.id || p.uuid)) {
      const id = message.id || p.uuid;
      s.usageMessages.add(id); this.emit(s, { type: 'message.usage', message_id: id, model: message.model, usage: message.usage, timestamp: e.created_at });
    }
    if ((e.event_type || p.type) === 'result') this.emit(s, { type: 'usage', usage: { costUSD: p.total_cost_usd, durationMs: p.duration_ms, ...p.usage } });
  }
  private live(s: State, e: Raw) {
    if (e.session_id && e.session_id !== s.session.id) return;
    const key = eventKey(e); if (key && s.events.has(key)) return;
    if (typeof e.sequence_num === 'number' && e.sequence_num <= s.lastSeq) return;
    const p = e.payload;
    if ((p?.type === 'system' && (p.subtype === 'vm_updated' || (p.subtype === 'history_sync' && p.scope === 'vm'))) ||
        (typeof e.sequence_num === 'number' && e.sequence_num > s.lastSeq + 1)) this.scheduleHistory(s);
    if (key) s.events.set(key, e);
    const before = s.turns.length, previous = new Set(s.requests.keys()); this.usage(s, e); s.reducer.push(e); s.turns = s.reducer.turns;
    s.lastSeq = Math.max(s.lastSeq, s.reducer.lastSeq); s.running = s.reducer.running;
    for (const i of s.reducer.interactions) if (!previous.has(i.id)) { s.requests.set(i.id, i); this.emit(s, { type: 'interaction', status: 'pending', kind: i.kind, interaction_id: i.id, request: i.request }); }
    for (const id of previous) if (!s.reducer.interactions.some(i => i.id === id)) { s.requests.delete(id); this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: id }); }
    if ((e.event_type === 'user' || e.payload?.type === 'user') && !p?.parent_tool_use_id && before !== s.turns.length) this.emit(s, { type: 'turn.started', turn: { turn_id: s.turns[s.turns.length - 1].turn_id, ordinal: s.turns.length - 1, status: 'running', items: [] } });
    this.snapshot(s);
    if (!s.running && s.wasRunning) { s.wasRunning = false; const turn = s.turns[s.turns.length - 1]; if (turn) this.emit(s, { type: 'turn.ended', turn }); }
    if (s.running) s.wasRunning = true;
  }
  private connectStream(s: State) {
    if (s.stream || s.timer || s.fresh || !s.listeners.size) return;
    if (s.retries) this.scheduleHistory(s);
    s.carry = { buffer: '' }; let handle: { close(): void };
    const path = `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}/events/stream?from_sequence_num=${s.lastSeq}`;
    handle = this.io.stream(path, this.deviceId, chunk => {
      if (s.stream !== handle) return;
      for (const e of parseSSE(chunk, s.carry)) this.live(s, e);
    }, message => {
      if (s.stream !== handle) return; s.stream = undefined; if (!s.listeners.size) return;
      for (const status of s.status) status('正在重连');
      const delay = Math.min(30000, 1000 * 2 ** s.retries++); s.timer = setTimeout(() => { s.timer = undefined; this.connectStream(s); }, delay);
      if (!message) for (const status of s.status) status('连接已断开');
    }, () => {
      if (s.stream !== handle) return;
      s.retries = 0; for (const status of s.status) status('已连接');
    });
    s.stream = handle;
  }
  watch(device: string, id: string | undefined, frame: (f: Frame) => void, status: (v: string) => void) {
    if (!id) return () => {};
    // A cached sidebar row can be opened before environment discovery finishes.
    const s = this.states.get(id) ?? this.add({ id, title: 'Qoder 对话', updated_at: '' });
    s.device = device; s.listeners.add(frame); s.status.add(status);
    if (s.fresh) { this.snapshot(s); status('已连接'); return () => { s.listeners.delete(frame); s.status.delete(status); }; }
    if (s.loaded && (!s.turns.length || s.historyDirty)) this.scheduleHistory(s);
    status('正在连接');
    void this.load(s).then(() => { if (!s.status.has(status)) return; this.snapshot(s); this.publishInteractions(s); this.emit(s, { type: 'capabilities', capabilities: s.caps }); status('已连接'); this.connectStream(s); }, e => { for (const report of s.status) report(e instanceof Error ? e.message : '连接失败'); });
    return () => {
      s.listeners.delete(frame); s.status.delete(status);
      if (!s.listeners.size && !s.running) { this.close(s); s.turns = []; s.reducer = new QoderTranscript(); s.events.clear(); s.requests.clear(); s.loaded = false; s.lastSeq = 0; s.firstSeq = undefined; s.historyThrough = undefined; s.hasMore = false; }
    };
  }
  async capabilities(_device: string, id: string) { const s = this.state(id); await this.load(s); return s.caps; }
  async localHistoryParent(id: string) {
    const s = this.states.get(id) ?? this.add({ id, title: 'Qoder 对话', updated_at: '' });
    await this.load(s);
    return s.localSessionID ?? null;
  }
  async send(device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    const s = this.state(id); if (s.running) throw new Error('Qoder 正在处理任务');
    const body = (options?.skill ? '/' + options.skill.name + ' ' : '') + text + textAttachments(options);
    const content: any[] = [{ type: 'text', text: body }];
    for (const a of options?.attachments || []) if (a.mime.startsWith('image/')) content.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: a.data } });
    if (s.fresh) {
      const events: any[] = [], controlEvent = (request: any) => { const requestId = this.io.uuid(); return { payload: { type: 'control_request', request_id: requestId, uuid: `control-request:${requestId}`, request } }; };
      if (options?.model || s.model) events.push(controlEvent({ subtype: 'set_model', model: options?.model || s.model }));
      if (options?.permission) events.push(controlEvent({ subtype: 'set_permission_mode', mode: options.permission }));
      if (options?.plan != null) events.push(controlEvent({ subtype: 'set_plan_mode', active: options.plan }));
      events.push({ payload: { type: 'user', message: { role: 'user', content }, uuid: messageId } });
      const created = await this.call('POST', '/api/v1/remote/sessions', { title: body.slice(0, 80), events, ...(device ? { environment_id: device } : {}), ...(s.session.cwd ? { session_context: { cwd: s.session.cwd, project_name: s.session.cwd.split('/').filter(Boolean).pop() } } : {}) });
      const remote = String(created?.session_id || created?.id || ''); if (!remote) throw new Error('Qoder 没有返回会话编号');
      this.states.delete(id); s.session = { ...s.session, ...this.row(created), id: remote, title: created.title || body.slice(0, 80) }; s.fresh = false; s.loaded = false; this.states.set(remote, s);
    } else {
      if (options?.model) await this.control(s, { subtype: 'set_model', model: options.model });
      if (options?.permission) await this.control(s, { subtype: 'set_permission_mode', mode: options.permission });
      if (options?.plan != null) await this.control(s, { subtype: 'set_plan_mode', active: options.plan });
      await this.call('POST', `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}/events`, { events: [{ event_type: 'user', payload: { type: 'user', message: { role: 'user', content }, uuid: messageId, session_id: s.session.id } }] });
    }
    s.turns.push({ turn_id: messageId, ordinal: s.turns.length, status: 'running', items: [{ item_id: messageId + '/0', type: 'user_message', text: body }] });
    s.running = true; s.wasRunning = true; this.snapshot(s); this.emit(s, { type: 'turn.started', turn: s.turns[s.turns.length - 1] }); if (s.loaded) this.connectStream(s);
    return { accepted: true, session: s.session };
  }
  async abort(_device: string, id: string) { const s = this.state(id); await this.control(s, { subtype: 'interrupt' }); }
  async answer(_device: string, id: string, interaction: string, body: any) {
    const s = this.state(id), r = s.requests.get(interaction); if (!r) throw new Error('审批已失效');
    const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
    const response = body.dismissed === true ? { outcome: 'cancel', allowed: false }
      : r.kind === 'question' ? { outcome: 'proceed_once', allowed: true, payload: { answers: body.answers ?? body } }
      : body.decision === 'approved' ? { outcome: 'proceed_once', allowed: true, payload: { approved: true, permissionMode: 'default' } }
      : feedback ? { outcome: 'proceed_once', allowed: true, payload: { approved: false, feedback } }
      : { outcome: 'cancel', allowed: false };
    await this.call('POST', `/api/v1/remote/sessions/${encodeURIComponent(s.session.id)}/events`, { events: [{ event_type: 'control_response', payload: { type: 'control_response', response: { subtype: 'success', request_id: interaction, response } } }] });
    s.requests.delete(interaction); this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: interaction });
  }
  async older(_device: string, id: string, _agent: string, ordinal: number): Promise<{ turns: Turn[]; has_more: boolean }> {
    const s = this.state(id); if (!s.hasMore || s.firstSeq == null) return { turns: [], has_more: false };
    const existing = new Set(s.turns.map(t => t.turn_id));
    await this.readHistory(s, s.firstSeq);
    this.snapshot(s);
    const turns = s.turns.filter(t => !existing.has(t.turn_id));
    return { turns: turns.map((t, i) => ({ ...t, ordinal: ordinal - turns.length + i })), has_more: s.hasMore };
  }
  async quota() {
    if (this.quotaTask) return this.quotaTask;
    const usage = Promise.all([this.call('GET', '/api/v2/me/usages/big_model_credits'), this.call('GET', '/api/v1/me/userplan').catch(() => null)])
      .then(([credits, plan]) => qoderQuota(credits?.data ?? credits, plan));
    const task = readAccountQuota(usage, this.call('GET', '/api/v1/me').then(qoderQuotaAccount));
    this.quotaTask = task;
    try { return await task; } finally { if (this.quotaTask === task) this.quotaTask = undefined; }
  }
  async logout() { this.quotaTask = undefined; for (const s of this.states.values()) this.close(s); this.states.clear(); this.deviceModels.clear(); this.deviceId = undefined; await this.io.logout(); await this.io.save(null); }
  private close(s: State) {
    s.generation++; s.loading = undefined;
    clearTimeout(s.historyTimer); s.historyTimer = undefined; s.historyDirty = false; s.historyTask = undefined;
    clearTimeout(s.timer); s.timer = undefined; s.stream?.close(); s.stream = undefined;
  }
  suspend() { for (const s of this.states.values()) this.close(s); }
}

/** One SSE frame at a time: blank line ends a frame, `data:` lines join. */
export function parseSSE(chunk: string, carry: { buffer: string }): Raw[] {
  carry.buffer += chunk; const out: Raw[] = [];
  for (;;) {
    const boundary = /\r?\n\r?\n/.exec(carry.buffer); if (!boundary) break;
    const frame = carry.buffer.slice(0, boundary.index); carry.buffer = carry.buffer.slice(boundary.index + boundary[0].length);
    const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data) continue; try { out.push(JSON.parse(data)); } catch { /* Ignore non-JSON notification frames. */ }
  }
  return out;
}

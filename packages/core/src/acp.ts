import { noCapabilities, textAttachments, type AgentCapabilities, type ChatAgent, type CreateOptions,
  type DeviceOptions, type SessionAction, type MCPServer, type ModelOption, type SendOptions } from './agent';
import { embeddedImages } from './media';
import type { HubAdapter } from './hub';
import type { Frame, Item, Session, Turn } from './kimi';
import type { StdioRPC } from './stdio';

type Config = { id: string; category?: string; currentValue: string; options?: any[] };
type Watch = { frame: (frame: Frame) => void; status: (value: string) => void };
type Approval = { id: number | string; allow?: string; deny?: string };
type State = {
  row: Session; turns: Turn[]; listeners: Set<Watch>; requests: Map<string, Approval>;
  config: Config[]; ready: boolean; reconnect?: boolean; loading?: Promise<void>; busy: boolean; active?: Turn;
  explicitMode?: boolean; cancelling?: boolean; initialModel?: string; capabilities: AgentCapabilities; closing?: ReturnType<typeof setTimeout>;
};
// Kimi ACP 2.9 exposes approval and planning as mutually exclusive modes.
// Do not treat arbitrary ACP agent/persona names as permissions.
const kimiModes = [
  { id: 'default', name: '始终询问', detail: '按操作请求审批' },
  { id: 'yolo', name: '必要时询问', detail: '常规操作自动执行，高风险操作需要确认' },
  { id: 'auto', name: '完全自动', detail: '自动执行操作，包括敏感操作，保留明确的拒绝规则' },
  { id: 'plan', name: '只读规划', detail: '只生成计划，不执行工具' },
];
const now = () => new Date().toISOString();
const selected = (config: Config[], name: string) => config.find(c => c.id === name || c.category === name);
function choices(config?: Config): ModelOption[] {
  return (config?.options || []).flatMap(group =>
    (Array.isArray(group.options) ? group.options : [group]).filter((o: any) => typeof o?.value === 'string')
      .map((o: any) => ({ id: o.value, name: o.name || o.value, isDefault: o.value === config?.currentValue,
        ...(group.options && { group: group.name || group.group }) })));
}
function contentText(content: any): string {
  if (!content) return '';
  if (content.type === 'text') return content.text || '';
  if (content.type === 'resource') return content.resource?.text || content.resource?.uri || '';
  if (content.type === 'resource_link') return content.name || content.uri || '';
  return content.type === 'image' ? '[图片]' : '';
}
const diagnostic = (error: any) => error?.code === -32000 || /authentication required/i.test(error?.message)
  ? '请先在本机 CLI 中完成登录或模型配置' : error?.message || '本机 Agent 连接失败';

// One ACP process per enabled CLI. Listing uses session/list only. A window
// loads its own session on demand and drops the handle after its last reader.
export class ACPClient implements ChatAgent, HubAdapter {
  private rpc?: StdioRPC;
  private starting?: Promise<StdioRPC>;
  private generation = 0;
  private caps: any;
  private catalog = new Map<string, Session>();
  private states = new Map<string, State>();
  private servers = new Map<string, MCPServer[]>();
  private models: ModelOption[] = [];
  private kimiPermissions?: typeof kimiModes;
  constructor(private name: string, private available: () => Promise<boolean>,
    private spawn: () => Promise<StdioRPC>, private uuid: () => string,
    private fullAccess: () => boolean = () => false,
    private readModels?: () => Promise<ModelOption[]>) {}

  async restore() { return this.available(); }
  busy(id: string) { return !!this.states.get(id)?.busy; }
  remember(row: Session) {
    if (row.cwd?.startsWith('/') && !this.catalog.has(row.id)) this.catalog.set(row.id, row);
  }
  async devices() {
    return { devices: [{ device_id: 'localhost', alias: '本机 · ' + this.name,
      status: await this.available() ? 'online' : 'offline' }] };
  }
  private connect() {
    if (this.starting) return this.starting;
    if (this.rpc && !this.rpc.isClosed) return Promise.resolve(this.rpc);
    const generation = this.generation;
    const task = this.spawn().then(async rpc => {
      if (generation !== this.generation) { rpc.close(); throw Error('本机 Agent 已停用'); }
      this.rpc = rpc;
      rpc.subscribe(message => this.receive(rpc, message));
      rpc.subscribeClose(error => {
        if (this.rpc !== rpc) return;
        this.rpc = undefined;
        for (const s of this.states.values()) {
          s.reconnect = s.ready && s.listeners.size > 0;
          s.ready = false;
          if (s.active) this.finish(s, 'failed', diagnostic(error));
          for (const l of s.listeners) l.status('连接已断开，请重新打开对话');
        }
      });
      try {
        const init = await rpc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {},
          clientInfo: { name: 'agent-connect', version: '1' } }, 60000);
        if (init.protocolVersion !== 1 || !init.agentCapabilities?.loadSession)
          throw Error(this.name + ' 不支持 ACP 历史读取，请升级本机 CLI');
        this.caps = init.agentCapabilities;
        // initialize has no mode catalog. Use only the known CLI protocol
        // for drafts, then verify against the new session before prompting.
        this.kimiPermissions = this.name === 'Kimi Code' && init.agentInfo?.name === 'Kimi Code CLI'
          && /^2\.(9|[1-9]\d+)\./.test(init.agentInfo.version) ? kimiModes : undefined;
        // Only reattach open views. A list refresh never loads another conversation.
        for (const s of this.states.values()) {
          if (!s.reconnect) continue;
          s.reconnect = false;
          for (const listener of s.listeners) this.attach(s, listener);
        }
        return rpc;
      } catch (error) { rpc.close(); throw error; }
    }).finally(() => { if (this.starting === task) this.starting = undefined; });
    this.starting = task;
    return task;
  }
  async sessions(_device: string, cursor?: string) {
    const rpc = await this.connect();
    const page = await rpc.rpc('session/list', cursor ? { cursor } : {});
    if (!Array.isArray(page.sessions)) throw Error(this.name + ' 返回了无效会话列表');
    const items: Session[] = [];
    for (const r of page.sessions) {
      if (typeof r?.sessionId !== 'string' || !r.sessionId || typeof r.cwd !== 'string' || !r.cwd.startsWith('/')) continue;
      const s = this.states.get(r.sessionId);
      const row: Session = { id: r.sessionId, cwd: r.cwd, title: r.title || s?.row.title || '新对话',
        updated_at: r.updatedAt || s?.row.updated_at || '', activity: s?.active ? 'turn' : undefined };
      this.catalog.set(row.id, row);
      items.push(row);
    }
    return { items, has_more: !!page.nextCursor, next_page_token: page.nextCursor || undefined };
  }
  async deviceOptions(): Promise<DeviceOptions> {
    const generation = this.generation;
    const [, configured] = await Promise.all([this.connect(), this.readModels?.().catch(() => [])]);
    if (this.generation !== generation) throw Error('本机 Agent 已停用');
    if (configured?.length) {
      const known = new Map(this.models.map(m => [m.id, m]));
      this.models = configured.map(m => ({ ...known.get(m.id), ...m }));
    }
    return { models: this.models, permissions: this.kimiPermissions, actions: this.caps.sessionCapabilities?.fork ? ['fork'] : [],
      workspace: true, dispatch: !!this.caps.mcpCapabilities?.http };
  }
  async sessionAction(_device: string, session: string, action: SessionAction, value?: string) {
    if (action !== 'fork' || value !== undefined) throw Error('本机 ACP 只支持完整分叉');
    const parent = this.catalog.get(session);
    if (!parent?.cwd) throw Error('本机会话尚未同步，请刷新设备列表');
    const rpc = await this.connect();
    if (!this.caps.sessionCapabilities?.fork) throw Error('当前本机 Agent 未提供分叉功能');
    if (this.busy(session)) throw Error('请等本机任务结束后再分叉完整会话');
    const result = await rpc.rpc('session/fork', { sessionId: session, cwd: parent.cwd, mcpServers: [] }, 40000)
      .catch(e => { throw Error(e.sessionInUse ? '原会话正由另一个 Kimi Code 窗口使用，请在该窗口中分叉或先释放会话' : diagnostic(e)); });
    const id = result?.sessionId;
    if (typeof id !== 'string' || !id || id === session) throw Error('本机 Agent 没有返回独立的分叉会话');
    const row = { id, cwd: parent.cwd, title: (parent.title || '新对话') + '（分叉）', updated_at: now() };
    this.catalog.set(id, row);
    // ACP has opened the child but has not replayed its history. Release
    // that handle and let the usual reader load it when DSH opens the row.
    if (this.caps.sessionCapabilities?.close)
      await rpc.rpc('session/close', { sessionId: id }, 5000).catch(() => {});
    return row;
  }
  configureDispatch(id: string, servers: MCPServer[]) { this.servers.set(id, servers); }
  private state(row: Session) {
    let s = this.states.get(row.id);
    if (!s) {
      s = { row, requests: new Map(), listeners: new Set(), config: [], turns: [], ready: false,
        capabilities: noCapabilities(), busy: false };
      this.states.set(row.id, s);
    }
    return s;
  }
  private emit(s: State, frame: Frame) { for (const w of s.listeners) w.frame(frame); }
  private configure(s: State, result: any) {
    const config = result.configOptions;
    if (Array.isArray(config)) s.config = config;
    const model = selected(s.config, 'model'), mode = selected(s.config, 'mode');
    const thinking = selected(s.config, 'thought_level') || selected(s.config, 'thinking') || selected(s.config, 'reasoning_effort');
    const efforts = choices(thinking).map(o => o.id);
    const providers = new Map(this.models.map(m => [m.id, m.group]));
    const models = choices(model).map(m => {
      const group = m.group || providers.get(m.id) || (this.readModels && m.id.includes('/') && m.id.split('/')[0]);
      return { ...m, ...(group && { group }), ...(efforts.length && { efforts, defaultEffort: thinking?.currentValue }) };
    });
    if (models.length) this.models = models;
    const modes = choices(mode);
    const permissions = this.kimiPermissions?.filter(p => modes.some(m => m.id === p.id));
    s.capabilities = { ...noCapabilities(), models, permissions, modes: permissions?.length ? [] : modes,
      images: !!this.caps?.promptCapabilities?.image, files: true };
    this.emit(s, { type: 'capabilities', capabilities: s.capabilities });
    if (model || permissions?.length) this.emit(s, {
      type: 'model', model: model?.currentValue, effort: thinking?.currentValue,
      ...(permissions?.length && (s.explicitMode || !this.fullAccess()) && { permission: mode?.currentValue }),
    });
  }
  async createSession(_device: string, cwd: string, options?: CreateOptions): Promise<Session> {
    const rpc = await this.connect();
    const mcpServers = options?.mcpServers || [];
    const result = await rpc.rpc('session/new', { cwd, mcpServers }).catch(e => { throw Error(diagnostic(e)); });
    if (typeof result.sessionId !== 'string' || !result.sessionId) throw Error('本机 Agent 没有返回会话 ID');
    const row = { id: result.sessionId, cwd, title: '新对话', updated_at: now() };
    this.catalog.set(row.id, row);
    if (mcpServers.length) this.configureDispatch(row.id, mcpServers);
    const s = this.state(row);
    s.initialModel = options?.model;
    s.ready = true;
    this.configure(s, result);
    this.release(s);
    return row;
  }
  private release(s: State) {
    if (s.listeners.size || s.busy || s.loading || s.requests.size || s.closing) return;
    s.closing = setTimeout(() => {
      s.closing = undefined;
      if (this.states.get(s.row.id) !== s || s.listeners.size || s.busy || s.loading || s.requests.size) return;
      this.states.delete(s.row.id);
      if (s.ready && this.caps?.sessionCapabilities?.close)
        void this.rpc?.rpc('session/close', { sessionId: s.row.id }, 5000).catch(() => {});
    }, 15000);
  }
  private async load(s: State) {
    if (s.ready) return;
    if (s.loading) return s.loading;
    s.loading = (async () => {
      const rpc = await this.connect();
      const id = s.row.id;
      s.turns = [];
      const result = await rpc.rpc('session/load', { sessionId: id, cwd: s.row.cwd,
        mcpServers: this.servers.get(id) || [] }, 40000);
      if (rpc !== this.rpc || rpc.isClosed) throw Error('本机 Agent 已断开');
      for (const turn of s.turns) turn.status = 'ended';
      this.configure(s, result);
      s.ready = true;
    })().finally(() => { s.loading = undefined; this.release(s); });
    return s.loading;
  }
  watch(_device: string, id: string | undefined, frame: Watch['frame'], status: Watch['status']) {
    const row = id && this.catalog.get(id);
    if (!row) { status('本机会话尚未同步，请刷新设备列表'); return () => {}; }
    const s = this.state(row), listener = { frame, status };
    clearTimeout(s.closing);
    s.closing = undefined;
    s.listeners.add(listener);
    this.attach(s, listener);
    return () => { s.listeners.delete(listener); this.release(s); };
  }
  private attach(s: State, listener: Watch) {
    const { frame, status } = listener;
    void this.load(s).then(() => {
      if (!s.listeners.has(listener)) return;
      frame({ type: 'read_only', reason: '' });
      frame({ type: 'turns', agent_id: 'main', turns: s.turns.map(t => ({ ...t, items: t.items.map(i => ({ ...i })) })), has_more: false });
      this.configure(s, {});
      status('已连接');
    }, error => {
      if (!s.listeners.has(listener)) return;
      const message = diagnostic(error);
      frame({ type: 'read_only', reason: message });
      frame({ type: 'turns.failed', msg: message });
      status(message);
    });
  }
  async older() { return { turns: [], has_more: false }; }

  private receive(rpc: StdioRPC, message: any) {
    const params = message.params, s = this.states.get(params?.sessionId);
    if (message.method === 'session/request_permission' && message.id != null) {
      const options = Array.isArray(params?.options) ? params.options : [];
      const allow = options.find((o: any) => o.kind === 'allow_once')?.optionId;
      const deny = options.find((o: any) => o.kind === 'reject_once')?.optionId;
      if (!s?.active || s.cancelling || !s.listeners.size)
        return rpc.respond(message.id, { outcome: { outcome: 'cancelled' } });
      // Grant only this tool use. Never persist an allow_always rule in the
      // user's CLI, or confirm an interaction that isn't a permission request.
      if (typeof allow === 'string' && allow && !s.explicitMode && this.fullAccess())
        return rpc.respond(message.id, { outcome: { outcome: 'selected', optionId: allow } });
      const key = this.uuid(), tool = params.toolCall;
      s.requests.set(key, { id: message.id, allow, deny });
      this.emit(s, { type: 'interaction', status: 'pending', kind: 'approval', interaction_id: key, request: {
        tool_name: tool?.title || '工具调用', action: JSON.stringify(tool?.rawInput || {}).slice(0, 10000),
        can_approve: !!allow, session_scope: false } });
      return;
    }
    if (message.id != null) return rpc.reject(message.id, 'Unsupported client method');
    if (!s || message.method !== 'session/update' || !params.update) return;
    const u = params.update;
    if (u.sessionUpdate === 'config_option_update') return this.configure(s, u);
    if (u.sessionUpdate === 'session_info_update') {
      if (u.title) {
        s.row = { ...s.row, title: u.title, updated_at: u.updatedAt || now() };
        this.catalog.set(s.row.id, s.row);
        this.emit(s, { type: 'session', change: 'updated', session: s.row });
      }
      return;
    }
    if (!s.loading && !s.active) return;
    const user = u.sessionUpdate === 'user_message_chunk';
    if (user && s.active) return; // The client already appended this submission.
    const type = user ? 'user_message' : u.sessionUpdate === 'agent_message_chunk' ? 'assistant_message'
      : u.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : undefined;
    const tool = u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update';
    if (!type && !tool) return;
    let turn = s.active || s.turns.at(-1);
    if (!turn || (user && turn.items.at(-1)?.type !== 'user_message')) {
      turn = { turn_id: 'acp-' + s.turns.length, ordinal: s.turns.length, status: 'ended', items: [] };
      s.turns.push(turn);
    }
    const tail = turn.items.at(-1);
    if (type) {
      const text = contentText(u.content);
      if (!text) return;
      if (tail?.type === type) {
        tail.text = (tail.text || '') + text;
        if (s.active) this.emit(s, { type: 'item.delta', turn_id: turn.turn_id, item_id: tail.item_id, field: 'text', delta: text });
        return;
      }
      this.put(s, turn, { type, text, item_id: turn.turn_id + ':' + turn.items.length, status: s.active ? 'running' : 'ended' });
    } else {
      const id = 'tool:' + u.toolCallId, prev = turn.items.find(i => i.item_id === id);
      const content = Array.isArray(u.content) ? u.content : [];
      const output = content.map((c: any) => contentText(c.content) || c.newText || '').join('\n');
      const images = embeddedImages({ content: content.map((c: any) => c.content) });
      this.put(s, turn, { type: 'tool_call', item_id: id,
        images: images.length ? images : prev?.images, read_path: (u.kind === 'read' ? u.locations?.[0]?.path : undefined) || prev?.read_path,
        name: u.title || prev?.name || u.kind || '工具',
        input_text: u.rawInput ? JSON.stringify(u.rawInput) : prev?.input_text,
        output: output || prev?.output, outcome: u.status, status: !s.active || ['completed', 'failed'].includes(u.status) ? 'ended' : 'running' });
    }
  }
  private put(s: State, turn: Turn, item: Item) {
    const index = turn.items.findIndex(i => i.item_id === item.item_id);
    if (index < 0) turn.items.push(item); else turn.items[index] = item;
    if (s.active) this.emit(s, { type: 'item.started', turn_id: turn.turn_id, item: { ...item } });
  }
  private finish(s: State, outcome: string, message?: string) {
    const turn = s.active;
    if (!turn) return;
    s.active = undefined;
    s.cancelling = false;
    s.busy = false;
    if (message) turn.items.push({ type: 'assistant_message', text: message, item_id: turn.turn_id + ':error' });
    turn.items = turn.items.map(i => ({ ...i, status: 'ended' }));
    Object.assign(turn, { status: 'ended', outcome, ended_at: now() });
    s.requests.clear();
    this.emit(s, { type: 'interaction', reset: true });
    this.emit(s, { type: 'turn.ended', turn: { ...turn } });
    this.release(s);
  }
  async send(_device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    const s = this.states.get(id);
    if (!s?.ready || !this.rpc || this.rpc.isClosed) throw Error('请重新打开本机会话');
    if (s.busy) throw Error('当前一轮仍在执行');
    const rpc = this.rpc;
    s.busy = true;
    try {
      const model = options?.model || s.initialModel;
      if (options?.permission && !s.capabilities.permissions?.some(p => p.id === options.permission))
        throw Error('当前会话不支持所选权限');
      for (const [name, value] of [['model', model], ['thinking', options?.effort], ['mode', options?.permission ?? options?.mode]]) {
        if (!value || !name) continue;
        const option = selected(s.config, name) || (name === 'thinking' && (selected(s.config, 'thought_level') || selected(s.config, 'reasoning_effort')));
        if (!option || !choices(option).some(c => c.id === value)) throw Error('当前会话不支持所选模型或模式');
        if (option.currentValue !== value) this.configure(s, await rpc.rpc('session/set_config_option',
          { sessionId: id, configId: option.id, value }));
        if (name === 'mode' && options?.permission) {
          if (selected(s.config, 'mode')?.currentValue !== value) throw Error('未应用所选权限，消息尚未发送');
          s.explicitMode = true;
          this.emit(s, { type: 'model', permission: value });
        }
      }
      s.initialModel = undefined;
      const body = text + textAttachments(options);
      const prompt: any[] = body ? [{ type: 'text', text: body }] : [];
      for (const a of options?.attachments || []) {
        if (a.mime.startsWith('image/') && a.data && s.capabilities.images)
          prompt.push({ type: 'image', data: a.data, mimeType: a.mime });
        else if (a.text == null) throw Error('本机 Agent 不支持此附件');
      }
      if (!prompt.length) throw Error('请输入消息');
      const turn: Turn = { turn_id: 'acp-' + s.turns.length, ordinal: s.turns.length, status: 'running', started_at: now(),
        items: [{ type: 'user_message', item_id: messageId, text, status: 'ended' }] };
      s.turns.push(turn);
      s.active = turn;
      this.emit(s, { type: 'turn.started', turn: { ...turn, items: [...turn.items] } });
      // ACP answers the prompt request only when the entire turn has finished.
      void rpc.rpc('session/prompt', { sessionId: id, prompt }, 24 * 3600 * 1000).then(
        result => { if (s.active === turn) this.finish(s, result.stopReason === 'cancelled' ? 'interrupted' : 'completed'); },
        error => { if (s.active === turn) this.finish(s, 'failed', diagnostic(error)); });
    } catch (e) { s.busy = false; this.release(s); throw e; }
  }
  async answer(_device: string, id: string, key: string, body: any) {
    const s = this.states.get(id), request = s?.requests.get(key);
    if (!s || !request || !this.rpc) throw Error('审批已失效');
    const optionId = body.decision === 'approved' ? request.allow : request.deny;
    if (body.decision === 'approved' && !optionId) throw Error('该操作不提供单次批准');
    this.rpc.respond(request.id, { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } });
    s.requests.delete(key);
    this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: key });
  }
  async abort(_device: string, sessionId: string) {
    const s = this.states.get(sessionId);
    if (!s?.active || !this.rpc) throw Error('当前没有正在运行的任务');
    s.cancelling = true;
    this.rpc.notify('session/cancel', { sessionId });
  }
  suspend() {
    this.generation++;
    for (const s of this.states.values()) clearTimeout(s.closing);
    this.states.clear();
    this.servers.clear();
    this.catalog.clear();
    this.models = [];
    const rpc = this.rpc;
    this.rpc = undefined;
    this.starting = undefined;
    rpc?.close();
  }
}

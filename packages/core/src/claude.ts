import type { Frame, Session, Turn } from './kimi';
import { embeddedImages } from './media';
import { claudeContext } from './context';
import { dispatchInstructions, noCapabilities, textAttachments, type AgentCapabilities, type SendOptions, type ChatAgent, type CreateOptions, type DeviceOptions, type MCPServer, type SessionAction } from './agent';
import type { ProcessTransport } from './stdio';
import { SDKSubagents } from './sdk-subagents';
import { claudeChanges } from './diff';
type ClaudeIO = { available(): Promise<boolean>; process(cwd: string, args: string[]): Promise<ProcessTransport>; sessions(): Promise<Session[]>; history(id: string): Promise<any[]>; manage?(id: string, action: 'archive' | 'delete'): Promise<void>; uuid(): string };
export const claudePermissions = [
  { id: 'default', name: '默认权限', detail: '按 Agent 的规则逐项审批' },
  { id: 'acceptEdits', name: '允许文件编辑', detail: '自动接受文件修改，命令仍需审批' },
  { id: 'auto', name: '自动判断', detail: '由 Agent 判断哪些操作需要你确认' },
  { id: 'dontAsk', name: '不询问', detail: '未预先允许的操作直接拒绝，不弹审批' },
  { id: 'bypassPermissions', name: '完全访问', detail: '跳过全部审批：可直接修改文件、执行命令' },
];
type State = { children: SDKSubagents; session: Session; turns: Turn[]; running: boolean; process?: ProcessTransport; start?: Promise<void>; listeners: Set<(f: Frame) => void>; status: Set<(s: string) => void>; caps: AgentCapabilities; requests: Map<string, any>; controls: Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>; fresh: boolean; mcpServers: MCPServer[]; snapshotTimer?: ReturnType<typeof setTimeout>; permission?: string; plan?: boolean };
export class ClaudeClient implements ChatAgent {
  private states = new Map<string, State>();
  private managing = new Set<string>();
  private directories = new Map<string, string[]>();
  rememberProjects(id: string, roots: string[]) { this.directories.set(id,roots.slice(1)); }
  private lastUsage = new Map<string, { usage: any; model: string; total?: number }>();
  constructor(private io: ClaudeIO) {}
  private readonly name = 'Claude Code';
  get authorized() { return true; }
  restore() { return this.io.available(); }
  readonly listsOffline = true;
  async devices() { return { devices: [{ device_id: 'localhost', alias: '本机 · ' + this.name, status: await this.io.available() ? 'online' : 'offline' }] }; }
  private state(id: string) { const s = this.states.get(id); if (!s) throw new Error(this.name + ' 会话不存在，请刷新'); return s; }
  private add(session: Session, fresh = false) { let s = this.states.get(session.id); if (!s) { s = { children: new SDKSubagents(), session, fresh, mcpServers: [], turns: [], running: false, listeners: new Set(), status: new Set(), requests: new Map(), controls: new Map(), caps: { ...noCapabilities(), permissions: claudePermissions, images: true, files: true, plan: true, modes: [{ id: 'manual', name: '常规' }, { id: 'plan', name: '计划' }] } }; this.states.set(session.id, s); }; s.session = { ...s.session, ...session }; return s; }
  async sessions(_device: string, cursor?: string) { const rows = await this.io.sessions(); for (const row of rows) this.add(row); const at = Number(cursor) || 0; return { items: rows.slice(at, at + 50), has_more: rows.length > at + 50, next_page_token: rows.length > at + 50 ? String(at + 50) : undefined }; }
  async deviceOptions(): Promise<DeviceOptions> { return { permissions: claudePermissions, actions: this.io.manage ? ['archive', 'delete'] : [], models: [...this.states.values()].find(s => s.caps.models.length)?.caps.models || [], workspace: true, multiProject: true, dispatch: true }; }
  async sessionAction(_device: string, id: string, action: SessionAction) {
    if (!this.io.manage || (action !== 'archive' && action !== 'delete')) throw new Error(this.name + ' 未提供此会话操作');
    const s = this.state(id);
    if (s.running || this.managing.has(id)) throw new Error('请先停止当前任务，再管理此会话');
    this.managing.add(id);
    try {
      await s.start;
      if (s.running) throw new Error('请先停止当前任务，再管理此会话');
      clearTimeout(s.snapshotTimer); s.process?.close(); s.process = undefined;
      if (!s.fresh) await this.io.manage(id, action);
      this.states.delete(id); this.lastUsage.delete(id); this.directories.delete(id);
    } finally { this.managing.delete(id); }
  }
  configureDispatch(session: string, servers: MCPServer[]) { const s = this.states.get(session) || this.add({ id: session, title: this.name + ' 对话', updated_at: '' }); s.mcpServers = servers; }
  async createSession(_device: string, cwd: string, options?: CreateOptions) { const s = this.add({ id: this.io.uuid(), cwd, title: '新对话', updated_at: new Date().toISOString() }, true); s.mcpServers = options?.mcpServers || []; if (options?.workspaceRoots) this.rememberProjects(s.session.id,options.workspaceRoots); return s.session; }
  private emit(s: State, frame: Frame) { for (const f of s.listeners) f({ session_id: s.session.id, agent_id: 'main', ...frame }); }
  private snapshot(s: State) { this.emit(s, { type: 'turns', turns: [...s.turns, ...(s.running ? [{ turn_id: 'run:' + s.session.id, ordinal: s.turns.length, status: 'running', items: [] }] : [])], has_more: false }); }
  private control(s: State, request: any): Promise<any> { const id = this.io.uuid(); return new Promise((resolve, reject) => { const timer = setTimeout(() => { s.controls.delete(id); reject(new Error(this.name + ' 控制请求超时')); }, 60000); s.controls.set(id, { resolve, reject, timer }); void s.process!.write({ type: 'control_request', request_id: id, request }).catch(reject); }); }
  private async connect(s: State) {
    if (this.managing.has(s.session.id)) throw new Error('正在管理此会话，请稍后重试');
    if (s.start) return s.start; if (s.process) return;
    s.start = (async () => {
      if (!s.turns.length && !s.fresh) for (const row of await this.io.history(s.session.id)) this.appendMessage(s, row);
      if (!await this.io.available()) throw new Error('本机 Agent 未启用');
      const process = await this.io.process(s.session.cwd || '/', [s.fresh ? '--session-id' : '--resume', s.session.id, ...(this.directories.get(s.session.id)?.length ? ['--add-dir', ...this.directories.get(s.session.id)!] : []), ...(s.mcpServers.length ? ['--append-system-prompt', dispatchInstructions, '--mcp-config', JSON.stringify({ mcpServers: Object.fromEntries(s.mcpServers.map(m => [m.name, { type: 'http', url: m.url, headers: Object.fromEntries(m.headers.map(h => [h.name, h.value])) }])) })] : [])]); s.process = process;
      process.onMessage = m => this.message(s, m);
      process.onClose = message => { s.process = undefined; s.running = false; for (const p of s.controls.values()) { clearTimeout(p.timer); p.reject(new Error(message)); }; s.controls.clear(); for (const f of s.status) f(message); };
      const result = await this.control(s, { subtype: 'initialize', hooks: null });
      s.caps.skills = (result.commands || []).map((c: any) => ({ name: c.name, description: c.description || '' }));
      s.caps.models = (result.models || []).map((m: any) => ({ id: m.value || m.id, name: m.displayName || m.value }));
      this.emit(s, { type: 'capabilities', capabilities: s.caps });
    })().catch(error => { s.process?.close(); s.process = undefined; throw error; }).finally(() => { s.start = undefined; }); return s.start;
  }
  watch(_device: string, id: string | undefined, frame: (f: Frame) => void, status: (v: string) => void) {
    if (!id) return () => {};
    const s = this.state(id); s.listeners.add(frame); s.status.add(status); let stopped = false; status(s.process ? '已连接' : '正在连接');
    // The transcript is a local file, so it shows even when the CLI cannot start (turned off in
    // settings, project folder gone); the reason becomes a read-only notice instead of a spinner.
    void this.connect(s).then(() => { if (!stopped) { this.emit(s, { type: 'read_only', reason: '' }); this.snapshot(s); status('已连接'); } }, e => {
      if (stopped) return;
      if (!s.turns.length) { status(e.message); return; }
      this.emit(s, { type: 'read_only', reason: this.offlineReason(e) }); this.snapshot(s); status('已连接');
    });
    return () => { stopped = true; s.listeners.delete(frame); s.status.delete(status); if (!s.listeners.size && !s.running) { s.process?.close(); s.process = undefined; s.turns = []; s.children = new SDKSubagents(); } };
  }
  private appendMessage(s: State, m: any) {
    if (m.type === 'assistant' && m.message?.usage) this.emit(s, { type: 'message.usage', message_id: m.message.id || m.uuid, model: m.message.model, usage: m.message.usage, timestamp: m.timestamp });
    if (m.type === 'assistant' && m.message?.usage) { const old = this.lastUsage.get(s.session.id); this.lastUsage.set(s.session.id, { usage: m.message.usage, model: m.message.model, total: old && old.model === m.message.model ? old.total : undefined }); }
    m = s.children.consume(m, s.turns);
    const content = m?.message?.content; if (!content) return;
    const id = m.uuid || m.message?.id || this.io.uuid(); if (s.turns.some(t => t.turn_id === id)) return;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    const items = blocks.map((b: any, i: number) => {
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        const images = embeddedImages(b);
        if (images.length) return { item_id: id + ':' + i, type: 'tool_call', name: '工具结果', images,
          output: b.content.map((part: any) => part.text).filter(Boolean).join('\n'), status: b.is_error ? 'failed' : 'ended' };
      }
      return { item_id: id + ':' + i, type: b.type === 'tool_use' ? 'tool_call' : b.type === 'tool_result' ? 'tool_call' : b.type === 'thinking' ? 'reasoning' : m.type === 'user' ? 'user_message' : 'assistant_message', text: b.text || b.thinking || (b.type === 'image' ? '[图片]' : ''), name: b.name || '工具结果', input_text: b.input ? JSON.stringify(b.input, null, 2) : '', output: b.type === 'tool_result' ? typeof b.content === 'string' ? b.content : JSON.stringify(b.content) : '', status: 'ended' };
    });
    // Edit / MultiEdit / Write carry enough to show a per-file diff.
    blocks.forEach((b: any, i: number) => { if (b.type === 'tool_use') { const changes = claudeChanges(b.name, b.input); if (changes.length) Object.assign(items[i], { type: 'file_change', changes }); } });
    s.turns.push({ turn_id: id, ordinal: s.turns.length, status: 'ended', items });
  }
  private message(s: State, m: any) {
    if (m.type === 'result') {
      const last = this.lastUsage.get(s.session.id);
      if (last) { last.total = m.modelUsage?.[last.model]?.contextWindow ?? last.total; const usage = claudeContext(last.usage, last.total); this.emit(s, { type: 'context', context_tokens: usage?.used, max_context_tokens: usage?.total, estimated: true }); }
    }
    if (m.type === 'control_response') { const r = m.response, p = s.controls.get(r.request_id); if (p) { clearTimeout(p.timer); s.controls.delete(r.request_id); if (r.subtype === 'error') p.reject(new Error(r.error)); else p.resolve(r.response || {}); }; return; }
    if (m.type === 'control_request') {
      const r = m.request || {}; if (r.subtype !== 'can_use_tool') { void s.process?.write({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Unsupported client control request' } }); return; }
      s.requests.set(m.request_id, r); this.emit(s, { type: 'interaction', status: 'pending', kind: 'approval', interaction_id: m.request_id, request: { tool_name: r.tool_name, action: r.tool_name + '\n' + JSON.stringify(r.input, null, 2) } }); return;
    }
    if (m.type === 'assistant' || m.type === 'user') { s.turns = s.turns.filter(t => t.turn_id !== 'stream'); this.appendMessage(s, m); this.snapshot(s); }
    if (m.type === 'system' && !s.children.consume(m, s.turns)) this.snapshot(s);
    if (!m.parent_tool_use_id && m.type === 'stream_event' && m.event?.type === 'content_block_delta') {
      let turn = s.turns.find(t => t.turn_id === 'stream'); if (!turn) { turn = { turn_id: 'stream', ordinal: s.turns.length, items: [{ item_id: 'stream:answer', type: 'assistant_message', text: '' }] }; s.turns.push(turn); }
      turn.items[0].text += m.event.delta?.text || ''; if (!s.snapshotTimer) s.snapshotTimer = setTimeout(() => { s.snapshotTimer = undefined; this.snapshot(s); }, 100);
    }
    if (m.type === 'result') { clearTimeout(s.snapshotTimer); s.snapshotTimer = undefined; this.snapshot(s); s.fresh = false; s.running = false; this.emit(s, { type: 'usage', usage: { costUSD: m.total_cost_usd, durationMs: m.duration_ms, ...m.usage } }); this.emit(s, { type: 'turn.ended', turn: { turn_id: 'run:' + s.session.id, ordinal: s.turns.length, status: 'ended', items: [] } }); if (m.is_error) this.emit(s, { type: 'turns.failed', msg: (m.errors || []).join('\n') || m.result || this.name + ' 执行失败' }); }
    if (m.type === 'system' && m.subtype === 'api_retry' && [401, 403].includes(m.error_status)) { this.emit(s, { type: 'turns.failed', msg: 'Claude Code 登录或模型配置失效（' + m.error_status + '），请在官方 CLI 重新登录后重试' }); void this.control(s, { subtype: 'interrupt' }).catch(() => {}); }
    if (m.type === 'assistant' && m.error === 'authentication_failed') { this.emit(s, { type: 'turns.failed', msg: this.name + ' CLI 未登录，请在设置里登录后重试' }); void this.control(s, { subtype: 'interrupt' }).catch(() => {}); return; }
    if (m.type === 'system' && typeof m.permissionMode === 'string' && m.permissionMode !== 'plan' && (m.subtype === 'init' || m.subtype === 'status')) { if (m.permissionMode !== s.permission) { s.permission = m.permissionMode; this.emit(s, { type: 'model', permission: m.permissionMode }); } }
    if (m.type === 'system' && m.subtype === 'init') {
      const named = (v: any) => typeof v === 'string' ? { name: v, description: '' } : { name: String(v?.name ?? ''), description: String(v?.description ?? '') };
      const skills = [...(m.slash_commands || []), ...(Array.isArray(m.skills) ? m.skills : [])].map(named).filter((k: any) => k.name);
      s.caps.skills = skills.filter((k: any, i: number) => skills.findIndex((o: any) => o.name === k.name) === i);
      if (!s.caps.models.length && typeof m.model === 'string' && m.model) s.caps.models = [{ id: m.model, name: m.model }];
      this.emit(s, { type: 'capabilities', capabilities: s.caps }); }
  }
  async mcpStatus(_device: string, id: string) {
    const s = this.state(id); await this.connect(s);
    const result = await this.control(s, { subtype: 'mcp_status' }).catch(() => ({ mcpServers: [] }));
    return (result.mcpServers || []).map((v: any) => ({ name: v.name, status: v.status || '已配置', tools: v.tools?.length || 0 }));
  }
  async capabilities(_device: string, id: string) { const s = this.state(id); await this.connect(s); return s.caps; }
  private offlineReason(error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (/项目目录不存在/.test(message)) return '项目目录已不存在，只能查看这段对话';
    if (/未启用/.test(message)) return '本机 ' + this.name + ' 已在设置中关闭，打开后才能继续对话';
    return this.name + ' 没有启动（' + (message || '未知原因') + '），只能查看历史';
  }
  async send(_device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    const s = this.state(id); await this.connect(s); if (s.running) throw new Error(this.name + ' 正在处理任务');
    if (this.managing.has(id)) throw new Error('正在管理此会话，请稍后重试');
    // Only switch when the user changed plan or permission; the launch mode (full access by default) stays otherwise.
    const permission = options?.permission || s.permission, plan = options?.plan ?? s.plan ?? false;
    if (permission !== s.permission || plan !== (s.plan ?? false)) {
      const mode = plan ? 'plan' : permission || 'default';
      await this.control(s, { subtype: 'set_permission_mode', mode }); s.permission = permission; s.plan = plan;
      this.emit(s, { type: 'model', permission: mode === 'plan' ? permission : mode });
    }
    if (options?.model) await this.control(s, { subtype: 'set_model', model: options.model });
    const content: any[] = [{ type: 'text', text: (options?.skill ? '/' + options.skill.name + ' ' : '') + text + textAttachments(options) }];
    for (const a of options?.attachments || []) if (a.mime.startsWith('image/')) content.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: a.data } });
    await s.process!.write({ type: 'user', uuid: messageId, session_id: id, message: { role: 'user', content }, parent_tool_use_id: null });
    s.running = true; s.fresh = false; this.appendMessage(s, { type: 'user', uuid: messageId, message: { content } }); this.snapshot(s); this.emit(s, { type: 'turn.started', turn: { turn_id: 'run:' + id, ordinal: s.turns.length, status: 'running', items: [] } }); return { accepted: true };
  }
  async abort(_device: string, id: string) { const s = this.state(id); await this.control(s, { subtype: 'interrupt' }); }
  async answer(_device: string, id: string, interaction: string, body: any) { const s = this.state(id), r = s.requests.get(interaction); if (!r) throw new Error('审批已失效'); await s.process!.write({ type: 'control_response', response: { subtype: 'success', request_id: interaction, response: body.decision === 'approved' ? { behavior: 'allow', updatedInput: r.input } : { behavior: 'deny', message: '用户拒绝了这次操作' } } }); s.requests.delete(interaction); this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: interaction }); }
  async older() { return { turns: [], has_more: false }; }
  suspend() { for (const s of this.states.values()) { clearTimeout(s.snapshotTimer); s.process?.close(); s.process = undefined; } }
}

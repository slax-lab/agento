import { streamProfiles, withControls, qwenFork } from './stream-profiles';
import { rewindClaude, toolAnswer, toolRequest } from './stream-controls';
import { MessageUsage } from './message-usage';
import type { Frame, Session, Turn } from './kimi';
import { embeddedImages } from './media';
import { claudeContext } from './context';
import {
  dispatchInstructions,
  noCapabilities,
  textAttachments,
  type AgentCapabilities,
  type SendOptions,
  type ChatAgent,
  type CreateOptions,
  type DeviceOptions,
  type MCPServer,
  type SessionAction,
} from './agent';
import type { ProcessTransport } from './stdio';
import { SDKSubagents } from './sdk-subagents';
import { claudeChanges } from './diff';
export { claudePermissions } from './stream-profiles';
type ClaudeIO = {
  catalogCwd?(): string;
  rename?: boolean;
  fork?(id: string, turn?: string): Promise<Session>;
  qwen?: boolean;
  available(): Promise<boolean>;
  process(cwd: string, args: string[]): Promise<ProcessTransport>;
  sessions(): Promise<Session[]>;
  history(id: string): Promise<any[]>;
  manage?(id: string, action: 'archive' | 'delete'): Promise<void>;
  uuid(): string;
};
type State = {
  suggestionReaders: Set<symbol>;
  model?: string;
  effort?: string;
  startedSuggestions?: boolean;
  goalFrame?: Frame;
  lastResult?: string;
  totals?: MessageUsage;
  children: SDKSubagents;
  session: Session;
  turns: Turn[];
  running: boolean;
  process?: ProcessTransport;
  start?: Promise<void>;
  listeners: Set<(f: Frame) => void>;
  status: Set<(s: string) => void>;
  caps: AgentCapabilities;
  requests: Map<string, any>;
  controls: Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >;
  fresh: boolean;
  mcpServers: MCPServer[];
  snapshotTimer?: ReturnType<typeof setTimeout>;
  permission?: string;
  plan?: boolean;
};
export class ClaudeClient implements ChatAgent {
  private states = new Map<string, State>();
  private managing = new Set<string>();
  private directories = new Map<string, string[]>();
  rememberProjects(id: string, roots: string[]) {
    this.directories.set(id, roots.slice(1));
  }
  private lastUsage = new Map<string, { usage: any; model: string; total?: number }>();
  private readonly profile;
  private readonly forkSession;
  constructor(private io: ClaudeIO) {
    this.profile = streamProfiles[io.qwen ? 'qwen' : 'claude'];
    this.forkSession = io.qwen
      ? (id: string, cwd: string, turn?: string) => qwenFork(io, id, cwd, turn)
      : io.fork
        ? (id: string, _cwd: string, turn?: string) => io.fork!(id, turn)
        : undefined;
  }
  private get name() {
    return this.profile.name;
  }
  private get permissions() {
    return this.profile.permissions;
  }
  remember(row: Session) {
    this.add(row);
  }
  get authorized() {
    return true;
  }
  restore() {
    return this.io.available();
  }
  readonly listsOffline = true;
  async devices() {
    return {
      devices: [
        {
          device_id: 'localhost',
          alias: '本机 · ' + this.name,
          status: (await this.io.available()) ? 'online' : 'offline',
        },
      ],
    };
  }
  private state(id: string) {
    const s = this.states.get(id);
    if (!s) throw new Error(this.name + ' 会话不存在，请刷新');
    return s;
  }
  private add(session: Session, fresh = false) {
    let s = this.states.get(session.id);
    if (!s) {
      s = {
        suggestionReaders: new Set(),
        children: new SDKSubagents(),
        session,
        fresh,
        mcpServers: [],
        turns: [],
        running: false,
        listeners: new Set(),
        status: new Set(),
        requests: new Map(),
        controls: new Map(),
        caps: {
          ...noCapabilities(),
          permissions: this.permissions,
          images: true,
          files: true,
          plan: true,
        },
      };
      this.states.set(session.id, s);
    }
    s.session = { ...s.session, ...session };
    return s;
  }
  async sessions(_device: string, cursor?: string) {
    const rows = await this.io.sessions();
    for (const row of rows) this.add(row);
    const at = Number(cursor) || 0;
    return {
      items: rows.slice(at, at + 50),
      has_more: rows.length > at + 50,
      next_page_token: rows.length > at + 50 ? String(at + 50) : undefined,
    };
  }
  async workspaceSkills(cwd: string) {
    const process = await this.io.process(cwd, this.profile.discovery);
    const caps = await withControls(process, this.io.uuid, (c) => this.profile.initialize(c, false, false));
    return caps.skills || [];
  }
  async deviceOptions(): Promise<DeviceOptions> {
    const actions: SessionAction[] = [];
    if (this.io.manage) actions.push('archive', 'delete');
    if (this.forkSession) actions.push('fork');
    if (this.io.rename) actions.push('rename');
    const options: DeviceOptions = {
      permissions: this.permissions,
      actions,
      models: [],
      workspace: true,
      multiProject: true,
      dispatch: true,
    };
    const cached = [...this.states.values()].find((s) => s.process && (s.caps.models.length || s.caps.goal));
    if (cached) Object.assign(options, { models: cached.caps.models, ...(cached.caps.goal && { goal: true }) });
    else if (this.io.catalogCwd && (await this.io.available())) {
      try {
        const process = await this.io.process(this.io.catalogCwd(), this.profile.discovery);
        const result = await withControls(process, this.io.uuid, (c) =>
          this.profile.initialize(c, false, true),
        );
        options.models = result.models;
        if (result.goal != null) options.goal = result.goal;
      } catch {
        options.note = this.name + ' 未返回模型列表，请检查客户端版本和授权';
      }
    }
    return options;
  }
  async sessionAction(_device: string, id: string, action: SessionAction, value?: string) {
    if (action === 'rename' && this.io.rename) {
      const s = this.state(id);
      const title = value?.trim();
      if (!title || title.length > 200 || s.fresh) throw Error('请先保存会话并填写有效标题');
      await this.connect(s);
      await this.control(s, { subtype: 'rename_session', title, source: 'host', session_id: id });
      s.session.title = title;
      return;
    }
    if (action === 'fork' && this.forkSession) {
      const s = this.state(id);
      if (s.running || this.managing.has(id) || s.fresh || !s.session.cwd)
        throw Error('请先等待当前对话保存完成');
      this.managing.add(id);
      try {
        const child = await this.forkSession(id, s.session.cwd, value);
        if (!child?.id || child.id === id || child.cwd !== s.session.cwd)
          throw Error(this.name + ' 未返回同项目的独立分叉会话');
        this.add(child);
        return child;
      } finally {
        this.managing.delete(id);
      }
    }
    if (!this.io.manage || (action !== 'archive' && action !== 'delete'))
      throw new Error(this.name + ' 未提供此会话操作');
    const s = this.state(id);
    if (s.running || this.managing.has(id)) throw new Error('请先停止当前任务，再管理此会话');
    this.managing.add(id);
    try {
      await s.start;
      if (s.running) throw new Error('请先停止当前任务，再管理此会话');
      clearTimeout(s.snapshotTimer);
      s.process?.close();
      s.process = undefined;
      if (!s.fresh) await this.io.manage(id, action);
      this.states.delete(id);
      this.lastUsage.delete(id);
      this.directories.delete(id);
    } finally {
      this.managing.delete(id);
    }
  }
  configureDispatch(session: string, servers: MCPServer[]) {
    const s =
      this.states.get(session) || this.add({ id: session, title: this.name + ' 对话', updated_at: '' });
    s.mcpServers = servers;
  }
  async createSession(_device: string, cwd: string, options?: CreateOptions) {
    const s = this.add(
      { id: this.io.uuid(), cwd, title: '新对话', updated_at: new Date().toISOString() },
      true,
    );
    s.permission = options?.permission;
    s.mcpServers = options?.mcpServers || [];
    if (options?.workspaceRoots) this.rememberProjects(s.session.id, options.workspaceRoots);
    return s.session;
  }
  private emit(s: State, frame: Frame) {
    for (const f of s.listeners) f({ session_id: s.session.id, agent_id: 'main', ...frame });
  }
  private snapshot(s: State) {
    this.emit(s, {
      type: 'turns',
      turns: [
        ...s.turns,
        ...(s.running
          ? [{ turn_id: 'run:' + s.session.id, ordinal: s.turns.length, status: 'running', items: [] }]
          : []),
      ],
      has_more: false,
    });
  }
  private control(s: State, request: any): Promise<any> {
    const id = this.io.uuid();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        s.controls.delete(id);
        reject(new Error(this.name + ' 控制请求超时'));
      }, 60000);
      s.controls.set(id, { resolve, reject, timer });
      void s.process!.write({ type: 'control_request', request_id: id, request }).catch((error) => {
        clearTimeout(timer);
        s.controls.delete(id);
        reject(error);
      });
    });
  }
  private readonly primaryReader = Symbol();
  setSuggestions(_device: string, id: string, enabled: boolean, reader = this.primaryReader) {
    if (!this.profile.suggestions) return;
    const s = this.states.get(id);
    if (!s) return;
    if (enabled) s.suggestionReaders.add(reader);
    else s.suggestionReaders.delete(reader);
    if (!s.suggestionReaders.size) s.lastResult = undefined;
    // Never interrupt a running turn. Apply changed launch options on the next idle send.
  }
  private async connect(s: State) {
    if (this.managing.has(s.session.id)) throw new Error('正在管理此会话，请稍后重试');
    if (s.start) return s.start;
    if (s.process) return;
    s.start = (async () => {
      if (!s.turns.length && !s.fresh)
        for (const row of await this.io.history(s.session.id)) {
          if (!this.receiveGoal(s, row)) this.appendMessage(s, row);
        }
      if (!(await this.io.available())) throw new Error('本机 Agent 未启用');
      const process = await this.io.process(s.session.cwd || '/', [
        s.fresh ? '--session-id' : '--resume',
        s.session.id,
        ...this.profile.folders(this.directories.get(s.session.id) || []),
        ...(s.mcpServers.length
          ? [
              '--append-system-prompt',
              dispatchInstructions,
              '--mcp-config',
              JSON.stringify({
                mcpServers: Object.fromEntries(
                  s.mcpServers.map((m) => [
                    m.name,
                    {
                      type: 'http',
                      url: m.url,
                      headers: Object.fromEntries(m.headers.map((h) => [h.name, h.value])),
                    },
                  ]),
                ),
              }),
            ]
          : []),
      ]);
      s.process = process;
      process.onMessage = (m) => {
        if (s.process === process) this.message(s, m);
      };
      process.onClose = (message) => {
        if (s.process !== process) return;
        this.clearRequests(s);
        s.process = undefined;
        s.running = false;
        for (const p of s.controls.values()) {
          clearTimeout(p.timer);
          p.reject(new Error(message));
        }
        s.controls.clear();
        for (const f of s.status) f(message);
      };
      s.startedSuggestions = s.suggestionReaders.size > 0;
      const caps = await this.profile.initialize(
        (request) => this.control(s, request),
        s.startedSuggestions,
        false,
      );
      Object.assign(s.caps, caps);
      // A fresh CLI process has lost all per-session overrides. Restore them
      // before accepting another prompt, including after changing suggestions.
      if (s.plan || s.permission)
        await this.control(s, { subtype: 'set_permission_mode', mode: s.plan ? 'plan' : s.permission });
      if (s.model) await this.control(s, { subtype: 'set_model', model: s.model });
      if (s.effort) await this.profile.setEffort((request) => this.control(s, request), s.effort);
      if (s.totals) this.emit(s, { type: 'usage', usage: s.totals.snapshot() });
      this.emit(s, { type: 'capabilities', capabilities: s.caps });
    })()
      .catch((error) => {
        s.process?.close();
        s.process = undefined;
        throw error;
      })
      .finally(() => {
        s.start = undefined;
      });
    return s.start;
  }
  watch(_device: string, id: string | undefined, frame: (f: Frame) => void, status: (v: string) => void) {
    if (!id) return () => {};
    const s = this.state(id);
    s.listeners.add(frame);
    s.status.add(status);
    let stopped = false;
    status(s.process ? '已连接' : '正在连接');
    // The transcript is a local file, so it shows even when the CLI cannot start (turned off in
    // settings, project folder gone); the reason becomes a read-only notice instead of a spinner.
    void this.connect(s).then(
      () => {
        if (!stopped) {
          this.emit(s, { type: 'read_only', reason: '' });
          if (s.goalFrame) this.emit(s, s.goalFrame);
          this.snapshot(s);
          status('已连接');
        }
      },
      (e) => {
        if (stopped) return;
        if (!s.turns.length) {
          status(e.message);
          return;
        }
        this.emit(s, { type: 'read_only', reason: this.offlineReason(e) });
        this.snapshot(s);
        status('已连接');
      },
    );
    return () => {
      stopped = true;
      s.listeners.delete(frame);
      s.status.delete(status);
      if (!s.listeners.size && !s.running) {
        s.process?.close();
        s.process = undefined;
        s.turns = [];
        s.totals = undefined;
        s.children = new SDKSubagents();
      }
    };
  }
  private receiveGoal(s: State, m: Frame) {
    const goal = this.profile.goalEvent?.(m);
    if (goal) {
      s.goalFrame = goal;
      this.emit(s, goal);
    }
    return !!goal;
  }
  private appendMessage(s: State, m: any) {
    if (m.type === 'assistant' && m.message?.usage) {
      (s.totals ??= new MessageUsage()).record(m.message.id || m.uuid, m.message.usage);
      this.emit(s, {
        type: 'message.usage',
        message_id: m.message.id || m.uuid,
        model: m.message.model,
        usage: m.message.usage,
        timestamp: m.timestamp,
      });
      const old = this.lastUsage.get(s.session.id);
      this.lastUsage.set(s.session.id, {
        usage: m.message.usage,
        model: m.message.model,
        total: old && old.model === m.message.model ? old.total : undefined,
      });
    }
    m = s.children.consume(m, s.turns);
    const content = m?.message?.content;
    if (!content) return;
    const id = m.uuid || m.message?.id || this.io.uuid();
    if (s.turns.some((t) => t.turn_id === id)) return;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    const items = blocks.map((b: any, i: number) => {
      if (b.type === 'image') {
        const images = embeddedImages({ content: [b] });
        if (images.length)
          return {
            item_id: id + ':' + i,
            type: m.type === 'user' ? 'user_message' : 'assistant_message',
            text: '',
            images,
            status: 'ended',
          };
      }
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        const images = embeddedImages(b);
        if (images.length)
          return {
            item_id: id + ':' + i,
            type: 'tool_call',
            name: '工具结果',
            images,
            output: b.content
              .map((part: any) => part.text)
              .filter(Boolean)
              .join('\n'),
            status: b.is_error ? 'failed' : 'ended',
          };
      }
      return {
        item_id: id + ':' + i,
        type:
          b.type === 'tool_use'
            ? 'tool_call'
            : b.type === 'tool_result'
              ? 'tool_call'
              : b.type === 'thinking'
                ? 'reasoning'
                : m.type === 'user'
                  ? 'user_message'
                  : 'assistant_message',
        text: b.text || b.thinking || (b.type === 'image' ? '[图片]' : ''),
        name: b.name || '工具结果',
        input_text: b.input ? JSON.stringify(b.input, null, 2) : '',
        output:
          b.type === 'tool_result'
            ? typeof b.content === 'string'
              ? b.content
              : JSON.stringify(b.content)
            : '',
        status: 'ended',
      };
    });
    // Edit / MultiEdit / Write carry enough to show a per-file diff.
    blocks.forEach((b: any, i: number) => {
      if (b.type === 'tool_use') {
        if (b.id) Object.assign(items[i], { toolCallId: b.id, input: b.input, status: 'running' });
        const changes = claudeChanges(
          ({ write_file: 'Write', edit: 'Edit' } as Record<string, string>)[b.name] || b.name,
          b.input,
        );
        if (changes.length)
          Object.assign(items[i], {
            type: 'file_change',
            changes,
            ...(b.id && { toolCallId: b.id, status: 'running' }),
          });
      } else if (b.type === 'tool_result' && b.tool_use_id) {
        const call = s.turns
          .findLast((t) => t.items.some((x) => x.toolCallId === b.tool_use_id))
          ?.items.find((x) => x.toolCallId === b.tool_use_id);
        if (call) {
          const failed = !!(b.is_error || b.content?.error);
          Object.assign(call, { status: 'ended', outcome: failed ? 'failed' : 'completed' });
          if (failed) {
            call.type = 'tool_call';
            delete call.changes;
          }
        }
      }
    });
    s.turns.push({ turn_id: id, ordinal: s.turns.length, status: 'ended', items });
  }
  private clearRequests(s: State) {
    for (const interaction_id of s.requests.keys())
      this.emit(s, { type: 'interaction', status: 'resolved', interaction_id });
    s.requests.clear();
  }
  private message(s: State, m: any) {
    if (m.type === 'control_cancel_request' && s.requests.delete(m.request_id)) {
      this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: m.request_id });
      return;
    }
    if (
      this.profile.strictSession &&
      m.session_id &&
      m.session_id !== s.session.id &&
      !m.parent_tool_use_id &&
      m.type !== 'control_response'
    )
      return;
    if (
      m.type === 'system' &&
      m.subtype === 'session_title_changed' &&
      typeof m.title === 'string' &&
      m.title.trim()
    ) {
      s.session.title = m.title.trim();
      this.emit(s, { type: 'session.title', title: s.session.title });
    }
    if (
      m.type === 'prompt_suggestion' &&
      s.suggestionReaders.size &&
      s.lastResult &&
      !s.running &&
      !m.parent_tool_use_id
    ) {
      this.emit(s, { type: 'prompt_suggestion', turn_id: s.lastResult, text: m.suggestion });
      s.lastResult = undefined;
      return;
    }
    if (m.type === 'result' && m.parent_tool_use_id) return;
    if (m.type === 'result') this.clearRequests(s);
    if (m.type === 'result' && m.is_error) {
      for (const p of s.controls.values()) {
        clearTimeout(p.timer);
        p.reject(Error(this.name + ' 初始化或控制失败，请检查授权和模型'));
      }
      s.controls.clear();
    }
    if (m.type === 'result') {
      const last = this.lastUsage.get(s.session.id);
      if (last && this.profile.reportContextOnResult) {
        last.total = m.modelUsage?.[last.model]?.contextWindow ?? last.total;
        const usage = claudeContext(last.usage, last.total);
        this.emit(s, {
          type: 'context',
          context_tokens: usage?.used,
          max_context_tokens: usage?.total,
          estimated: true,
        });
      }
    }
    if (m.type === 'control_response') {
      const r = m.response,
        p = s.controls.get(r.request_id);
      if (p) {
        clearTimeout(p.timer);
        s.controls.delete(r.request_id);
        if (r.subtype === 'error') p.reject(new Error(r.error));
        else p.resolve(r.response || {});
      }
      return;
    }
    if (m.type === 'control_request') {
      const r = m.request || {};
      if (r.subtype !== 'can_use_tool') {
        void s.process?.write({
          type: 'control_response',
          response: {
            subtype: 'error',
            request_id: m.request_id,
            error: 'Unsupported client control request',
          },
        });
        return;
      }
      s.requests.set(m.request_id, r);
      this.emit(s, {
        type: 'interaction',
        status: 'pending',
        interaction_id: m.request_id,
        ...toolRequest(r),
      });
      return;
    }
    if (!m.parent_tool_use_id && m.session_id === s.session.id && this.receiveGoal(s, m)) return;
    if (m.type === 'assistant' || m.type === 'user') {
      s.turns = s.turns.filter((t) => t.turn_id !== 'stream');
      this.appendMessage(s, m);
      this.snapshot(s);
    }
    if (m.type === 'system' && !s.children.consume(m, s.turns)) this.snapshot(s);
    if (!m.parent_tool_use_id && m.type === 'stream_event' && m.event?.type === 'content_block_delta') {
      let turn = s.turns.find((t) => t.turn_id === 'stream');
      if (!turn) {
        turn = {
          turn_id: 'stream',
          ordinal: s.turns.length,
          items: [{ item_id: 'stream:answer', type: 'assistant_message', text: '' }],
        };
        s.turns.push(turn);
      }
      turn.items[0].text += m.event.delta?.text || '';
      if (!s.snapshotTimer)
        s.snapshotTimer = setTimeout(() => {
          s.snapshotTimer = undefined;
          this.snapshot(s);
        }, 100);
    }
    if (m.type === 'result' && !m.parent_tool_use_id) {
      clearTimeout(s.snapshotTimer);
      s.snapshotTimer = undefined;
      s.fresh = false;
      s.running = false;
      // A failed invocation can leave a partial delta without a final message.
      s.turns = s.turns.filter((turn) => turn.turn_id !== 'stream');
      const tail = s.turns.at(-1);
      if (tail) tail.outcome = m.is_error ? 'failed' : 'completed';
      this.snapshot(s);
      this.emit(s, {
        type: 'usage',
        usage: { costUSD: m.total_cost_usd, durationMs: m.duration_ms, ...m.usage, ...s.totals?.snapshot() },
      });
      if (tail) {
        s.lastResult =
          !m.is_error && tail.items.some((i) => i.type === 'assistant_message') ? tail.turn_id : undefined;
        this.emit(s, { type: 'turn.ended', turn: tail });
      }
      if (m.is_error)
        this.emit(s, {
          type: 'turns.failed',
          msg: (m.errors || [m.error?.message]).join('\n') || m.result || this.name + ' 执行失败',
        });
    }
    if (m.type === 'system' && m.subtype === 'api_retry' && [401, 403].includes(m.error_status)) {
      this.emit(s, {
        type: 'turns.failed',
        msg: this.name + ' 登录或模型配置失效（' + m.error_status + '），请在官方 CLI 重新登录后重试',
      });
      void this.control(s, { subtype: 'interrupt' }).catch(() => {});
    }
    if (m.type === 'assistant' && m.error === 'authentication_failed') {
      this.emit(s, { type: 'turns.failed', msg: this.name + ' CLI 未登录，请在设置里登录后重试' });
      void this.control(s, { subtype: 'interrupt' }).catch(() => {});
      return;
    }
    if (
      m.type === 'system' &&
      typeof m.permissionMode === 'string' &&
      m.permissionMode !== 'plan' &&
      (m.subtype === 'init' || m.subtype === 'status')
    ) {
      if (m.permissionMode !== s.permission) {
        s.permission = m.permissionMode;
        this.emit(s, { type: 'model', permission: m.permissionMode });
      }
    }
    if (m.type === 'system' && m.subtype === 'init') {
      const named = (v: any) =>
        typeof v === 'string'
          ? { name: v, description: '' }
          : { name: String(v?.name ?? ''), description: String(v?.description ?? '') };
      const skills = [...(m.slash_commands || []), ...(Array.isArray(m.skills) ? m.skills : [])]
        .map(named)
        .filter((k: any) => k.name && !['goal', this.profile.compactCommand?.slice(1)].includes(k.name));
      if (skills.length || !this.profile.retainCommands)
        s.caps.skills = skills.filter(
          (k: any, i: number) => skills.findIndex((o: any) => o.name === k.name) === i,
        );
      if (!s.caps.models.length && typeof m.model === 'string' && m.model)
        s.caps.models = [{ id: m.model, name: m.model }];
      this.emit(s, { type: 'capabilities', capabilities: s.caps });
    }
  }
  private async loadContext(s: State) {
    const result = await this.profile.context((request) => this.control(s, request));
    this.emit(s, {
      type: 'context',
      context_tokens: result.tokens.used,
      max_context_tokens: result.tokens.max,
      estimated: result.estimated,
    });
    return result;
  }
  async revert(_device: string, id: string, target: string, tail: string) {
    const s = this.state(id);
    await this.connect(s);
    if (!s.caps.rollback) throw Error('当前版本未提供 Claude Code 会话撤回');
    if (s.running || s.requests.size || this.managing.has(id))
      throw Error('请先停止当前任务并处理待确认的问题');
    this.managing.add(id);
    try {
      const messages = await this.io.history(id);
      if (messages.at(-1)?.uuid !== tail || !messages.some((m) => m.uuid === target && m.type === 'user'))
        throw Error('对话已变化，请重新选择撤回位置');
      await rewindClaude((request) => this.control(s, request), target);
      const index = s.turns.findIndex((t) => t.turn_id === target);
      s.turns = index < 0 ? [] : s.turns.slice(0, index);
      s.lastResult = undefined;
      this.lastUsage.delete(id);
      s.totals = undefined;
      s.children = new SDKSubagents();
      this.snapshot(s);
    } finally {
      this.managing.delete(id);
    }
  }
  async native(_device: string, id: string, _cwd: string, req: import('./session-native').NativeRequest) {
    const s = this.state(id);
    await this.connect(s);
    if (!s.caps.nativeActions?.includes(req.op)) throw Error('未提供此原生操作');
    if (this.profile.workflow && ['workflow', 'enableWorkflow', 'disableWorkflow'].includes(req.op)) {
      if (req.op !== 'workflow' && (s.running || s.requests.size))
        throw Error('请等待当前任务结束再切换工作流');
      return this.profile.workflow((request) => this.control(s, request), req.op);
    }
    if (req.op === 'dailyUsage') {
      const { summary, range } = await this.control(s, { subtype: 'get_usage_info', range: 'today' });
      if (range !== 'today' || !Number.isFinite(summary?.totalTokens)) throw Error('未返回今日用量');
      return {
        model: 'Qwen Code 今日全部会话',
        input: summary.inputTokens,
        output: summary.outputTokens,
        reasoning: summary.thoughtsTokens,
        calls: summary.requests,
        cached: summary.cachedTokens,
      };
    }
    return this.loadContext(s);
  }
  async mcpStatus(_device: string, id: string) {
    const s = this.state(id);
    await this.connect(s);
    return this.profile.mcp((request) => this.control(s, request));
  }
  async capabilities(_device: string, id: string) {
    const s = this.state(id);
    await this.connect(s);
    return s.caps;
  }
  private offlineReason(error: unknown) {
    const message = error instanceof Error ? error.message : '';
    if (/项目目录不存在/.test(message)) return '项目目录已不存在，只能查看这段对话';
    if (/未启用/.test(message)) return '本机 ' + this.name + ' 已在设置中关闭，打开后才能继续对话';
    return this.name + ' 没有启动（' + (message || '未知原因') + '），只能查看历史';
  }
  async compact(device: string, id: string, instruction?: string) {
    const s = this.state(id);
    await this.connect(s);
    if (!this.profile.compactCommand || !s.caps.compact) throw Error(this.name + ' 未提供压缩命令');
    if (s.requests.size) throw Error('请先处理当前审批或问题');
    if (instruction && instruction.length > 2000) throw Error('压缩说明不能超过 2000 字');
    return this.send(
      device,
      id,
      [this.profile.compactCommand, instruction?.trim()].filter(Boolean).join(' '),
      this.io.uuid(),
    );
  }
  async send(_device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    const s = this.state(id);
    if (
      s.process &&
      !s.running &&
      !s.requests.size &&
      !s.controls.size &&
      !s.start &&
      !this.managing.has(id) &&
      Boolean(s.suggestionReaders.size) !== s.startedSuggestions
    ) {
      const old = s.process;
      s.process = undefined;
      old.close();
    }
    await this.connect(s);
    if (s.running) throw new Error(this.name + ' 正在处理任务');
    if (options?.goal && !s.caps.goal) throw Error(this.name + ' 未提供持续目标');
    const prompt = this.profile.prompt?.(text, options) ?? text;
    s.lastResult = undefined;
    if (this.managing.has(id)) throw new Error('正在管理此会话，请稍后重试');
    // Only switch when the user changed plan or permission; the launch mode (full access by default) stays otherwise.
    const permission = options?.permission || s.permission,
      plan = options?.plan ?? s.plan ?? false;
    if (permission !== s.permission || plan !== (s.plan ?? false)) {
      const mode = plan ? 'plan' : permission || 'default';
      await this.control(s, { subtype: 'set_permission_mode', mode });
      s.permission = permission;
      s.plan = plan;
      this.emit(s, { type: 'model', permission: mode === 'plan' ? permission : mode });
    }
    if (options?.model && options.model !== s.model) {
      await this.control(s, { subtype: 'set_model', model: options.model });
      s.model = options.model;
      s.effort = undefined;
    }
    if (options?.effort) {
      const model = s.caps.models.find((m) => (s.model ? m.id === s.model : m.isDefault));
      if (!model?.efforts?.includes(options.effort)) throw Error('当前模型未提供该推理强度');
      await this.profile.setEffort((request) => this.control(s, request), options.effort);
      s.effort = options.effort;
      this.emit(s, { type: 'model', model: model.id, effort: options.effort });
    }
    const content: any[] = [
      {
        type: 'text',
        text: (options?.skill ? '/' + options.skill.name + ' ' : '') + prompt + textAttachments(options),
      },
    ];
    for (const a of options?.attachments || [])
      if (a.mime.startsWith('image/'))
        content.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: a.data } });
    await s.process!.write({
      type: 'user',
      uuid: messageId,
      session_id: id,
      message: { role: 'user', content },
      parent_tool_use_id: null,
    });
    s.running = true;
    s.fresh = false;
    this.appendMessage(s, {
      type: 'user',
      uuid: messageId,
      message: { content: options?.goal ? [{ type: 'text', text: options.goal }] : content },
    });
    this.snapshot(s);
    this.emit(s, {
      type: 'turn.started',
      turn: { turn_id: 'run:' + id, ordinal: s.turns.length, status: 'running', items: [] },
    });
    return { accepted: true };
  }
  async abort(_device: string, id: string) {
    const s = this.state(id);
    await this.control(s, { subtype: 'interrupt' });
  }
  async answer(_device: string, id: string, interaction: string, body: any) {
    const s = this.state(id),
      r = s.requests.get(interaction);
    if (!r) throw new Error('审批已失效');
    await s.process!.write({
      type: 'control_response',
      response: { subtype: 'success', request_id: interaction, response: toolAnswer(r, body) },
    });
    s.requests.delete(interaction);
    this.emit(s, { type: 'interaction', status: 'resolved', interaction_id: interaction });
  }
  async older() {
    return { turns: [], has_more: false };
  }
  suspend() {
    for (const s of this.states.values()) {
      clearTimeout(s.snapshotTimer);
      s.process?.close();
      s.process = undefined;
    }
  }
}

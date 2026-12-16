import {
  request,
  approval,
  content,
  events,
  HTTPError,
  type Message,
  page,
  pathId,
  reason,
  Rest,
  row,
  transcript,
  type View,
} from './base';
import type { SendOptions } from '@agento/core/agent';

const directory = (cwd: string) => '?directory=' + encodeURIComponent(cwd);
const session = (id: string) => '/session/' + pathId(id);

export class OpenCode extends Rest {
  private dirs = new Map<string, string>();
  private pending = new Map<string, Map<string, any>>();
  private waiting = new Map<string, number>();
  private catalog?: { until: number; value: Promise<import('@agento/core/agent').DeviceOptions> };
  protected get headers(): Record<string, string> {
    return this.config.token
      ? { Authorization: 'Basic ' + Buffer.from('opencode:' + this.config.token).toString('base64') }
      : {};
  }
  private convert(s: any) {
    const item = row(s.id, s.title, s.time?.updated, s.directory);
    this.dirs.set(s.id, s.directory);
    return item;
  }
  async list() {
    const list = await this.http('/session');
    return page(list.filter((s: any) => !s.time?.archived).map((s: any) => this.convert(s)));
  }
  async options() {
    if (this.catalog && this.catalog.until > Date.now()) return this.catalog.value;
    const value = this.models();
    this.catalog = { value, until: Date.now() + 60000 };
    void value.catch(() => {
      this.catalog = undefined;
    });
    return value;
  }
  private async models() {
    const providers = await this.http('/provider');
    const models = providers.all
      .filter((p: any) => providers.connected.includes(p.id))
      .flatMap((p: any) =>
        Object.values(p.models).map((m: any) => ({ id: p.id + '/' + m.id, name: m.name || m.id, group: p.name })),
      );
    return { ...(await super.options()), models };
  }
  async create(cwd: string) {
    return this.convert(await this.http('/session' + directory(cwd), {}));
  }
  private query(id: string) {
    const cwd = this.dirs.get(id);
    return cwd ? directory(cwd) : '';
  }
  protected interval(id: string, active: boolean) {
    return super.interval(id, active || (this.waiting.get(id) || 0) > Date.now());
  }
  async read(id: string, signal: AbortSignal) {
    const q = this.query(id);
    const [messages, permissions, questions] = await Promise.all([
      this.http(session(id) + '/message' + q, undefined, signal),
      ...['/permission', '/question'].map((path) => this.http(path + q, undefined, signal).catch(() => null)),
    ]);
    const frame = this.views.get(id)?.v.frame;
    const pending = this.pending.get(id) || new Map();
    this.pending.set(id, pending);
    for (const [kind, requests] of [
      ['approval', permissions],
      ['question', questions],
    ] as const) {
      if (!Array.isArray(requests)) continue;
      for (const [key, old] of pending)
        if (old.kind === kind && !requests.some((r) => r.id === key && r.sessionID === id)) {
          pending.delete(key);
          frame?.({ type: 'interaction', interaction_id: key, status: 'resolved' });
        }
      for (const r of requests)
        if (r.sessionID === id && !pending.has(r.id)) {
          const event =
            kind === 'question'
              ? {
                  type: 'interaction',
                  interaction_id: r.id,
                  status: 'pending',
                  kind,
                  request: {
                    questions: r.questions.map((o: any, i: number) => ({
                      id: String(i),
                      title: o.question,
                      options: o.options,
                      multi_select: o.multiple,
                      allow_other: o.custom,
                    })),
                  },
                }
              : approval(r.id, r.permission, (r.patterns || []).join('\n'));
          pending.set(r.id, event);
          frame?.(event);
        }
    }
    const latest = messages.findLast((m: any) => m.info.role === 'user')?.info;
    if (latest?.model?.providerID && latest.model.modelID)
      this.views.get(id)?.v.frame({ type: 'model', model: latest.model.providerID + '/' + latest.model.modelID });
    return messages.flatMap(({ info, parts }: any) => {
      const out: Message[] = [];
      for (const part of parts) {
        if (part.type === 'text' && !part.ignored && !part.synthetic) {
          const last = out.at(-1);
          if (last?.role === info.role) last!.text += part.text;
          else out.push({ id: part.id || info.id, role: info.role, text: part.text });
        }
        if (part.type === 'tool')
          out.push({
            id: part.id,
            role: 'tool',
            name: part.tool,
            text: part.state?.output || part.state?.error || '',
            running: part.state?.status === 'running',
          });
      }
      if (info.role === 'assistant' && !info.time?.completed) {
        if (out.length) out.at(-1)!.running = true;
        else out.push({ role: 'assistant', id: info.id, text: '', running: true });
      }
      return out;
    });
  }
  async open(id: string, v: View) {
    v.signal.addEventListener(
      'abort',
      () => {
        this.pending.delete(id);
        this.waiting.delete(id);
      },
      { once: true },
    );
    await super.open(id, v);
  }
  async answer(id: string, key: string, body: any) {
    const event = this.pending.get(id)?.get(key);
    if (!event) throw Error('请求已失效');
    const request = pathId(key);
    if (event.kind === 'approval')
      await this.http('/permission/' + request + '/reply' + this.query(id), {
        reply: body.decision === 'approved' ? 'once' : 'reject',
      });
    else {
      const answers = event.request.questions.map((q: any) => {
        const a = body.answers?.[q.id];
        return a?.option_ids
          ? [...a.option_ids, ...(a.other_text ? [a.other_text] : [])]
          : [a?.option_id ?? a?.text].filter(Boolean);
      });
      const skip = answers.every((a: string[]) => !a.length);
      await this.http(
        '/question/' + request + (skip ? '/reject' : '/reply') + this.query(id),
        skip ? {} : { answers },
      );
    }
    this.pending.get(id)?.delete(key);
    this.refresh(id);
  }
  async send(id: string, text: string, _message: string, o?: SendOptions) {
    const [providerID, ...model] = o?.model?.split('/') || [];
    await this.http(session(id) + '/prompt_async' + this.query(id), {
      parts: [{ type: 'text', text }],
      ...(providerID && { model: { providerID, modelID: model.join('/') } }),
    });
    this.waiting.set(id, Date.now() + 30000);
    this.refresh(id);
  }
  async abort(id: string) {
    await this.http(session(id) + '/abort' + this.query(id), {});
    this.refresh(id);
  }
}

function append(messages: Message[], u: any) {
  if (!u) return;
  const kind = u.sessionUpdate;
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    let m = messages.findLast((m) => m.id === u.toolCallId);
    if (!m) {
      m = { role: 'tool', id: u.toolCallId, name: u.title || u.kind || '工具', text: '' };
      messages.push(m);
    }
    if (u.title) m.name = u.title;
    if (u.content) m.text = u.content.map((part: any) => content(part.content)).join('\n');
    m.running = ['pending', 'in_progress'].includes(u.status);
    return;
  }
  const role = kind === 'user_message_chunk' ? 'user' : kind === 'agent_message_chunk' ? 'assistant' : null;
  if (!role) return;
  const text = content(u.content);
  if (!text) return;
  const last = messages.at(-1);
  if (last?.role === role && (!u.messageId || u.messageId === last.id)) last.text += text;
  else messages.push({ id: u.messageId, role, text });
}

export class Qwen extends Rest {
  private dirs = new Map<string, { cwd: string; workspace?: string }>();
  private created = new Set<string>();
  private live = new Map<string, AbortController>();
  private pending = new Map<string, Map<string, any>>();
  private features = new Set<string>();
  private async capabilities() {
    const c = await this.http('/capabilities');
    this.features = new Set(c.features);
    return c;
  }
  async options() {
    const c = await this.capabilities();
    return {
      ...(await super.options()),
      projects: c.workspaces?.filter((w: any) => w.trusted).map((w: any) => w.cwd) || [],
    };
  }
  async list(cursor?: string) {
    if (!this.features.size) await this.capabilities();
    const p = await this.http('/sessions/catalog', {
      workspaces: cursor ? JSON.parse(cursor) : 'all',
      options: { size: 100, archiveState: 'active' },
    });
    const next: any[] = [];
    const items = p.workspaces.flatMap((w: any) => {
      if (!Array.isArray(w.sessions)) {
        if (p.workspaces.some((peer: any) => Array.isArray(peer.sessions))) return [];
        throw Error('无法读取 Qwen Code 工作区');
      }
      if (w.nextCursor) next.push({ workspace: w.workspaceId, cursor: w.nextCursor });
      return w.sessions.map((s: any) => {
        const cwd = s.workspaceCwd || w.cwd;
        this.dirs.set(s.sessionId, { cwd, workspace: w.workspaceId });
        return {
          ...row(s.sessionId, s.displayName || s.title, s.updatedAt || s.createdAt, cwd),
          user_message_at: s.lastUserPromptAt,
          activity: s.hasActivePrompt ? 'turn' : undefined,
          pending_interaction: s.isWaitingForPermission
            ? 'approval'
            : s.isWaitingForUserQuestion
              ? 'question'
              : undefined,
          last_prompt: s.lastUserPrompt,
        };
      });
    });
    return page(items, next.length ? JSON.stringify(next) : undefined);
  }
  async create(cwd: string) {
    const s = await this.http('/session', { cwd, sessionScope: 'thread' });
    if (s.attached || this.dirs.has(s.sessionId)) throw Error('Qwen 返回了已有会话，已停止发送');
    this.created.add(s.sessionId);
    this.dirs.set(s.sessionId, { cwd: s.workspaceCwd || cwd });
    return row(s.sessionId, '新对话', Date.now(), s.workspaceCwd || cwd);
  }
  async read(id: string, signal: AbortSignal) {
    const workspace = this.dirs.get(id)?.workspace;
    const prefix =
      workspace && this.features.has('workspace_persisted_transcript') ? '/workspaces/' + pathId(workspace) : '';
    const messages: Message[] = [];
    let cursor = '';
    do {
      let result;
      try {
        result = await this.http(
          prefix + session(id) + '/transcript?limit=500' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
          undefined,
          signal,
        );
      } catch (e) {
        if (e instanceof HTTPError && e.status === 404 && this.created.has(id) && !cursor) return [];
        throw e;
      }
      if (result.partial || (result.hasMore && (!result.nextCursor || result.nextCursor === cursor)))
        throw Error('Qwen 返回的历史不完整');
      for (const event of result.events) append(messages, event.data?.update || event.data);
      cursor = result.nextCursor;
    } while (cursor);
    this.created.delete(id);
    return messages;
  }
  async open(id: string, v: View) {
    this.pending.set(id, new Map());
    v.signal.addEventListener(
      'abort',
      () => {
        this.live.get(id)?.abort();
        this.pending.delete(id);
      },
      { once: true },
    );
    await super.open(id, v);
    if (!v.signal.aborted && this.features.has('session_status')) {
      try {
        const s = await this.http(session(id) + '/status', undefined, v.signal);
        if (s.hasActivePrompt || s.pendingInteractionCount) await this.subscribe(id);
      } catch {
        /* persisted-only sessions have no active EventBus */
      }
    }
  }
  private async subscribe(id: string, after?: number, promptId?: string, prior: Message[] = []) {
    const view = this.views.get(id)?.v;
    if (!view || view.signal.aborted || this.live.has(id)) return;
    const controller = new AbortController();
    this.live.set(id, controller);
    const messages: Message[] = [];
    let latest = '',
      timer: ReturnType<typeof setTimeout> | undefined;
    const emit = () => {
      timer = undefined;
      if (controller.signal.aborted || !messages.length) return;
      const signature = JSON.stringify(messages.at(-1));
      if (signature === latest) return;
      latest = signature;
      const display = transcript([...prior, ...messages]);
      const active = display.turns.at(-1);
      if (active) {
        active.status = 'running';
        view.frame(display);
      }
    };
    try {
      const res = await request(
        this.config.url + session(id) + '/events',
        { ...this.headers, ...(after != null && { 'Last-Event-ID': String(after) }) },
        controller.signal,
        undefined,
        true,
      );
      void events(res, (event, envelope) => {
        const u = envelope.data || envelope;
        if (promptId && envelope.promptId && envelope.promptId !== promptId) return;
        if (event === 'session_update' && promptId) {
          append(messages, u.update || u);
          if (!timer) timer = setTimeout(emit, 60);
        }
        if (event === 'permission_request') {
          const allow = u.options?.find((o: any) => o.kind === 'allow_once')?.optionId;
          this.pending.get(id)?.set(u.requestId, allow);
          view.frame(
            approval(
              u.requestId,
              u.toolCall?.title || '工具调用',
              JSON.stringify(u.toolCall?.rawInput || {}),
              !!allow,
            ),
          );
        }
        if (event === 'permission_resolved' || event === 'permission_response') {
          this.pending.get(id)?.delete(u.requestId);
          view.frame({ type: 'interaction', status: 'resolved', interaction_id: u.requestId });
        }
        if (['turn_complete', 'turn_error', 'session_closed'].includes(event)) {
          if (event === 'turn_error') view.frame({ type: 'turns.failed', msg: 'Qwen Code 执行失败' });
          clearTimeout(timer);
          emit();
          controller.abort();
        }
      })
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer);
          if (this.live.get(id) === controller) this.live.delete(id);
          this.refresh(id);
        });
    } catch (e) {
      this.live.delete(id);
      throw e;
    }
  }
  protected interval(id: string, active: boolean) {
    return super.interval(id, active || this.live.has(id));
  }
  async send(id: string, text: string) {
    const path = session(id);
    const status = await this.http(path + '/status').catch((e) => {
      if (e instanceof HTTPError && e.status === 404) return null;
      throw e;
    });
    if (status?.hasActivePrompt) throw Error('上一轮仍在运行');
    if (!status) {
      const cwd = this.dirs.get(id)?.cwd;
      if (!cwd) throw Error('请刷新 Qwen 项目列表');
      const r = await this.http(path + '/resume', { cwd });
      if (r.sessionId !== id) throw Error('Qwen 未恢复指定对话，已停止发送');
    }
    const prior = this.views.get(id)?.messages || [];
    const r = await this.http(path + '/prompt', { prompt: [{ type: 'text', text }] });
    void this.subscribe(id, r.lastEventId, r.promptId, prior).catch(() => this.refresh(id));
    return { prompt_id: r.promptId };
  }
  async abort(id: string) {
    await this.http(session(id) + '/cancel', {});
    this.refresh(id);
  }
  async answer(id: string, key: string, body: any) {
    const pending = this.pending.get(id);
    if (!pending?.has(key)) throw Error('审批已过期');
    const allow = body.decision === 'approved';
    const optionId = pending.get(key);
    if (allow && !optionId) throw Error('无法单次批准');
    await this.http(session(id) + '/permission/' + pathId(key), {
      outcome: allow ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
    });
    pending.delete(key);
  }
}

export class Hermes extends Rest {
  private running = new Map<string, { id?: string; history: Message[]; pending?: string }>();
  private convert(s: any) {
    return row(s.id, s.title || s.preview, s.last_active || s.started_at);
  }
  async list(cursor = '0') {
    const r = await this.http('/api/sessions?limit=100&offset=' + encodeURIComponent(cursor));
    return page(
      r.data.filter((s: any) => !s.archived && !s.hidden).map((s: any) => this.convert(s)),
      r.has_more ? String(Number(cursor) + 100) : undefined,
    );
  }
  async create() {
    return this.convert((await this.http('/api/sessions', {})).session);
  }
  async read(id: string, signal: AbortSignal) {
    const live = this.running.get(id);
    if (live) return live.history;
    const messages: Message[] = [];
    for (let offset = 0; ; offset += 200) {
      const p = await this.http(
        '/api/sessions/' + pathId(id) + '/messages?include_compacted=true&order=oldest&limit=200&offset=' + offset,
        undefined,
        signal,
      );
      messages.push(
        ...p.data.map((m: any) => ({ role: m.role, text: content(m.content), id: m.id, name: m.tool_name })),
      );
      if (p.data.length < 200) return messages;
    }
  }
  async send(id: string, text: string, key: string) {
    if (this.running.has(id)) throw Error('上一轮仍在运行');
    const history = await this.read(id, this.life.signal);
    const reply = { role: 'assistant', text: '', id: key + '-reply', running: true };
    history.push({ role: 'user', text, id: key }, reply);
    const task = { history, id: '', pending: '' };
    this.running.set(id, task);
    let res: Response;
    try {
      res = await this.http(
        '/api/sessions/' + pathId(id) + '/chat/stream',
        { input: text },
        this.life.signal,
        true,
      );
    } catch (e) {
      this.running.delete(id);
      throw e;
    }
    const frame = (event: any) => this.views.get(id)?.v.frame(event);
    let completed = false;
    frame(transcript(history));
    void events(res, (type, data) => {
      if (data.run_id) task.id = data.run_id;
      if (type === 'approval.request') {
        task.pending = data.run_id;
        frame(approval(data.run_id, 'Hermes', data.command || data.description || '', !data.smart_denied));
      }
      if (type === 'assistant.delta') reply.text += data.delta || '';
      else if (type === 'assistant.completed') {
        reply.text = data.content || reply.text;
        reply.running = false;
      } else if (type === 'error' || type === 'run.failed') throw Error('Hermes 执行失败');
      else if (type === 'done') completed = true;
      else return;
      frame(transcript(history));
    })
      .then(() => {
        if (!completed) throw Error('Hermes 事件流中断');
      })
      .catch((e) => frame({ type: 'turns.failed', msg: reason(e) }))
      .finally(() => {
        if (task.pending) frame({ type: 'interaction', status: 'resolved', interaction_id: task.pending });
        this.running.delete(id);
        this.refresh(id);
      });
  }
  async abort(id: string) {
    const run = this.running.get(id)?.id;
    if (!run) throw Error('没有可停止的运行');
    await this.http('/v1/runs/' + pathId(run) + '/stop', {});
  }
  async answer(id: string, key: string, body: any) {
    const task = this.running.get(id);
    if (!task || task.pending !== key) throw Error('审批已过期');
    await this.http('/v1/runs/' + pathId(key) + '/approval', {
      choice: body.decision === 'approved' ? 'once' : 'deny',
    });
    task.pending = undefined;
  }
}

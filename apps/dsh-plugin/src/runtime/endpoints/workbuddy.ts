import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { ACPClient } from '@agento/core/acp';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { Connector, content, events, page, pathId, request, Rest, row, transcript, type View } from './base';

function data(response: any) {
  if (response.code != null && Number(response.code) !== 0)
    throw Error('WorkBuddy 请求失败，请检查访问令牌及应用权限');
  return response.data ?? response;
}

export type WorkBuddyResult = { status: 'completed' | 'stopped' | 'failed' | 'unknown'; summary?: string; error?: string };
type Progress = (status: 'needs_attention' | 'running') => void;

// Only an approved delegation follows a result. Browsing the device list
// never opens an ACP channel or starts a background read.
async function follow(signal: AbortSignal, read: () => Promise<WorkBuddyResult | undefined>): Promise<WorkBuddyResult> {
  const start = Date.now();
  while (!signal.aborted && Date.now() - start < 3600000) {
    const result = await read();
    if (result) return result;
    await delay(Date.now() - start < 60000 ? 3000 : 15000, undefined, { signal });
  }
  return { status: 'unknown', error: '尚未收到 WorkBuddy 的结果，请查看任务对话' };
}

// The local assistant is a single mailbox scoped to the OAuth user.
export class WorkBuddyPC extends Rest {
  private pending = new Set<string>();
  private messages = new Map<string, any>();
  async open(id: string, v: View) {
    this.pending.clear();
    await super.open(id, v);
  }
  private waiting = 0;
  private assistant() {
    return row('assistant', 'WorkBuddy 电脑助手');
  }
  async list() {
    const result = data(await this.http('/localassistant'));
    if (!result.online) throw Error('WorkBuddy 电脑助手离线');
    return page([this.assistant()]);
  }
  async create() {
    return this.assistant();
  }
  protected interval() {
    return Date.now() < this.waiting ? 3000 : 20000;
  }
  async read(id: string, signal: AbortSignal) {
    const messages = this.messages;
    const latest = [...messages.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (latest) {
      const result = data(
        await this.http('/localassistant/message?message_id=' + pathId(latest.message_id), undefined, signal),
      );
      for (const msg of result.messages) messages.set(msg.message_id, msg);
    } else
      for (let offset = 0; offset < 2000; offset += 20) {
        const result = data(
          await this.http('/localassistant/message?limit=20&offset=' + offset, undefined, signal),
        );
        const before = messages.size;
        for (const msg of result.messages) messages.set(msg.message_id, msg);
        if (result.messages.length < 20 || before === messages.size || result.has_more === false) break;
      }
    const history = [...messages.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const questions = new Map<string, any>();
    for (const msg of history) {
      const req = msg.metadata?.permissionRequest || msg.metadata;
      if (msg.msg_type === 'permission_request' && req?.requestId && Array.isArray(req.questions))
        questions.set(
          req.requestId,
          req.questions.map((q: any, i: number) => ({ ...q, id: 'q_' + i })),
        );
      if (msg.msg_type === 'permission_response') {
        try {
          questions.delete(JSON.parse(content(msg.content)).requestId);
        } catch {
          /* older clients store the id in metadata */
        }
        questions.delete(req?.requestId);
      }
    }
    const frame = this.views.get(id)?.v.frame;
    for (const key of this.pending)
      if (!questions.has(key)) frame?.({ type: 'interaction', status: 'resolved', interaction_id: key });
    for (const [key, qs] of questions)
      if (!this.pending.has(key))
        frame?.({
          type: 'interaction',
          kind: 'question',
          status: 'pending',
          interaction_id: key,
          request: { questions: qs },
        });
    this.pending = new Set(questions.keys());
    return history
      .filter((m) => m.msg_type !== 'permission_response')
      .map((m) => ({ id: m.message_id, role: m.role, text: content(m.content) }));
  }
  async send(id: string, text: string) {
    const result = data(await this.http('/localassistant/message', { msg_type: 'text', content: text }));
    this.waiting = Date.now() + 60000;
    this.refresh(id);
    return { prompt_id: result.message_id };
  }
  async result(messageId: string, progress: Progress) {
    // This mailbox can also be used from the PC. Never return earlier messages
    // or attribute another user's reply to this request.
    if (!messageId) throw Error('WorkBuddy 未返回消息 ID');
    return follow(this.life.signal, async () => {
      const { messages } = data(await this.http('/localassistant/message?message_id=' + pathId(messageId)));
      const pending = new Set<string>();
      let answer: string | undefined;
      for (const msg of [...messages].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
        if (msg.message_id === messageId) continue;
        if (msg.msg_type === 'permission_request') {
          pending.add((msg.metadata?.permissionRequest || msg.metadata)?.requestId);
        } else if (msg.msg_type === 'permission_response') {
          let id = msg.metadata?.requestId;
          try { id ||= JSON.parse(content(msg.content)).requestId; } catch { /* old replies */ }
          pending.delete(id);
        } else if (msg.role === 'user') {
          if (answer && !pending.size) break;
          return { status: 'unknown', error: '电脑助手收到了另一条消息，无法确认回复归属' };
        } else if (msg.role === 'assistant' && (!msg.msg_type || msg.msg_type === 'text')) {
          answer = content(msg.content) || answer;
        }
      }
      if (answer && !pending.size) return { status: 'completed', summary: answer };
      progress(pending.size ? 'needs_attention' : 'running');
    });
  }
  async answer(id: string, key: string, body: any) {
    if (!this.pending.has(key)) throw Error('问题已失效');
    const answers = Object.fromEntries(
      Object.entries(body.answers || {}).map(([q, a]: [string, any]) => [
        q,
        a.option_ids ? [...a.option_ids, ...(a.other_text ? [a.other_text] : [])] : (a.option_id ?? a.text ?? ''),
      ]),
    );
    data(
      await this.http('/localassistant/message', {
        msg_type: 'permission_response',
        content: JSON.stringify({ outcome: 'selected', requestId: key, answers }),
      }),
    );
    this.pending.delete(key);
    this.refresh(id);
  }
}

export class WorkBuddy extends Connector {
  private clients = new Map<string, ACPClient>();
  private creating = new Set<string>();
  private async tasks(suffix = '', body?: any) {
    return data(
      await request(
        this.config.url + '/tasks' + suffix,
        { Authorization: 'Bearer ' + this.config.token },
        this.life.signal,
        body,
      ),
    );
  }
  private convert(task: any) {
    return {
      ...row(task.task_id, task.name, task.updated_at || task.created_at || Date.now(), '/workspace'),
      activity: ['working', 'planning', 'CREATING'].includes(task.status) ? 'turn' : undefined,
    };
  }
  async list(cursor = '1') {
    const n = Number(cursor),
      r = await this.tasks('?page=' + n + '&size=100');
    return page(
      r.tasks.filter((t: any) => t.status !== 'archived').map((t: any) => this.convert(t)),
      n * 100 < r.total ? String(n + 1) : undefined,
    );
  }
  async create() {
    // WorkBuddy requires the first prompt on POST /tasks. Do not dispatch
    // a dummy prompt, or repeat that first message through ACP.
    const id = 'draft-' + randomUUID();
    this.creating.add(id);
    return row(id, '新对话', Date.now(), '/workspace');
  }
  async result(id: string, progress: Progress) {
    return follow(this.life.signal, async () => {
      const task = await this.tasks('/' + pathId(id));
      if (task.task_id !== id) throw Error('WorkBuddy 返回的任务不匹配');
      if (task.status === 'failed') return { status: 'failed', error: 'WorkBuddy 云端任务执行失败' };
      if (['archived', 'deleted'].includes(task.status)) return { status: 'stopped' };
      if (task.status !== 'completed') {
        progress(task.status === 'pending' ? 'needs_attention' : 'running');
        return;
      }
      // Read the first turn only after the service has confirmed completion.
      // Opening an active task can otherwise return a partial historical snapshot.
      const summary = await this.firstAnswer(id).catch(() => undefined);
      return { status: 'completed', summary };
    });
  }
  private async firstAnswer(id: string) {
    const controller = new AbortController();
    const signal = AbortSignal.any([this.life.signal, controller.signal]);
    const active = this.clients.get(id);
    const client = active ?? this.reader(id, signal);
    let unsubscribe: (() => void) | undefined;
    try {
      return await new Promise<string | undefined>(resolve => {
        const finish = (value?: string) => { clearTimeout(timer); resolve(value); };
        const timer = setTimeout(() => finish(), 45000);
        signal.addEventListener('abort', () => finish(), { once: true });
        unsubscribe = client.watch('', id, frame => {
          if (frame.type === 'turns.failed') finish();
          if (frame.type === 'turns') {
            const first = frame.turns[0];
            finish(first?.items.findLast((item: any) => item.type === 'assistant_message' && item.text)?.text);
          }
        }, () => {});
      });
    } finally {
      unsubscribe?.();
      controller.abort();
      if (!active) client.suspend();
    }
  }
  private async connect(id: string, signal: AbortSignal) {
    let task = await this.tasks('/' + pathId(id));
    for (let i = 0; i < 12 && task.status === 'CREATING' && !signal.aborted; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      task = await this.tasks('/' + pathId(id));
    }
    if (task.task_id !== id || !task.link || !task.token) throw Error('WorkBuddy 暂未提供可用的 ACP 会话');
    if (!URL.canParse(task.link)) throw Error('WorkBuddy ACP 地址无效');
    const url = new URL(task.link);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !(url.hostname === 'acp.workbuddy.cn' || url.hostname.endsWith('.agentos-run.net'))
    )
      throw Error('WorkBuddy 返回了未受信任的 ACP 地址');
    const controller = new AbortController();
    const life = AbortSignal.any([signal, controller.signal]);
    const headers = { Authorization: 'Bearer ' + task.token };
    const res = await request(url.href, headers, life, undefined, true);
    const connection = res.headers.get('Acp-Connection-Id');
    if (!connection) {
      controller.abort();
      throw Error('WorkBuddy 缺少 ACP 连接标识');
    }
    const transport: ProcessTransport = {
      write: async (value) => {
        await request(url.href, { ...headers, 'Acp-Connection-Id': connection }, life, value);
      },
      close: () => controller.abort(),
    };
    const rpc = new StdioRPC(transport);
    void events(res, (_, message) => transport.onMessage?.(message))
      .catch(() => {})
      .finally(() => transport.onClose?.('WorkBuddy 已断开'));
    return rpc;
  }
  async open(id: string, v: View) {
    if (this.creating.has(id)) {
      v.signal.addEventListener('abort', () => this.creating.delete(id), { once: true });
      v.frame(transcript([]));
      v.status('已连接');
      return;
    }
    if (id.startsWith('draft-')) throw Error('未提交的 WorkBuddy 任务已失效，请重新创建');
    const client = this.reader(id, v.signal);
    this.clients.set(id, client);
    const stop = client.watch('', id, v.frame, v.status);
    v.signal.addEventListener(
      'abort',
      () => {
        stop();
        client.suspend();
        if (this.clients.get(id) === client) this.clients.delete(id);
      },
      { once: true },
    );
  }
  private reader(id: string, signal: AbortSignal) {
    const client = new ACPClient(
      'WorkBuddy',
      async () => true,
      () => this.connect(id, signal),
      randomUUID,
    );
    client.remember(row(id, 'WorkBuddy', 0, '/workspace'));
    return client;
  }
  private client(id: string) {
    const c = this.clients.get(id);
    if (!c) throw Error('请重新打开 WorkBuddy 会话');
    return c;
  }
  async send(id: string, text: string, mid: string): Promise<any> {
    if (this.creating.delete(id)) return { session: this.convert(await this.tasks('', { prompt: text })) };
    return this.client(id).send('', id, text, mid);
  }
  async abort(id: string) {
    await this.client(id).abort('', id);
  }
  async answer(id: string, key: string, body: any) {
    await this.client(id).answer('', id, key, body);
  }
}

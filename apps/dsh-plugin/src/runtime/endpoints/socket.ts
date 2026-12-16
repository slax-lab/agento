import { createHash, createPublicKey, randomUUID, sign } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { chatReducer, SUPPORTED_PROTOCOL_VERSIONS } from '@microsoft/agent-host-protocol';
import { approval, Connector, content, page, reason, row, transcript, type Message, type View } from './base';

type Pending = { resolve: (value: any) => void; reject: (e: Error) => void };
const timeout = 15000;

abstract class SocketAgent extends Connector {
  private socket?: WebSocket;
  private connecting?: Promise<void>;
  private pending = new Map<string, Pending>();
  protected views = new Map<string, View>();
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;
  protected abstract handshake(challenge?: any): Promise<void>;
  protected abstract event(type: string, data: any): void;
  protected abstract subscribe(id: string, v: View): Promise<void>;
  protected unsubscribe(_id: string) {}
  private connect() {
    if (this.connecting) return this.connecting;
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.life.signal.aborted) return Promise.reject(Error('服务已移除'));
    const claw = this.config.kind === 'openclaw';
    const ws = new WebSocket(this.config.url, {
      headers: !claw && this.config.token ? { Authorization: 'Bearer ' + this.config.token } : {},
      handshakeTimeout: timeout,
      followRedirects: false,
      maxPayload: 32 * 1024 * 1024,
      perMessageDeflate: false,
    });
    this.socket = ws;
    const connection = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => fail(Error('连接握手超时')), timeout);
      let started = false;
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
        ws.terminate();
      };
      const start = (challenge?: any) => {
        if (started) return;
        started = true;
        void this.handshake(challenge).then(() => {
          if (this.socket !== ws) return;
          clearTimeout(timer);
          this.failures = 0;
          resolve();
        }, fail);
      };
      ws.on('open', () => {
        if (!claw) start();
      });
      ws.on('error', () => fail(Error('无法连接服务，请检查地址和授权')));
      ws.on('message', (raw) => {
        if (this.socket !== ws) return;
        try {
          const m = JSON.parse(raw.toString());
          if (claw && m.type === 'event' && m.event === 'connect.challenge') {
            start(m.payload);
            return;
          }
          if (claw ? m.type === 'res' : m.id != null && !m.method) {
            const call = this.pending.get(m.id);
            if (!call) return;
            if (m.error || m.ok === false) {
              const code = String(m.error?.details?.code || m.error?.code || '')
                .replace(/[^a-z\d_-]/gi, '')
                .slice(0, 70);
              const pairing = m.error?.details?.requestId;
              call.reject(
                Error(
                  pairing && /^[a-z\d-]{1,80}$/i.test(pairing)
                    ? '请在网关批准设备配对 ' + pairing
                    : '服务拒绝请求 ' + code,
                ),
              );
            } else call.resolve(claw ? m.payload : m.result);
          } else if (started) this.event(claw ? m.event : m.method, claw ? m.payload : m.params);
        } catch {
          fail(Error('收到无效的协议消息'));
        }
      });
      ws.on('close', () => {
        clearTimeout(timer);
        const error = Error('服务连接中断');
        reject(error);
        if (this.socket !== ws) return;
        this.socket = undefined;
        for (const p of this.pending.values()) p.reject(error);
        if (!this.life.signal.aborted && this.views.size) {
          for (const view of this.views.values()) view.status('正在重新连接');
          this.reconnect();
        }
      });
    });
    this.connecting = connection.finally(() => {
      if (this.socket === ws || !this.socket) this.connecting = undefined;
    });
    return this.connecting;
  }
  private reconnect() {
    if (this.retry || this.life.signal.aborted || !this.views.size) return;
    this.retry = setTimeout(
      async () => {
        this.retry = undefined;
        if (!this.views.size || this.life.signal.aborted) return;
        try {
          await this.connect();
          for (const [id, v] of this.views) await this.subscribe(id, v);
        } catch (e) {
          for (const v of this.views.values()) v.status(reason(e));
          this.reconnect();
        }
      },
      Math.min(60000, 1500 * 2 ** Math.min(6, this.failures++)),
    );
  }
  protected write(value: any) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw Error('连接已断开');
    this.socket.send(JSON.stringify(value));
  }
  protected raw(method: string, params: any) {
    const id = randomUUID();
    return new Promise<any>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.pending.delete(id);
      };
      const timer = setTimeout(() => {
        done();
        reject(Error('请求超时 ' + method));
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => {
          done();
          resolve(v);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      try {
        this.write(
          this.config.kind === 'openclaw'
            ? { type: 'req', id, method, params }
            : { jsonrpc: '2.0', id, method, params },
        );
      } catch (e) {
        done();
        reject(e);
      }
    });
  }
  protected async rpc(method: string, params: any) {
    await this.connect();
    return this.raw(method, params);
  }
  async open(id: string, v: View) {
    this.views.set(id, v);
    v.signal.addEventListener(
      'abort',
      () => {
        if (this.views.get(id) === v) {
          this.views.delete(id);
          this.unsubscribe(id);
        }
      },
      { once: true },
    );
    await this.connect();
    if (!v.signal.aborted) await this.subscribe(id, v);
  }
  close() {
    super.close();
    clearTimeout(this.retry);
    this.socket?.terminate();
  }
}

export class OpenClaw extends SocketAgent {
  private methods = new Set<string>();
  private history = new Map<string, Message[]>();
  private approvals = new Map<string, string>();
  private revision = new Map<string, number>();
  protected async handshake(challenge: any) {
    const { nonce, ts: signedAt } = challenge || {};
    if (typeof nonce !== 'string' || !nonce || !Number.isSafeInteger(signedAt)) throw Error('网关握手无效');
    const key = this.config.key!;
    const pub = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32);
    const id = createHash('sha256').update(pub).digest('hex');
    const scopes = ['operator.read', 'operator.write', 'operator.approvals'];
    const client = { id: 'gateway-client', mode: 'backend', version: '1.0.0', platform: process.platform };
    const payload = [
      'v3',
      id,
      client.id,
      client.mode,
      'operator',
      scopes.join(','),
      signedAt,
      this.config.token,
      nonce,
      client.platform,
      '',
    ].join('|');
    const signature = sign(null, Buffer.from(payload), key).toString('base64url');
    const hello = await this.raw('connect', {
      minProtocol: 3,
      maxProtocol: 4,
      client,
      role: 'operator',
      scopes,
      auth: this.config.token ? { token: this.config.token } : {},
      device: { id, publicKey: pub.toString('base64url'), signature, signedAt, nonce },
    });
    this.methods = new Set(hello.features?.methods || []);
  }
  async list() {
    const r = await this.rpc('sessions.list', {});
    return page(
      r.sessions.map((s: any) => row(s.key, s.displayName || s.label || s.derivedTitle || s.key, s.updatedAt)),
    );
  }
  async create() {
    if (!this.methods.has('sessions.create')) throw Error('网关没有提供新建会话能力');
    const s = await this.rpc('sessions.create', { idempotencyKey: randomUUID() });
    return row(s.key, s.displayName, Date.now());
  }
  protected async subscribe(id: string, v: View) {
    const rev = (this.revision.get(id) || 0) + 1;
    this.revision.set(id, rev);
    const result = await this.rpc('chat.history', { sessionKey: id, limit: 1000 });
    if (v.signal.aborted || rev !== this.revision.get(id)) return;
    const history = result.messages.map((m: any) => ({
      id: m.id,
      role: m.role === 'toolResult' ? 'tool' : m.role,
      name: m.toolName,
      text: content(m.content),
    }));
    this.history.set(id, history);
    v.frame(transcript(history));
    v.status('已连接');
  }
  protected unsubscribe(id: string) {
    this.history.delete(id);
    this.revision.delete(id);
    for (const [key, session] of this.approvals) if (session === id) this.approvals.delete(key);
  }
  protected event(type: string, p: any) {
    if (type === 'exec.approval.resolved') {
      const session = this.approvals.get(p.id);
      this.approvals.delete(p.id);
      if (session)
        this.views.get(session)?.frame({ type: 'interaction', status: 'resolved', interaction_id: p.id });
      return;
    }
    const id = p?.sessionKey || p?.request?.sessionKey,
      v = this.views.get(id);
    if (!v) return;
    if (type === 'exec.approval.requested' && this.methods.has('exec.approval.resolve')) {
      this.approvals.set(p.id, id);
      v.frame(approval(p.id, 'OpenClaw', p.request.command));
      return;
    }
    if (type !== 'chat') return;
    if (p.state === 'delta') {
      v.frame(
        transcript([
          ...(this.history.get(id) || []),
          { id: p.runId, role: 'assistant', text: content(p.message?.content), running: true },
        ]),
      );
    } else {
      if (p.state === 'error') v.frame({ type: 'turns.failed', msg: 'OpenClaw 执行失败' });
      void this.subscribe(id, v).catch((e) => v.status(reason(e)));
    }
  }
  async send(id: string, text: string, key: string) {
    const previous = this.history.get(id);
    const result = await this.rpc('chat.send', { sessionKey: id, message: text, idempotencyKey: key });
    const history = previous === this.history.get(id) ? previous : undefined;
    if (history) {
      history.push({ role: 'user', text, id: key, running: true });
      this.views.get(id)?.frame(transcript(history));
    }
    return { prompt_id: result.runId };
  }
  async abort(id: string) {
    await this.rpc('chat.abort', { sessionKey: id });
  }
  async answer(id: string, key: string, body: any) {
    if (this.approvals.get(key) !== id) throw Error('审批已失效');
    await this.rpc('exec.approval.resolve', {
      id: key,
      decision: body.decision === 'approved' ? 'allow-once' : 'deny',
    });
    this.approvals.delete(key);
  }
}

const root = 'ahp-root://';
function render(state: any) {
  const turns = state.activeTurn ? [...state.turns, state.activeTurn] : state.turns;
  const messages: Message[] = [];
  for (const t of turns) {
    messages.push({ id: t.id, role: 'user', text: t.message.text, running: t === state.activeTurn });
    for (const p of t.responseParts) {
      if (p.kind === 'markdown') messages.push({ id: p.id, role: 'assistant', text: p.content });
      if (p.kind === 'toolCall')
        messages.push({
          id: p.toolCallId,
          role: 'tool',
          name: p.displayName || p.toolName,
          text: p.invocationMessage?.markdown || '',
        });
    }
  }
  return transcript(messages);
}
export class AHP extends SocketAgent {
  private seq = 0;
  private clientId = randomUUID();
  private agents: string[] = [];
  private chats = new Map<string, any>();
  private acknowledgements = new Map<number, Pending>();
  protected async handshake() {
    const init = await this.raw('initialize', {
      channel: root,
      protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
      clientId: this.clientId,
      initialSubscriptions: [root],
    });
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(init.protocolVersion)) throw Error('不兼容的 AHP 版本');
    this.agents =
      init.snapshots?.find((s: any) => s.channel === root)?.state?.agents?.map((a: any) => a.provider) || [];
  }
  async list(cursor?: string) {
    const r = await this.rpc('listSessions', { channel: root, cursor });
    return page(
      r.items.map((s: any) => {
        const dir = s.workingDirectories?.[0];
        return row(s.resource, s.title, s.modifiedAt, dir?.startsWith('file:///') ? fileURLToPath(dir) : '/');
      }),
      r.nextCursor,
    );
  }
  async create(cwd: string) {
    const channel = 'ahp-session:/' + randomUUID();
    const provider = this.config.provider || (this.agents.length === 1 ? this.agents[0] : undefined);
    if (!provider) throw Error('请在连接中指定 AHP provider');
    await this.rpc('createSession', { channel, provider, workingDirectories: [pathToFileURL(cwd).href] });
    return row(channel, '新对话', Date.now(), cwd);
  }
  protected async subscribe(id: string, v: View) {
    const session = (await this.rpc('subscribe', { channel: id })).snapshot?.state;
    const channel = session?.defaultChat || session?.chats?.[0]?.resource;
    if (!channel) {
      this.unsub(id);
      throw Error('Agent Host 未提供默认聊天');
    }
    if (v.signal.aborted) return;
    const chat = (await this.rpc('subscribe', { channel })).snapshot?.state;
    if (!chat || chat.resource !== channel) throw Error('Agent Host 未返回聊天快照');
    if (v.signal.aborted) {
      this.unsub(channel);
      return;
    }
    this.chats.set(id, chat);
    v.frame(render(chat));
    v.status('已连接');
  }
  private unsub(channel: string) {
    try {
      this.write({ jsonrpc: '2.0', method: 'unsubscribe', params: { channel } });
    } catch {
      /* already disconnected */
    }
  }
  protected unsubscribe(id: string) {
    const state = this.chats.get(id);
    if (state) this.unsub(state.resource);
    this.unsub(id);
    this.chats.delete(id);
  }
  protected event(type: string, p: any) {
    if (type !== 'action') return;
    const pending =
      p.origin?.clientId === this.clientId ? this.acknowledgements.get(p.origin.clientSeq) : undefined;
    if (p.rejectionReason) {
      if (pending) pending.reject(Error('Agent Host 拒绝了这次操作'));
      return;
    }
    for (const [id, state] of this.chats)
      if (state.resource === p.channel) {
        const updated = chatReducer(state, p.action);
        this.chats.set(id, updated);
        this.views.get(id)?.frame(render(updated));
      }
    if (pending) pending.resolve(null);
  }
  private dispatch(id: string, action: any) {
    const chat = this.chats.get(id);
    if (!chat) throw Error('聊天未订阅');
    const clientSeq = ++this.seq;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.acknowledgements.delete(clientSeq);
      };
      const timer = setTimeout(() => {
        done();
        reject(Error('未收到 Agent Host 回执，请检查原会话'));
      }, timeout);
      this.acknowledgements.set(clientSeq, {
        resolve: (v) => {
          done();
          resolve(v);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      try {
        this.write({
          jsonrpc: '2.0',
          method: 'dispatchAction',
          params: { channel: chat.resource, clientSeq, action },
        });
      } catch (e) {
        done();
        reject(e);
      }
    });
  }
  async send(id: string, text: string, key: string) {
    await this.dispatch(id, {
      type: 'chat/turnStarted',
      turnId: key,
      startedAt: new Date().toISOString(),
      message: { text, origin: { kind: 'user' } },
    });
    return { turn: { id: key } };
  }
  async abort(id: string) {
    const active = this.chats.get(id)?.activeTurn;
    if (!active) throw Error('没有运行中的任务');
    await this.dispatch(id, {
      type: 'chat/turnCancelled',
      turnId: active.id,
      duration: Math.max(0, Date.now() - Date.parse(active.startedAt)),
    });
  }
  close() {
    for (const p of this.acknowledgements.values()) p.reject(Error('服务已关闭'));
    super.close();
  }
}

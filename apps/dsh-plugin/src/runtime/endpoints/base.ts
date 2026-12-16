import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { DeviceOptions, SendOptions } from '@agento/core/agent';
import type { Session, Frame, Turn } from '@agento/core/kimi';
import { services } from '../../services.mjs';

export type Kind = keyof typeof services;
export type Profile = {
  id: string;
  kind: Kind;
  name: string;
  url: string;
  token: string;
  key?: string;
  provider?: string;
};
export type Page = { items: Session[]; has_more: boolean; next_page_token?: string };
export type View = { frame: (f: Frame) => void; status: (msg: string) => void; signal: AbortSignal };
export type Message = { id?: string; role: string; text: string; running?: boolean; name?: string };

export function profile(input: any): Profile {
  const kind = input.kind as Kind;
  if (!Object.hasOwn(services, kind)) throw Error('不支持的连接类型');
  const preset = services[kind];
  const token = String(input.token || '').trim();
  if (/[\s\x00-\x1f]/.test(token) || token.length > 8192) throw Error('访问凭据格式无效');
  const fixed = kind === 'workbuddy' || kind === 'workbuddy-pc';
  const raw = fixed ? preset.url : String(input.url || '').trim();
  if (!URL.canParse(raw) || raw.length > 2048) throw Error('请填写完整的服务地址');
  const url = new URL(raw);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  const protocol = kind === 'ahp' || kind === 'openclaw' ? 'ws' : 'http';
  if (
    url.username ||
    url.password ||
    raw.includes('?') ||
    raw.includes('#') ||
    (url.protocol !== protocol + 's:' && !(loopback && url.protocol === protocol + ':'))
  )
    throw Error('远程连接需要 ' + protocol.toUpperCase() + 'S，地址中不能包含凭据、参数或片段');
  if (fixed && !token) throw Error('请填写 WorkBuddy 的访问令牌');
  const provider =
    kind === 'ahp'
      ? String(input.provider || '')
          .trim()
          .slice(0, 120)
      : undefined;
  const name =
    String(input.name || '')
      .trim()
      .slice(0, 80) || (fixed ? preset.name : url.host);
  const key =
    kind === 'openclaw'
      ? generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
      : undefined;
  return { id: randomUUID(), kind, name, url: url.href.replace(/\/+$/, ''), token, key, provider };
}

export function pathId(id: string) {
  if (typeof id !== 'string' || !id || id === '.' || id === '..') throw Error('会话标识无效');
  return encodeURIComponent(id);
}
export function row(id: string, title: string, date?: string | number, cwd = '/'): Session {
  if (typeof id !== 'string' || !id) throw Error('服务未返回会话标识');
  const time = new Date(typeof date === 'number' && date < 1e11 ? date * 1000 : (date ?? 0));
  return {
    id,
    title: (typeof title === 'string' && title) || '新对话',
    cwd,
    updated_at: isNaN(+time) ? '' : time.toISOString(),
  };
}
export function page(items: Session[], cursor?: string): Page {
  return { items, has_more: !!cursor, next_page_token: cursor || undefined };
}
export function content(value: any): string {
  return typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v : v?.text || v?.content || '')).join('')
      : value?.text || '';
}
export function transcript(messages: Message[]): Frame {
  const turns: Turn[] = [];
  for (const [i, m] of messages.entries()) {
    if (!['user', 'assistant', 'tool'].includes(m.role) || (!m.text && !m.running && !m.name)) continue;
    const key = String(m.id ?? i);
    if (!turns.length || m.role === 'user')
      turns.push({ turn_id: key, ordinal: turns.length, items: [], status: 'ended' });
    const t = turns.at(-1)!;
    if (m.running) t.status = 'running';
    t.items.push({
      item_id: key,
      type: m.role === 'tool' ? 'tool_call' : m.role + '_message',
      status: m.running ? 'running' : 'ended',
      ...(m.role === 'tool' ? { name: m.name, output: m.text } : { text: m.text }),
    });
  }
  return { type: 'turns', agent_id: 'main', turns, has_more: false };
}
export function approval(id: string, name: string, action: string, can = true) {
  return {
    type: 'interaction',
    kind: 'approval',
    status: 'pending',
    interaction_id: id,
    request: { tool_name: name, action, can_approve: can, session_scope: false },
  };
}
export function reason(e: unknown) {
  return e instanceof Error && e.name === 'Error' ? e.message : '服务连接失败，请检查地址和授权';
}
export abstract class Connector {
  readonly life = new AbortController();
  constructor(readonly config: Profile) {}
  abstract list(cursor?: string): Promise<Page>;
  abstract create(cwd: string, model?: string): Promise<Session>;
  abstract open(id: string, v: View): Promise<void>;
  abstract send(id: string, text: string, message: string, options?: SendOptions): Promise<any>;
  async options(): Promise<DeviceOptions> {
    return { actions: [], models: [], workspace: false, dispatch: false };
  }
  async abort(_id: string): Promise<unknown> {
    throw Error('服务不支持停止当前任务');
  }
  async answer(_id: string, _key: string, _body: any): Promise<unknown> {
    throw Error('请求已失效');
  }
  close() {
    this.life.abort();
  }
}

export class HTTPError extends Error {
  constructor(readonly status: number) {
    super(
      [401, 403].includes(status) ? '服务授权失败，请检查访问凭据和权限' : '服务请求失败（HTTP ' + status + '）',
    );
  }
}
export async function request(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: any,
  stream = false,
) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 20000);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: stream ? 'text/event-stream' : 'application/json',
        ...headers,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    if (!response.ok) {
      void response.body?.cancel();
      throw new HTTPError(response.status);
    }
    if (stream) return response;
    const reader = response.body?.getReader();
    if (!reader) return {};
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 32 * 1024 * 1024) {
        await reader.cancel();
        throw Error('服务响应过大');
      }
      chunks.push(value);
    }
    if (!size) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      throw Error('服务没有返回 JSON，请检查协议和地址');
    }
  } catch (e) {
    if (timeout.signal.aborted) throw Error('服务请求超时');
    throw e instanceof Error && e.name === 'Error' ? e : Error('无法连接到服务，请检查地址');
  } finally {
    clearTimeout(timer);
  }
}
// SSE messages can span TCP chunks, CRLFs, multiple data lines and split UTF-8.
export async function events(res: Response, handle: (event: string, data: any) => void) {
  if (!res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
    await res.body?.cancel();
    throw Error('服务没有返回事件流');
  }
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 8 * 1024 * 1024) throw Error('单个事件过大');
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const lines = block.split(/\r?\n/);
        const data = lines
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!data || data === '[DONE]') continue;
        let value;
        try {
          value = JSON.parse(data);
        } catch {
          throw Error('事件格式无效');
        }
        handle(
          lines
            .find((l) => l.startsWith('event:'))
            ?.slice(6)
            .trim() || value.type,
          value,
        );
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export abstract class Rest extends Connector {
  protected views = new Map<string, { v: View; update: () => void; messages?: Message[] }>();
  protected get headers(): Record<string, string> {
    return this.config.token ? { Authorization: 'Bearer ' + this.config.token } : {};
  }
  protected http(path: string, body?: any, signal = this.life.signal, stream = false) {
    return request(this.config.url + path, this.headers, signal, body, stream);
  }
  protected abstract read(id: string, signal: AbortSignal): Promise<Message[]>;
  protected refresh(id: string) {
    this.views.get(id)?.update();
  }
  protected interval(_id: string, active: boolean): number {
    return active ? 2500 : 20000;
  }
  async open(id: string, v: View) {
    let timer: ReturnType<typeof setTimeout>,
      busy = false,
      queued = false,
      connected = false,
      last = '',
      failures = 0;
    const update = async () => {
      clearTimeout(timer);
      if (v.signal.aborted) return;
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      let active = false;
      try {
        const history = await this.read(id, v.signal);
        if (v.signal.aborted) return;
        const view = this.views.get(id);
        if (view) view.messages = history;
        active = !!history.at(-1)?.running;
        const key = JSON.stringify(history);
        if (last !== key || queued) {
          v.frame(transcript(history));
          last = key;
        }
        if (!connected || failures) v.status('已连接');
        connected = true;
        failures = 0;
      } catch (e) {
        if (v.signal.aborted) return;
        if (!last) v.frame({ type: 'turns.failed', msg: reason(e) });
        v.status(reason(e));
        failures++;
      } finally {
        busy = false;
        if (!v.signal.aborted)
          timer = setTimeout(
            update,
            queued ? 0 : failures ? Math.min(60000, 3000 * 2 ** failures) : this.interval(id, active),
          );
        queued = false;
      }
    };
    this.views.set(id, { v, update });
    v.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        if (this.views.get(id)?.v === v) this.views.delete(id);
      },
      { once: true },
    );
    await update();
  }
}

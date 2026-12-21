import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { HermesControls, hermesTurns } from './hermes-controls';
import { submitHermes } from './hermes-attachments';
import type { Attachment } from '@agento/core/agent';
import { list } from './cloud-history';

type Cookies = Record<string, string>;
type Pending = { resolve(value: any): void; reject(e: Error): void };
type Remote = { stored: string; live: string; generation?: number };
const disconnected = () => Error('Hermes Webapp 连接已断开，请核对对话后再发送');
const expired = () => Error('Hermes Webapp 登录已失效，请在 Agento 连接中重新登录');
const sessionCookie =
  /^(?:__Host-|__Secure-)?hermes_(?:session_(?:at|rt|provider)|webapp_signin)(?:_[\w.-]+)?$/;

// A private cookie jar for one configured Webapp (including its proxy prefix).
// The password is used for the explicit login only. The Webapp rotates its
// access and refresh cookies on normal REST requests.
export class HermesWebapp {
  private socket?: WebSocket;
  private opening?: Promise<void>;
  private canonical = false;
  private pending = new Map<string, Pending>();
  private sessions = new Map<string, Remote>();
  private fresh = new Set<string>();
  private origin: string;
  private lifetime = new AbortController();
  private saveTail = Promise.resolve();
  constructor(
    private url: string,
    private cookies: Cookies,
    private persist: (cookies: Cookies) => Promise<void>,
    private event: (id: string, type: string, payload: any) => void,
  ) {
    this.origin = new URL(url).origin;
  }

  async login(username: string, password: string) {
    const { providers } = await this.http('/api/auth/providers');
    const choices = list(providers).filter(
      (p) => p?.supports_password === true && typeof p.name === 'string',
    );
    const provider =
      choices.find((p) => p.name === 'basic') ?? (choices.length === 1 ? choices[0] : undefined);
    if (!provider) throw Error('此 Hermes Webapp 未提供可用的账号密码登录，请检查认证设置');
    const result = await this.http('/auth/password-login', { provider: provider.name, username, password });
    if (!result.ok || !this.hasSession())
      throw Error('Hermes Webapp 未返回登录会话，请检查地址和 Cookie 设置');
    await this.connect();
  }

  private hasSession() {
    return Object.keys(this.cookies).some((k) => /hermes_session_(?:at|rt)(?:_|$)/.test(k));
  }

  private async receive(headers: Headers) {
    let changed = false;
    for (const line of headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      if (i < 1 || !sessionCookie.test(name)) continue;
      if (this.origin.startsWith('http:') && attrs.some((a) => a.trim().toLowerCase() === 'secure')) continue;
      const value = pair.slice(i + 1);
      if (!value || attrs.some((a) => /^max-age=(?:-\d+|0)$/i.test(a.trim()))) {
        if (!(name in this.cookies)) continue;
        delete this.cookies[name];
      } else {
        if (value === this.cookies[name]) continue;
        this.cookies[name] = value;
      }
      changed = true;
    }
    if (changed) {
      const snapshot = { ...this.cookies };
      this.saveTail = this.saveTail.catch(() => {}).then(() => this.persist(snapshot));
      await this.saveTail;
    }
  }

  async http(path: string, body?: object, method = body ? 'POST' : 'GET') {
    const login = path === '/auth/password-login';
    if (!login && path !== '/api/auth/providers' && !this.hasSession()) throw expired();
    const cookie = Object.entries(this.cookies)
      .map(([k, v]) => k + '=' + v)
      .join('; ');
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(18000)]);
    const response = await fetch(this.url + path, {
      method,
      redirect: 'manual',
      signal,
      headers: {
        Accept: 'application/json',
        Origin: this.origin,
        ...(cookie && { Cookie: cookie }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    }).catch(() => {
      throw Error('无法连接 Hermes Webapp，请检查地址、网络和证书');
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      if (response.status === 401) throw login ? Error('Hermes 用户名或密码错误') : expired();
      if (response.status === 429) throw Error('Hermes 登录过于频繁，请稍后重试');
      throw Error('请检查 Hermes Webapp 根地址和访问权限，HTTP ' + response.status);
    }
    await this.receive(response.headers);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as any) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw Error('Hermes 响应超过 32 MB');
      chunks.push(Buffer.from(chunk));
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      throw Error('Hermes Webapp 返回了无效数据');
    }
  }

  async messages(id: string) {
    if (this.fresh.has(id)) return [];
    const path = '/api/sessions/' + encodeURIComponent(id) + '/messages?order=latest&inline_images=true';
    let page = await this.http(path);
    const pages = [list(page.messages)];
    // Older dashboards return the entire transcript without a cursor.
    const seen = new Set<string>();
    while (page.pagination?.has_more && page.pagination.next_cursor) {
      const cursor = page.pagination.next_cursor;
      if (seen.size >= 100 || seen.has(cursor)) throw Error('Hermes 历史分页无效');
      seen.add(cursor);
      page = await this.http(path + '&before_cursor=' + encodeURIComponent(cursor));
      pages.push(list(page.messages));
    }
    return pages.reverse().flat();
  }

  private connect() {
    return (this.opening ??= this.open().catch((e) => {
      this.opening = undefined;
      throw e;
    }));
  }

  private async open() {
    const { ticket } = await this.http('/api/auth/ws-ticket', {});
    if (!ticket || typeof ticket !== 'string') throw Error('Hermes Webapp 未返回连接票据');
    if (this.lifetime.signal.aborted) throw disconnected();
    const url = new URL(this.url + '/api/ws');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('ticket', ticket);
    const ws = (this.socket = new WebSocket(url, {
      origin: this.origin,
      handshakeTimeout: 10000,
      maxPayload: 16 << 20,
    }));
    await new Promise<void>((resolve, reject) => {
      let alive = true;
      const ping = setInterval(() => {
        if (!alive) return fail();
        alive = false;
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, 30000);
      ws.on('pong', () => {
        alive = true;
      });
      const fail = () => {
        clearInterval(ping);
        clearTimeout(timer);
        if (this.socket === ws) this.drop();
        reject(disconnected());
      };
      const timer = setTimeout(fail, 15000);
      ws.on('close', fail).on('error', fail);
      ws.on('message', (raw) => {
        if (this.socket !== ws) return;
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.method === 'event') {
            const { type, session_id, payload, execution_generation } = msg.params;
            if (type === 'gateway.ready') {
              this.canonical = payload?.session_authority === true;
              clearTimeout(timer);
              resolve();
            } else {
              for (const [id, ref] of this.sessions) {
                if (type === 'session.reclaimed' && ref.live === payload?.session_id) {
                  this.sessions.delete(id);
                  this.fresh.delete(id);
                  this.event(id, 'disconnected', {});
                } else if (ref.live === session_id) {
                  if (typeof execution_generation === 'number') ref.generation = execution_generation;
                  this.event(id, type, payload);
                }
              }
            }
          } else if (msg.method && msg.id != null) {
            ws.send(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32601, message: 'Method not supported' },
              }),
            );
          } else {
            const request = this.pending.get(msg.id);
            if (!request) return;
            this.pending.delete(msg.id);
            if (msg.error) request.reject(Error('Hermes 拒绝请求，请检查会话状态和权限'));
            else request.resolve(msg.result);
          }
        } catch {
          fail();
        }
      });
    });
  }

  private drop() {
    const ws = this.socket;
    this.catalog = undefined;
    this.socket = this.opening = undefined;
    ws?.terminate();
    for (const request of this.pending.values()) request.reject(disconnected());
    this.pending.clear();
    for (const id of this.sessions.keys()) this.event(id, 'disconnected', {});
    this.sessions.clear();
    this.fresh.clear();
  }

  close() {
    this.lifetime.abort();
    this.drop();
    return this.saveTail.catch(() => {});
  }

  // Never replay a mutating RPC on a new socket. Its live session id and
  // subscription are scoped to the dial that issued them.
  private rpc(method: string, params: object) {
    const ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw disconnected();
    return new Promise<any>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        if (this.socket === ws) this.drop();
      }, 30000);
      this.pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private catalog?: Promise<HermesControls>;
  async controls() {
    await this.connect();
    const ws = this.socket;
    return this.catalog ??= HermesControls.discover({
      ...(this.canonical && {rewind: async (session:string,turn:string,tail:string,busy:()=>boolean)=>{
        if (!ws || ws !== this.socket) throw disconnected();
        const ref = [...this.sessions.values()].find(s=>s.live===session);
        if (!ref) throw disconnected();
        await this.mutate(ref,'rewind', snapshot=>{
          const rows=list(snapshot.messages);
          const users=rows.filter(row=>row.role==='user');
          const turns=hermesTurns(rows).filter(t=>t.items.some(i=>i.type==='user_message'));
          const index=turns.findIndex(t=>t.turn_id===turn);
          const target=users[index]?.row_id;
          if (busy() || snapshot.running !== false || snapshot.pending?.length || snapshot.prompts?.length ||
              snapshot.messages_omitted || snapshot.message_count!==rows.length || turns.length!==users.length ||
              turns.at(-1)?.turn_id!==tail || !Number.isSafeInteger(target) || target<=0)
            throw Error('Hermes 会话已变化或历史不完整，请刷新后重新选择');
          return {target_message_id:target};
        });
      }}),
      rpc: (method, params) => {
        if (!ws || ws !== this.socket) throw disconnected();
        return this.rpc(method, params);
      },
    });
  }
  async live(id: string) { return (await this.attach(id)).live; }
  isAttached(id:string) { return this.sessions.has(id); }
  matches(id: string, live: string) { return this.sessions.get(id)?.live === live; }

  private async attach(id?: string, options:object={}, branch=false) {
    await this.connect();
    if (id && this.sessions.has(id)) return this.sessions.get(id)!;
    const socket = this.socket;
    const result = id
      ? await this.rpc('session.resume', { session_id: id, omit_messages: true })
      : await this.rpc(branch?'session.branch_stored':'session.create', {
          ...options,
          source: 'gui',
          ...(this.canonical && { request_id: randomUUID() }),
        });
    if (this.socket !== socket) throw disconnected();
    const stored = result?.stored_session_id || result?.session_key || result?.resumed || result?.session_id;
    const live = result?.session_id;
    if (!live || !stored || typeof live !== 'string' || typeof stored !== 'string' || (id && stored !== id))
      throw Error('Hermes 未返回匹配的会话');
    const ref = { live, generation: result.execution_generation, stored };
    this.sessions.set(stored, ref);
    if (!id) this.fresh.add(stored);
    return ref;
  }

  // On an authority gateway, writes are fenced by both revision and execution
  // generation. Never retry an uncertain write through a legacy command.
  private async mutate(ref:Remote,operation:'model'|'rewind'|'branch'|'compress',build:(snapshot:any)=>Record<string,unknown>) {
    const session_id=ref.live;
    const snapshot=await this.rpc('session.resume',{session_id,omit_messages:operation!=='rewind'});
    if (this.sessions.get(ref.stored)!==ref || snapshot?.session_id!==session_id ||
        snapshot.stored_session_id!==ref.stored || !Number.isSafeInteger(snapshot.revision) ||
        !Number.isSafeInteger(snapshot.execution_generation)) throw disconnected();
    const payload=build(snapshot);
    const result=await this.rpc('session.mutate',{
      session_id,request_id:randomUUID(),operation,payload,
      expected_revision:snapshot.revision,expected_generation:snapshot.execution_generation,
    });
    if (result?.confirm_required) throw Error('请先在 Hermes 中确认该模型的费用');
    if (this.sessions.get(ref.stored)!==ref || result?.session_id!==session_id || result.operation!==operation ||
        !Number.isSafeInteger(result.revision) || result.revision<=snapshot.revision ||
        (operation==='rewind' && result.target_message?.id!==payload.target_message_id))
      throw Error('未能确认 Hermes 操作结果，请刷新会话核对，勿重复提交');
    if (Number.isSafeInteger(result.execution_generation)) ref.generation=result.execution_generation;
    return result;
  }

  async setModel(id:string,provider:string,model:string) {
    const ref=await this.attach(id);
    if (!this.canonical) return this.rpc('config.set',{session_id:ref.live,key:'model',value:model+' --provider '+provider+' --session'});
    const result=await this.mutate(ref,'model',()=>({model,provider}));
    if (!result.model || result.deferred) throw Error('Hermes 未确认切换模型，消息未发送');
    return {key:'model',value:result.model,scope:'session'};
  }

  async create(model?: string, parent?:string, cwd?:string) {
    await this.connect();
    if (parent && this.canonical) {
      const receipt=await this.mutate(await this.attach(parent),'branch',()=>({}));
      const child=receipt.branched_session_id;
      if (!child || typeof child!=='string' || child===parent) throw Error('Hermes 未返回新分叉');
      return child;
    }
    const split = model?.indexOf(':') ?? -1;
    const pick = model && split>0 ? {model:model.slice(split+1),provider:model.slice(0,split)} : {model};
    return (await this.attach(undefined,parent ? {parent_session_id:parent} : {...pick, ...(cwd && {cwd,...(!this.canonical && {cwd_explicit:true})})},!!parent)).stored;
  }

  async send(id: string, text: string, submission: string, attachments:Attachment[]=[], prepared?:(prompt:string)=>void, goal?:string) {
    const ref = await this.attach(id);
    const call=(method:string,params:object)=>{
      if(this.sessions.get(id)!==ref)throw disconnected();
      return this.rpc(method,{...params,session_id:ref.live});
    };
    await submitHermes(call,text,attachments,async prompt=>{
      if (goal) await (await this.controls()).start(ref.live, goal);
      if (this.sessions.get(id)!==ref) throw disconnected();
      prepared?.(prompt);
      await this.submit(ref,prompt,submission);
    });
    this.fresh.delete(id);
  }
  private async submit(ref:Remote,text:string,submission:string){
    const ack = await this.rpc('prompt.submit', {
      session_id: ref.live,
      text,
      submission_id: submission || randomUUID(),
    });
    if (
      this.canonical
        ? !ack?.admission_id || ack.ref?.session_id !== ref.live
        : !['streaming', 'queued', 'steered', 'redirected'].includes(ack?.status)
    )
      throw Error('Hermes 未确认接收，请检查会话');
  }

  async sessionCall(id:string,method:'config.set'|'session.compress'|'session.context_breakdown'|'session.usage',params:object){
    const ref=await this.attach(id);
    if (this.canonical && method==='session.compress')
      return this.mutate(ref,'compress',()=>({focus:(params as {focus_topic?:string}).focus_topic || '',preview:false}));
    return this.rpc(method,{...params,session_id:ref.live});
  }
  async respond(id:string,method:string,params:object){
    const ref=this.sessions.get(id);
    if(!ref)throw Error('Hermes 请求已过期');
    return this.rpc(method,{...params,session_id:ref.live});
  }
  async interrupt(id: string) {
    const ref = await this.attach(id);
    if (this.canonical && typeof ref.generation !== 'number') throw Error('请重新连接 Hermes 后再停止');
    await this.rpc('session.interrupt', {
      session_id: ref.live,
      ...(this.canonical && { execution_generation: ref.generation }),
    });
  }
}

import { HermesWebapp } from './hermes-webapp';
import { readHermes, type HermesRun } from './hermes-stream';
import { createHash, randomUUID } from 'node:crypto';
import { noCapabilities, type ChatAgent, type SessionAction, type ModelOption, type SendOptions, type CreateOptions } from '@agento/core/agent';
import type { HubAdapter } from '@agento/core/hub';
import type { Session, Frame } from '@agento/core/kimi';
import { ClawGateway, gatewayKey } from './openclaw';
import { list, timestamp, transcript } from './cloud-history';

import { cloudProviders as cloudIds } from '@agento/core/hub';
type Cloud = typeof cloudIds[number];
type Input = { url: string; token: string; username?: string; hermesAuth?: 'webapp' };
type Config = Input & { id: string; key?: string; cookies?: Record<string, string> };
type Storage = { load(name: string): Promise<any>; save(name: string, value: any): Promise<any> };
const encode = encodeURIComponent;
const running = (state: string) => ['CREATING','RUNNING','QUEUED','PENDING'].includes(state);
const mismatch = () => Error('连接已变更，请重新选择目标设备');
const nativeId = (id: unknown) => {
  if (typeof id !== 'string' || !id || id === '.' || id === '..') throw Error('无效的远程会话 ID');
  return id;
};

export function cloudConfig(kind: Cloud, input: Input): Config {
  const webapp = kind === 'hermes-web' && input.hermesAuth === 'webapp';
  const token = webapp ? input.token : input.token?.trim();
  if (!token || token.length > 8192 || /[\r\n]/.test(token)) throw Error('请填写有效的访问凭据');
  const username = input.username?.trim() || (webapp ? '' : 'opencode');
  if (!username || /[:\r\n]/.test(username) || username.length > 128) throw Error('用户名无效');
  const ws = kind === 'openclaw';
  let url: URL;
  try { url = new URL(kind === 'cursor' ? 'https://api.cursor.com' : input.url); }
  catch { throw Error('请填写完整服务地址'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.href.includes('#') || (!ws && url.search))
    throw Error(ws ? '请去掉地址中的账号、密码和 # 片段，网关令牌单独填入 Gateway Token' : '服务地址不能包含账号、密码、查询参数或 # 片段');
  if (url.protocol !== (ws ? 'wss:' : 'https:') && !(local && url.protocol === (ws ? 'ws:' : 'http:')))
    throw Error(ws ? '请填写 wss:// 开头的 Gateway 地址，只有本机回环地址可用 ws://' : '请使用 https 服务地址');
  // The WebSocket request target can be signed. Do not reserialize searchParams
  // or trim trailing slashes from either the path or the last parameter.
  const endpoint = ws && (url.pathname !== '/' || url.search) ? url.href : url.href.replace(/\/+$/, '');
  return { id: randomUUID(), token: webapp ? '' : token, username, url: endpoint,
    ...(webapp && { hermesAuth: 'webapp', cookies: {} }) };
}

export class CloudAgent implements HubAdapter, ChatAgent {
  private config?: Config;
  private webapp?: HermesWebapp;
  private claw?: ClawGateway;
  private paths = new Map<string,string>();
  private updates = new Map<string, () => void>();
  private streams = new Map<string,HermesRun>();
  private active = new Set<string>();
  private lifetime = new AbortController();
  private configuring = false;
  private versions = new Map<string, {expected_revision:number; expected_generation?:number}>();
  private models?: { expires: number; request: Promise<ModelOption[]> };
  private probe?: Awaited<ReturnType<CloudAgent['inventory']>>;
  constructor(readonly kind: Cloud, private store: Storage) {}
  async restore() {
    const saved = await this.store.load(this.kind);
    if (saved && (saved.id !== this.config?.id || this.lifetime.signal.aborted)) this.install(saved);
    return !!this.config;
  }
  private install(config?: Config, verifying = false) {
    this.suspend();
    this.config = config;
    this.lifetime = new AbortController();
    this.errors.clear();
    this.paths.clear();
    this.active.clear();
    this.models = this.probe = undefined;
    if (this.kind === 'hermes-web' && config?.hermesAuth === 'webapp') {
      const signal = this.lifetime.signal;
      this.webapp = new HermesWebapp(config.url, { ...config.cookies }, async cookies => {
        if (signal.aborted) return;
        config.cookies = cookies;
        if (!verifying && !this.configuring) await this.store.save(this.kind, config);
      }, (id, type, payload) => {
        if (signal.aborted) return;
        const run = this.streams.get(id);
        if (type === 'message.delta' && run && typeof payload?.text === 'string') run.reply += payload.text;
        else if (['message.complete', 'error', 'disconnected'].includes(type)) {
          this.streams.delete(id);
          if (run && (type !== 'message.complete' || payload?.status === 'error'))
            this.errors.set(id, type === 'disconnected' ? 'Hermes 连接中断，请检查远程任务状态' : 'Hermes 执行失败，请检查远程会话');
        } else return;
        this.updates.get(id)?.();
      });
    }
    this.claw = config?.key ? new ClawGateway(config.url, config.token, config.key, (id,state) => {
      if (!id || !this.updates.has(id)) return;
      if (state === 'delta') this.active.add(id);
      else this.active.delete(id);
      this.updates.get(id)?.();
    }) : undefined;
  }
  async configure(input: Input | null) {
    if (this.configuring) throw Error('正在连接，请稍候');
    this.configuring = true;
    const candidate = new CloudAgent(this.kind, this.store);
    try {
      const config = input ? cloudConfig(this.kind, input) : undefined;
      if (config && this.kind === 'openclaw') {
        // Keep device identity across pairing-required responses, never
        // persist a rejected token or replace the last working connection.
        const identity = await this.store.load('openclaw-identity');
        // A proxy may route different query strings to different gateways.
        // Bind pairing to the complete endpoint without retaining rejected signatures.
        const endpointHash = createHash('sha256').update(config.url).digest('hex');
        const pairedKey = this.config?.url === config.url ? this.config.key : undefined;
        const pendingKey = identity?.endpointHash === endpointHash || identity?.url === config.url
          ? identity.key : undefined;
        config.key = pairedKey ?? pendingKey ?? gatewayKey();
        await this.store.save('openclaw-identity', {endpointHash, key:config.key});
      }
      if (config) {
        candidate.install(config, true);
        if (candidate.webapp) await candidate.webapp.login(config.username!, input!.token);
        await candidate.inventory();
      }
      await this.store.save(this.kind, config ?? null);
      this.install(config);
    } finally { candidate.suspend(); this.configuring = false; }
  }
  suspend() {
    this.lifetime.abort();
    this.streams.clear();
    void this.webapp?.close();
    this.webapp = undefined;
    this.claw?.close();
    this.updates.clear();
  }
  private check(device: string) {
    if (!this.config || device !== this.config.id || this.lifetime.signal.aborted) throw mismatch();
    return this.config;
  }
  private async http(path: string, body?: object, cwd?: string, timeout = 18000) {
    const c = this.config!;
    if (c.hermesAuth === 'webapp') throw mismatch();
    const authorization = this.kind === 'hermes-web' ? 'Bearer ' + c.token :
      'Basic ' + Buffer.from(this.kind === 'cursor' ? c.token + ':' : c.username + ':' + c.token).toString('base64');
    const url = new URL(c.url + path);
    if (cwd) url.searchParams.set('directory', cwd);
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(timeout)]);
    try {
      const res = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'error', signal,
        headers: { Authorization: authorization, Accept: 'application/json', ...(body && {'Content-Type':'application/json'}) },
        ...(body && { body: JSON.stringify(body) }) });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error('远程服务 HTTP ' + res.status + ([401,403].includes(res.status) ? '，请检查凭据和访问权限' : ''));
      }
      if (res.status === 204) return;
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of res.body as any) {
        length += chunk.length;
        if (length > 32 * 1024 * 1024) throw Error('远程响应超过 32 MB');
        chunks.push(Buffer.from(chunk));
      }
      return length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('远程')) throw e;
      throw Error(signal.aborted ? '远程请求超时或已取消' : '无法读取 Agent 接口，请核对地址、证书和服务版本');
    }
  }
  private row(r: any): Session {
    const id = nativeId(this.kind === 'openclaw' ? r.key : r.id);
    const repo = r.source?.repository || r.repos?.[0]?.url || r.git?.branches?.[0]?.repoUrl;
    const cwd = this.kind === 'opencode-web' ? r.directory : this.kind === 'cursor' && repo ?
      '/' + repo.replace(/^(https?:\/\/)?github.com\//,'') : '/';
    if (cwd && cwd !== '/') this.paths.set(id,cwd);
    return { id, title: r.title || r.name || r.label || r.displayName || r.derivedTitle || r.preview || '',
      updated_at: timestamp(r.time?.updated ?? r.updatedAt ?? r.last_active ?? r.started_at ?? r.createdAt),
      cwd: this.paths.get(id) || '/', ...(this.kind === 'cursor' && { activity: running(r.status) ? 'turn' : 'idle' }) };
  }
  private async inventory(cursor?: string) {
    let rows: any[], next: string | undefined;
    switch (this.kind) {
      case 'opencode-web': {
        const result = await this.http('/experimental/session?limit=100' + (cursor ? '&before=' + encode(cursor) : ''))
          .catch(async e => { if (cursor) throw e; return this.http('/session'); });
        rows = list(result);
        if (rows.length === 100 && rows.at(-1)?.time?.updated) next = String(rows.at(-1).time.updated);
        rows = rows.filter(r => !r.time?.archived);
        break;
      }
      case 'openclaw': {
        const result = await this.claw!.call('sessions.list',{limit:100, ...(cursor && {offset:Number(cursor)})});
        rows = list(result.sessions);
        if (result.hasMore && result.nextOffset != null) next = String(result.nextOffset);
        break;
      }
      case 'cursor': {
        const result = await this.http('/v1/agents?limit=50' + (cursor ? '&cursor=' + encode(cursor) : ''));
        rows = list(result.items).filter(r => r.status !== 'ARCHIVED');
        next = result.nextCursor;
        break;
      }
      case 'hermes-web': {
        const offset = Number(cursor || 0);
        const path = '/api/sessions?limit=100&offset=' + offset;
        const webapp = this.webapp;
        const result = webapp ? await webapp.http(path + '&order=recent') : await this.http(path);
        const page = list(webapp ? result.sessions : result.data);
        if (webapp) for (const row of page) {
          if (Number.isSafeInteger(row.runtime_revision)) this.versions.set(row.id,{
            expected_revision:row.runtime_revision,expected_generation:row.runtime_generation ?? undefined,
          });
        }
        rows = page.filter(r => !r.archived && !r.hidden);
        if (page.length && (webapp ? result.total > offset + page.length : result.has_more))
          next = String(offset + page.length);
        break;
      }
    }
    return {items: rows.map(r => this.row(r)), has_more: !!next, next_page_token: next};
  }
  async devices() {
    const c = this.config!;
    const page = await this.inventory();
    this.check(c.id);
    this.probe = page;
    return { devices: [{device_id:c.id,alias:this.kind === 'cursor' ? 'Cloud Agents' : new URL(c.url).host,status:'online'}] };
  }
  async sessions(device: string, cursor?: string) {
    this.check(device);
    if (!cursor && this.probe) { const page = this.probe; this.probe = undefined; return page; }
    return this.inventory(cursor);
  }
  private projectCache?: { device:string; expires:number; value:Promise<string[]> };
  async projects(device: string) {
    this.check(device);
    if (this.projectCache?.device === device && Date.now() < this.projectCache.expires) return this.projectCache.value;
    const value = this.fetchProjects(device);
    this.projectCache = { device, expires:Date.now() + (this.kind === 'cursor' ? 300000 : 60000), value };
    return value.catch(error => {
      if (this.projectCache?.value === value) this.projectCache.expires = Date.now()+15000;
      throw error;
    });
  }
  private async fetchProjects(device: string) {
    this.check(device);
    if (this.kind === 'cursor') return list((await this.http('/v1/repositories',undefined,undefined,45000)).items)
      .map(r => new URL(r.url).pathname).filter(validRepo);
    if (this.kind === 'opencode-web') return list(await this.http('/project')).map(r => r.worktree).filter(p => p?.startsWith('/') && p !== '/');
    return [];
  }
  async sessionAction(device:string,id:string,action:SessionAction,value?:string) {
    this.check(device);
    const path = this.path(id);
    if (action === 'rename' && !value?.trim()) throw Error('请输入标题');
    if (this.webapp) {
      if (action === 'fork') {
        if (value) throw Error('Hermes 仅支持完整对话分叉');
        return this.row({id:await this.webapp.create(undefined,id),createdAt:Date.now()});
      }
      const version=this.versions.get(id);
      const fence=version ? {request_id:randomUUID(),...version} : {};
      if(action==='delete') {
        const query=new URLSearchParams(Object.entries(fence).filter(([,v])=>v!=null).map(([k,v])=>[k,String(v)]));
        await this.webapp.http(path+(query.size?'?'+query:''),undefined,'DELETE');
      } else if (action==='rename'||action==='archive') {
        const response=await this.webapp.http(path,{...fence,...(action==='rename'?{title:value}:{archived:true})},'PATCH');
        const revision=response.runtime_revision ?? response.session?.runtime_revision;
        if (Number.isSafeInteger(revision)) this.versions.set(id,{...version,expected_revision:revision});
      } else throw Error('Hermes 不支持此操作');
      return;
    }
    if(action==='rename' && this.claw?.supports('sessions.patch')) {
      await this.claw.call('sessions.patch',{key:id,label:value}); return;
    }
    if(action==='delete' && this.claw?.supports('sessions.delete')) {
      const result=await this.claw.call('sessions.delete',{key:id});
      if(result?.deleted===false) throw Error('网关未删除会话');
      return;
    }
    throw Error('此网关不提供该操作');
  }
  private async catalog(): Promise<ModelOption[]> {
    if (this.webapp) {
      const options = await this.webapp.http('/api/model/options');
      return list(options.providers).flatMap(p=>Array.isArray(p.models) && p.slug ?
        p.models.filter((m:any)=>typeof m==='string' && m && !p.unavailable_models?.includes(m))
          .map((m:string)=>({id:p.slug+':'+m,name:m,group:p.name||p.slug,isDefault:options.provider===p.slug && options.model===m})):[]);
    }
    if (this.claw?.supports('models.list')) {
      return list((await this.claw.call('models.list',{})).models).filter(m=>m.provider && m.id)
        .map(m=>({id:m.provider+'/'+m.id,name:m.name||m.id,group:m.provider}));
    }
    if (this.kind === 'cursor') return list((await this.http('/v1/models')).items).map(m => ({id:m.id,name:m.displayName || m.id}));
    if (this.kind !== 'opencode-web') return [];
    const data = await this.http('/provider');
    return list(data.all).filter(p => data.connected?.includes(p.id)).flatMap(p => Object.values(p.models || {}).map((m:any) =>
      ({id:p.id + '/' + m.id, name:m.name || m.id, group:p.name || p.id})));
  }
  async deviceOptions(device: string, refresh = false) {
    this.check(device);
    if (refresh || !this.models || this.models.expires < Date.now())
      this.models = {expires:Date.now()+60000,request:this.catalog().catch(() => {this.models=undefined;return [];})};
    const actions:SessionAction[]=this.webapp?['rename','archive','fork','delete']:[];
    if(this.claw?.supports('sessions.patch')) actions.push('rename');
    if(this.claw?.supports('sessions.delete')) actions.push('delete');
    return { models:await this.models.request, actions, workspace:false,dispatch:false };
  }
  async capabilities(device: string) {
    return { ...noCapabilities(), models: this.webapp || (this.claw && !this.claw.supports('sessions.patch')) || this.kind === 'cursor' ? [] : (await this.deviceOptions(device)).models };
  }
  async createSession(device: string, cwd: string, options: CreateOptions = {}): Promise<Session> {
    this.check(device);
    if (this.kind === 'cursor') throw Error('请选择 GitHub 仓库并发送第一条消息');
    if (this.kind === 'openclaw') {
      const result = await this.claw!.call('sessions.create',options.model ? {model:options.model} : {});
      return this.row({...result.entry,key:result.key});
    }
    if (this.webapp) return this.row({id:await this.webapp.create(options.model),createdAt:Date.now()});
    if (this.kind === 'hermes-web') return this.row((await this.http('/api/sessions', {})).session);
    if (!cwd.startsWith('/') || cwd.includes('\0')) throw Error('请填写 OpenCode 远程项目绝对路径');
    return this.row(await this.http('/session', {}, cwd));
  }
  // Cursor allocates the real agent ID only after accepting the first prompt.
  async launch(device: string, cwd: string, text: string, model?: string) {
    this.check(device);
    if (this.kind !== 'cursor' || !validRepo(cwd)) throw Error('请选择 GitHub 仓库或填写 owner/repo');
    const repo = 'https://github.com' + cwd;
    const {agent} = await this.http('/v1/agents', {prompt:{text},repos:[{url:repo}],...(model && {model:{id:model}})}, undefined, 60000);
    return this.row({...agent, source:{repository:repo},status:'CREATING'});
  }
  private path(id: string) {
    const key = encode(nativeId(id));
    return this.kind === 'hermes-web' ? '/api/sessions/' + key : this.kind === 'cursor' ? '/v1/agents/' + key : '/session/' + key;
  }
  private async startHermes(id:string,text:string,messageId:string) {
    if (this.streams.has(id)) throw Error('Hermes 正在回复');
    const run:HermesRun = {id:randomUUID(), prompt:text,reply:'',controller:new AbortController()};
    this.streams.set(id,run);
    if (this.webapp) {
      this.errors.delete(id);
      try { return await this.webapp.send(id, text, messageId); }
      catch (e) {
        if (this.streams.get(id) === run) this.streams.delete(id);
        throw e;
      }
    }
    const signal = AbortSignal.any([this.lifetime.signal,run.controller.signal]);
    const cfg=this.config!;
    let started=false;
    await new Promise<void>((resolve,reject)=>{
      const timeout=setTimeout(()=>run.controller.abort(),30000);
      const notify=()=>{ if(!signal.aborted) this.updates.get(id)?.(); };
      void fetch(cfg.url+this.path(id)+'/chat/stream',{
        redirect:'error',signal,method:'POST',headers:{Authorization:'Bearer '+cfg.token,Accept:'text/event-stream','Content-Type':'application/json'},
        body:JSON.stringify({message:text})
      }).then(res=>readHermes(res,run,notify,()=>{
        started=true;
        clearTimeout(timeout);
        resolve();
      })).catch(()=>{
        if(!started) reject(Error('Hermes 未确认接收，请检查主机和会话后再试'));
        else if(!signal.aborted) run.failure='Hermes 事件流中断或执行失败，请检查主机会话';
      }).finally(()=>{
        clearTimeout(timeout);
        if(this.streams.get(id)!==run)return;
        this.streams.delete(id);
        if(run.failure) this.errors.set(id,run.failure);
        this.updates.get(id)?.();
      });
    });
  }
  private errors=new Map<string,string>();
  async send(device: string, id: string, text: string, messageId: string, options: SendOptions = {}) {
    this.check(device);
    if (!text.trim() || options.attachments?.length) throw Error('该连接目前仅支持文本消息');
    const path = this.path(id);
    switch (this.kind) {
      case 'openclaw':
        if (options.model && this.claw!.supports('sessions.patch')) await this.claw!.call('sessions.patch',{key:id,model:options.model});
        await this.claw!.call('chat.send',{sessionKey:id, message:text,idempotencyKey:messageId,deliver:false});
        this.active.add(id);
        break;
      case 'cursor':
        await this.http(path + '/runs', {prompt:{text}});
        break;
      case 'hermes-web':
        await this.startHermes(id,text,messageId);
        break;
      case 'opencode-web': {
        const [providerID,...parts] = options.model?.split('/') || [];
        await this.http(path + '/prompt_async', {parts:[{type:'text',text}],
          ...(providerID && parts.length && {model:{providerID, modelID:parts.join('/')}})},this.paths.get(id));
      }
    }
    this.updates.get(id)?.();
  }
  async abort(device: string, id: string) {
    this.check(device);
    const path = this.path(id);
    if (this.kind === 'openclaw') await this.claw!.call('chat.abort',{sessionKey:id});
    else if (this.kind === 'opencode-web') await this.http(path + '/abort',{},this.paths.get(id));
    else if (this.kind === 'cursor') {
      const run = (await this.http(path + '/runs?limit=1')).items[0];
      if (run && running(run.status)) await this.http(path + '/runs/' + encode(nativeId(run.id)) + '/cancel',{});
    } else if (this.webapp) {
      const run = this.streams.get(id);
      await this.webapp.interrupt(id);
      if (this.streams.get(id) === run) this.streams.delete(id);
    }
    else if (this.streams.has(id)) this.streams.get(id)!.controller.abort();
    else throw Error('请在 Hermes 主机上停止任务');
    this.active.delete(id);
    this.updates.get(id)?.();
  }
  async answer(): Promise<never> { throw Error('请在 Agent 原生客户端处理审批'); }
  async older() { return { turns:[], has_more:false }; }

  private async history(id: string) {
    const path = this.path(id);
    switch (this.kind) {
      case 'openclaw': {
        const page = await this.claw!.call('chat.history',{sessionKey:id,limit:200});
        return transcript(page.messages,this.active.has(id));
      }
      case 'hermes-web': return transcript(this.webapp ? await this.webapp.messages(id)
        : (await this.http(path+'/messages')).data,false);
      case 'cursor': {
        const [history, runs] = await Promise.all([
          this.http('/v0/agents/'+encode(id)+'/conversation').catch(e => {
            if (/HTTP (404|410)/.test(e.message)) return null;
            throw e;
          }),
          this.http(path + '/runs?limit=20'),
        ]);
        const latest = list(runs.items)[0];
        if (history?.messages?.length || !latest) return transcript(history?.messages || [], running(latest?.status));
        // V1 does not include past prompts in its runs endpoint. Never
        // synthesize a user message from an agent name or an execution log.
        const run = await this.http(path + '/runs/' + encode(nativeId(latest.id)));
        return transcript([{id:run.id,role:'assistant',text:run.result || run.status,createdAt:run.updatedAt}],running(run.status));
      }
      case 'opencode-web': {
        const cwd = this.paths.get(id);
        const [messages, status] = await Promise.all([this.http(path+'/message',undefined,cwd),this.http('/session/status',undefined,cwd)]);
        return transcript(messages, ['busy','retry'].includes(status[id]?.type));
      }
    }
  }
  watch(device: string, id: string | undefined, frame: (f:Frame)=>void, status:(s:string)=>void) {
    if (!id) return () => {};
    this.check(device);
    const signal = this.lifetime.signal;
    let timer: ReturnType<typeof setTimeout>, stopped = false, pending = false, repeat = false;
    let previous = '', connected = false, failures = 0;
    let cached: ReturnType<typeof transcript>|undefined;
    let scheduled = false;
    const refresh = () => {
      if (scheduled || stopped || signal.aborted) return;
      if (pending) { repeat = true; return; }
      clearTimeout(timer);
      scheduled = true; timer = setTimeout(read, 180);
    };
    const read = async () => {
      if (stopped || signal.aborted) return;
      scheduled = false; pending = true;
      let delay = 30000;
      try {
        const run = this.streams.get(id);
        if (!run || !cached) cached = await this.history(id);
        let turns = cached;
        if (run && this.streams.get(id) === run) {
          const last=cached.at(-1);
          const base=last?.items.length===1 && last.items[0].type==='user_message' && last.items[0].text===run.prompt ? cached.slice(0,-1) : cached;
          turns=[...base,{turn_id:run.id, ordinal:base.length, status:'running', items:[
            {item_id:run.id+'-user',type:'user_message',text:run.prompt},
            ...(run.reply?[{item_id:run.id+'-reply',type:'assistant_message',text:run.reply}]:[])]}];
        }
        if (stopped || signal.aborted) return;
        if (turns.at(-1)?.status === 'running') delay = this.kind === 'cursor' ? 5000 : 1800;
        const next = JSON.stringify(turns);
        if (!connected) status('已连接');
        if (next !== previous || !connected)
          frame({type:'turns',session_id:id,agent_id:'main',turns,has_more:false,history_replay:true});
        const error=this.errors.get(id);
        if(error) {this.errors.delete(id);frame({type:'turns.failed',session_id:id,msg:error});}
        previous = next;
        connected = true;
        failures = 0;
      } catch (e) {
        if (stopped || signal.aborted) return;
        const msg = e instanceof Error ? e.message : '读取远程对话失败';
        if (connected || !failures) status(msg);
        if (!previous && !failures) frame({type:'turns.failed',session_id:id,msg});
        connected = false;
        delay = Math.min(60000,3000*2**failures++);
      } finally {
        pending = false;
        if (!stopped && !signal.aborted) timer = setTimeout(read,repeat ? 300 : delay);
        repeat = false;
      }
    };
    this.updates.set(id, refresh);
    void read();
    return () => { stopped = true; clearTimeout(timer); if (this.updates.get(id) === refresh) this.updates.delete(id); };
  }
}

function validRepo(cwd: string) {
  return /^\/[a-zA-Z0-9_-]+\/(?!\.\.?$)[a-zA-Z0-9_.-]+$/.test(cwd);
}

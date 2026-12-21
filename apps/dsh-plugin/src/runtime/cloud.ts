import { openCodeControls, openCodeInput, openCodeSkills } from './opencode-controls';
import { cloudCapabilities, openPermissions } from './cloud-capabilities';
import { OpenCodeHistory, openCodeFrames } from './opencode-history';
import type {NativeRequest} from '@agento/core/session-native';
import {serveOpenCode} from './native-local';
import {processRPC,localAvailable} from './process';
import {NativeEvents,answers,plan} from './native-events';
import {projectFolders, projectPath} from '@agento/core/project-folders';
import {artifactPath,checkedArtifact} from '@agento/core/artifacts';
import {textAttachments} from '@agento/core/agent';
import type {AppStream} from '@agento/core/stdio';
import { HermesControls, hermesTurns } from './hermes-controls';
import { submitHermes } from './hermes-attachments';
import { HermesWebapp } from './hermes-webapp';
import { readHermes, type HermesRun } from './hermes-stream';
import { createHash, randomUUID } from 'node:crypto';
import { noCapabilities, type ChatAgent, type SessionAction, type ModelOption, type SendOptions, type CreateOptions } from '@agento/core/agent';
import type { HubAdapter } from '@agento/core/hub';
import type { Session, Frame } from '@agento/core/kimi';
import { ClawHistory, clawTurns } from './openclaw-history';
import { ClawGateway, gatewayKey } from './openclaw';
import { list, timestamp, transcript } from './cloud-history';

import { cloudProviders as cloudIds } from '@agento/core/hub';
type Cloud = typeof cloudIds[number];
type Input = { url: string; token: string; username?: string; approvals?:boolean; admin?:boolean; hermesAuth?: 'webapp' };
type Config = Input & { id: string; key?: string; cookies?: Record<string, string> };
type Storage = { load(name: string): Promise<any>; save(name: string, value: any): Promise<any> };
function permissionRules(mode:string){
 if(!openPermissions.some(m=>m.id===mode))throw Error('无效的 OpenCode 权限');
 const rule=(permission:string,action:string)=>({permission,pattern:'*',action});
 if(mode==='full-access')return [rule('*','allow')];
 if(mode==='read-only')return [rule('*','deny'),rule('read','allow'),rule('list','allow'),rule('glob','allow'),rule('grep','allow'),rule('external_directory','deny')];
 return [rule('*','ask'),rule('read','allow'),...(mode==='edit'?[rule('edit','allow')]:[]),rule('external_directory','ask')];
}
const encode = encodeURIComponent;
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
  try { url = new URL(input.url); }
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
    ...(ws&&input.admin===true&&{admin:true}),
    ...(ws&&input.approvals===true&&{approvals:true}),
    ...(webapp && { hermesAuth: 'webapp', cookies: {} }) };
}

export class CloudAgent implements HubAdapter, ChatAgent {
  private config?: Config;
  private webapp?: HermesWebapp;
  private claw?: ClawGateway;
  private clawHistory?: ClawHistory;
  private paths = new Map<string,string>();
  private updates = new Map<string, () => void>();
  private streams = new Map<string,HermesRun>();
  private active = new Set<string>();
  private lifetime = new AbortController();
  private configuring = false;
  private versions = new Map<string, {expected_revision:number; expected_generation?:number}>();
  private models?: { expires: number; request: Promise<ModelOption[]> };
  private openCommands=new Set<string>();
  private openHistory?: OpenCodeHistory;
  private openCodeHistory() {
    const signal = this.lifetime.signal;
    return this.openHistory ??= new OpenCodeHistory((...args) => {
      signal.throwIfAborted();
      return this.http(...args);
    });
  }
  private probe?: Awaited<ReturnType<CloudAgent['inventory']>>;
  private child?:()=>void;
  private startup?:Promise<void>;
  private tui?:AppStream;
  private hermes?:HermesControls;
  private refs=new Map<string,string>();
  private attaching=new Map<string,Promise<string>>();
  private events=new Map<string,NativeEvents>();
  private runs=new Map<string,string>();
  constructor(readonly kind: Cloud, private store: Storage,private local?:'opencode'|'hermes-local') {}
  private state(id:string){
    if(!this.events.has(id)) this.events.set(id,new NativeEvents());
    return this.events.get(id)!;
  }
  private onEvent(id:string,type:string,payload:any){
    const events=this.state(id);
    events.update(type,payload);
    if(type==='message.complete'&&payload?.usage)events.usage=payload.usage;
    const run=this.streams.get(id);
    if(type==='message.delta'&&run&&typeof payload?.text==='string')run.reply+=payload.text;
    if(['message.complete','error','disconnected'].includes(type)){
      this.streams.delete(id);
      if(run&&type==='message.complete'&&payload?.status!=='error'){
        const reply=payload?.text||run.reply;
        if(reply)events.final={id:run.id,prompt:run.prompt,reply};
      }
      if(run&&(type!=='message.complete'||payload?.status==='error'))this.errors.set(id,type==='disconnected'?'Hermes 连接中断，请检查远程任务状态':'Hermes 执行失败，请检查远程会话');
    }
    this.updates.get(id)?.();
  }
  private async startLocal(){
    this.lifetime.abort();
    this.openHistory=undefined;
    this.openCommands.clear();
    const lifetime=this.lifetime=new AbortController();
    const exit=()=>{if(this.lifetime===lifetime&&!lifetime.signal.aborted){this.config=undefined;this.startup=undefined;for(const id of this.updates.keys())this.onEvent(id,'disconnected',{});this.refs.clear();}};
    let url='http://127.0.0.1',token='';
    if(this.local==='opencode'){
      const server=await serveOpenCode(exit);
      if(lifetime.signal.aborted){server.close();throw mismatch()}
      this.child=server.close;url=server.url;token=server.token;
    }else{
      const rpc=await processRPC('hermes-local');
      if(lifetime.signal.aborted){rpc.close();throw mismatch()}
      const controls=await HermesControls.discover(rpc);
      if(lifetime.signal.aborted||rpc.isClosed){rpc.close();throw mismatch()}
      this.tui=rpc;
      this.hermes=controls;
      rpc.subscribeClose(exit);
      rpc.subscribe(m=>{
        if(m.method!=='event'||lifetime.signal.aborted)return;
        for(const [id,live] of this.refs) if(live===m.params.session_id)this.onEvent(id,m.params.type,m.params.payload);
      });
    }
    this.config={id:'localhost',username:'opencode',url,token};
  }
  private async attach(id?:string,params:object={}):Promise<string>{
    if (this.webapp && id) return this.webapp.live(id);
    const rpc=this.tui!;
    if(id&&this.refs.has(id))return this.refs.get(id)!;
    if(id&&this.attaching.has(id))return this.attaching.get(id)!;
    const work=(async()=>{
      const ref=await rpc.rpc(id?'session.resume':'session.create',id?{session_id:id}:params);
      const stored=nativeId(ref.stored_session_id||ref.resumed||ref.session_key||id);
      if(rpc!==this.tui||id&&stored!==id)throw mismatch();
      this.refs.set(stored,nativeId(ref.session_id));
      if(ref.info?.cwd)this.paths.set(stored,ref.info.cwd);
      return id?ref.session_id:stored;
    })();
    if(id)this.attaching.set(id,work);
    try{return await work}finally{if(id)this.attaching.delete(id)}
  }
  async restore() {
    if(this.local){
      if(!await localAvailable(this.local))return false;
      if(!this.config)await (this.startup??=this.startLocal().catch(e=>{this.startup=undefined;throw e}));
      return !!this.config;
    }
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
        if(!signal.aborted)this.onEvent(id,type,payload);
      });
    }
    this.claw = config?.key ? new ClawGateway(config.url, config.token, config.key, (id,state) => {
      if (!id || (!this.updates.has(id)&&!this.active.has(id))) return;
      if (state === 'delta') this.active.add(id);
      else this.active.delete(id);
      this.updates.get(id)?.();
    },(event,p)=>{
      if(event==='gateway.disconnect'){
        this.runs.clear();this.active.clear();
        for(const [id,state] of this.events){state.pending.clear();this.updates.get(id)?.()}
        return;
      }
      const id=p?.sessionKey||this.runs.get(p?.runId);
      if(event==='chat'&&p.state!=='delta')this.runs.delete(p.runId);
      if(!id||!this.updates.has(id)&&!this.active.has(id))return;
      if(event==='agent'&&p.stream==='tool')this.onEvent(id,'tool.'+(p.data?.phase==='result'?'complete':p.data?.phase),p.data);
      if(event==='agent'&&p.stream==='lifecycle'){
        if(p.data?.phase==='start')this.active.add(id);
        else if(['end','error'].includes(p.data?.phase))this.active.delete(id);
        this.updates.get(id)?.();
      }
      if(event==='agent'&&p.stream==='subagent')this.onEvent(id,'subagent.'+p.data?.phase,p.data);
      if(event==='session.message')this.updates.get(id)?.();
      if(event==='session.approval'&&(!p.sourceSessionKey||p.sourceSessionKey===id)&&config.approvals&&this.claw?.allows('operator.approvals')){
        this.state(id).approval(id,p.approval);
        this.updates.get(id)?.();
      }
      if(event==='sessions.changed'||event==='session.message')this.updates.get(id)?.();
    },config.approvals,config.admin) : undefined;
    this.clawHistory = this.claw ? new ClawHistory(this.claw, id => this.active.has(id)||!!this.events.get(id)?.pending.size) : undefined;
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
    this.openHistory=undefined;
    this.openCommands.clear();
    if(this.local)this.config=undefined;
    this.localRows.clear();this.tui?.close();this.tui=undefined;this.hermes=undefined;this.refs.clear();this.attaching.clear();
    this.child?.();this.child=undefined;this.startup=undefined;this.events.clear();this.runs.clear();this.active.clear();this.models=undefined;this.probe=undefined;
    this.projectCache = undefined;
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
  private async http(path: string, body?: object, cwd?: string, timeout = 18000,method=body?'POST':'GET',patch=false) {
    const c = this.config!;
    if (c.hermesAuth === 'webapp') throw mismatch();
    const authorization = this.kind === 'hermes-web' ? 'Bearer ' + c.token :
      'Basic ' + Buffer.from(c.username + ':' + c.token).toString('base64');
    const url = new URL(c.url + path);
    if (cwd) url.searchParams.set('directory', cwd);
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(timeout)]);
    try {
      const res = await fetch(url, { method, redirect: 'error', signal,
        headers: { Authorization: authorization, Accept: patch?'text/x-diff':'application/json', ...(body && {'Content-Type':'application/json'}) },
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
      if(patch){
        if(!/^text\/(x-diff|plain)\b/i.test(res.headers.get('content-type')||''))throw Error('远端未提供 Git 补丁');
        return Buffer.concat(chunks).toString();
      }
      return length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('远程')) throw e;
      throw Error(signal.aborted ? '远程请求超时或已取消' : '无法读取 Agent 接口，请核对地址、证书和服务版本');
    }
  }
  private row(r: any): Session {
    const id = nativeId(this.kind === 'openclaw' ? r.key : r.id);
    const cwd = this.kind==='hermes-web' ? (r.cwd||r.metadata?.cwd||this.paths.get(id)) : this.kind === 'opencode-web' ? r.directory : '/';
    if (cwd && cwd !== '/') this.paths.set(id,cwd);
    return { id, title: r.title || r.name || r.label || r.displayName || r.derivedTitle || r.preview || '',
      updated_at: timestamp(r.time?.updated ?? r.updatedAt ?? r.last_active ?? r.started_at ?? r.createdAt),
      cwd: this.paths.get(id) || '/' };
  }
  private async inventory(cursor?: string, archived = false) {
    let rows: any[], next: string | undefined;
    switch (this.kind) {
      case 'opencode-web': {
        // OpenCode excludes even a zero archive timestamp unless archived=true.
        const path = '/experimental/session?limit=100&archived=true';
        const result = await this.http(path + (cursor ? '&before=' + encode(cursor) : ''))
          .catch(async e => { if (cursor) throw e; return this.http('/session'); });
        rows = list(result);
        if (rows.length === 100 && rows.at(-1)?.time?.updated) next = String(rows.at(-1).time.updated);
        rows = rows.filter(r => !!r.time?.archived === archived);
        break;
      }
      case 'openclaw': {
        const result = await this.claw!.call('sessions.list',{limit:100, ...(cursor && {offset:Number(cursor)})});
        rows = list(result.sessions);
        if (result.hasMore && result.nextOffset != null) next = String(result.nextOffset);
        break;
      }
      case 'hermes-web': {
        if(this.tui){
          const limit=Number(cursor||0)+100;
          const value=await this.tui.rpc('session.list',{limit:limit+1});
          rows=list(value.sessions).slice(limit-100,limit);
          for(const item of rows) this.localRows.set(item.id,this.row(item));
          if(value.sessions.length>limit)next=String(limit);
          break;
        }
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
        rows = page.filter(r => !!r.archived === archived && !r.hidden);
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
    return { devices: [{device_id:c.id,alias:this.local?'本机 · '+(this.tui?'Hermes':'OpenCode'):new URL(c.url).host,status:'online'}] };
  }
  async sessions(device: string, cursor?: string) {
    this.check(device);
    if (!cursor && this.probe) { const page = this.probe; this.probe = undefined; return page; }
    return this.inventory(cursor);
  }
  // session.list omits archived rows. Retain only identifiers and display
  // metadata for archives confirmed through this connector, never messages.
  private archiveWrites = Promise.resolve();
  private async localArchives(): Promise<Session[]> {
    return list(await this.store.load('hermes-archives'));
  }
  private async tuiArchive(id:string, archived:boolean) {
    const rpc = this.tui!;
    const pending = this.archiveWrites.then(async()=>{
      if (this.tui !== rpc || this.streams.has(id)) throw Error('会话已变化或正在运行');
      const rows = await this.localArchives();
      const ack = await rpc.rpc('session.archive',{session_id:this.refs.get(id) || id, archived});
      if (ack?.session_key !== id || ack.archived !== archived) throw Error('Hermes 未确认归档变更');
      this.probe = undefined;
      const remaining = rows.filter(r=>r.id!==id);
      if (archived) remaining.push(this.localRows.get(id) || this.row({id,title:id}));
      await this.store.save('hermes-archives',remaining);
    });
    this.archiveWrites = pending.catch(()=>{});
    return pending;
  }
  private localRows = new Map<string, Session>();
  async archivePage(device: string, cursor?: string) {
    this.check(device);
    if (this.tui) return {items:await this.localArchives(),has_more:false};
    if (!this.webapp && this.kind !== 'opencode-web') return { items: [], has_more: false };
    return this.inventory(cursor, true);
  }
  async unarchive(device: string, id: string) {
    this.check(device);
    if (this.tui) return this.tuiArchive(id,false);
    const path = this.path(id);
    this.probe = undefined;
    if (this.webapp) {
      const response = await this.patchWebapp(id, { archived: false });
      const session = response.session ?? response;
      if (session.archived) throw Error('Hermes 没有恢复该对话');
      if (session.id === id && session.title) return this.row(session);
      return;
    }
    if (this.kind !== 'opencode-web') throw Error('此 Agent 不提供恢复归档');
    const session = await this.http(path, { time: { archived: 0 } }, this.paths.get(id), 18000, 'PATCH');
    if (session.id !== id || session.time?.archived) throw Error('OpenCode 没有恢复该对话');
    return this.row(session);
  }
  private async patchWebapp(id: string, changes: object) {
    const version = this.versions.get(id);
    const fence = version ? { request_id: randomUUID(), ...version } : {};
    const response = await this.webapp!.http(this.path(id), { ...fence, ...changes }, 'PATCH');
    const revision = response.runtime_revision ?? response.session?.runtime_revision;
    if (Number.isSafeInteger(revision)) this.versions.set(id, { ...version, expected_revision: revision });
    return response;
  }
  async projectFolders(device:string, path?:string) {
    this.check(device);
    if (!this.webapp) throw Error('请先连接 Hermes WebApp');
    const root = projectPath(path || '/');
    const page = await this.webapp.http('/api/files?path='+encode(root));
    if (!Array.isArray(page?.entries)) throw Error('Hermes 未返回目录');
    return projectFolders(page.path || root, page.entries.filter((e:any)=>e.is_directory || e.type==='directory').map((e:any)=>e.name));
  }
  private projectCache?: { device:string; expires:number; value:Promise<string[]> };
  async projects(device: string) {
    this.check(device);
    if (this.projectCache?.device === device && Date.now() < this.projectCache.expires) return this.projectCache.value;
    const value = this.fetchProjects(device);
    this.projectCache = { device, expires:Date.now() + (60000), value };
    return value.catch(error => {
      if (this.projectCache?.value === value) this.projectCache.expires = Date.now()+15000;
      throw error;
    });
  }
  private async fetchProjects(device: string) {
    this.check(device);
    if (this.kind === 'opencode-web') return list(await this.http('/project')).map(r => r.worktree).filter(p => p?.startsWith('/') && p !== '/');
    return [];
  }
  async sessionAction(device:string,id:string,action:SessionAction,value?:string) {
    this.check(device);
    this.openHistory?.assertIdle(id);
    this.clawHistory?.assertIdle(id);
    this.hermes?.assertIdle(id);
    const path = this.path(id);
    if (action === 'rename' && !value?.trim()) throw Error('请输入标题');
    if(this.kind==='opencode-web'){
      const cwd=this.paths.get(id);
      if(action==='fork'){
        const turns=await this.history(id);
        const index=value?turns.findIndex(t=>t.turn_id===value):turns.length-1;
        if(value&&index<0)throw Error('分叉位置已变化');
        const messageID=turns[index+1]?.turn_id;
        return this.row(await this.http(path+'/fork',messageID?{messageID}:{},cwd));
      }
      if(action==='delete')await this.http(path,undefined,cwd,18000,'DELETE');
      else await this.http(path,action==='rename'?{title:value}:{time:{archived:Date.now()}},cwd,18000,'PATCH');
      return;
    }
    if(this.tui){
      if(action==='archive') return this.tuiArchive(id,true);
      if(action==='fork'){
        if(this.streams.has(id)||value&&value!==(await this.history(id)).at(-1)?.turn_id)
          throw Error('Hermes 仅支持分叉当前完整对话');
        const sid=await this.attach(id);
        const fork=await this.tui.rpc('session.branch',{session_id:sid});
        const active=await this.tui.rpc('session.active_list',{session_id:sid});
        const ref=list(active.sessions).find(r=>r.id===fork.session_id);
        const key=nativeId(ref?.session_key);
        if(key===id||fork.parent!==id)throw mismatch();
        this.refs.set(key,ref.id);
        return this.row({...ref,id:key});
      }
      if(action==='rename')await this.tui.rpc('session.title',{session_id:await this.attach(id),title:value});
      else if(action==='delete'){
        if(this.streams.has(id))throw Error('请先停止任务');
        if(this.refs.has(id))await this.tui.rpc('session.close',{session_id:this.refs.get(id)});
        this.refs.delete(id);await this.tui.rpc('session.delete',{session_id:id});
      }else throw Error('Hermes 未提供此操作');
      return;
    }
    if (this.webapp) {
      if (action === 'fork') {
        if (value) throw Error('Hermes 仅支持完整对话分叉');
        return this.row({id:await this.webapp.create(undefined,id),createdAt:Date.now()});
      }
      if(action==='delete') {
        const version=this.versions.get(id);
        const fence=version ? {request_id:randomUUID(),...version} : {};
        const query=new URLSearchParams(Object.entries(fence).filter(([,v])=>v!=null).map(([k,v])=>[k,String(v)]));
        await this.webapp.http(path+(query.size?'?'+query:''),undefined,'DELETE');
      } else if (action==='rename'||action==='archive') {
        await this.patchWebapp(id, action==='rename' ? {title:value} : {archived:true});
      } else throw Error('Hermes 不支持此操作');
      return;
    }
    if(action==='fork' && this.clawHistory) {
      const key=await this.clawHistory.fork(id,value);
      this.check(device);
      return this.row({key,updatedAt:Date.now()});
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
    if (this.webapp||this.tui) {
      const options = this.tui?await this.tui.rpc('model.options',{}):await this.webapp!.http('/api/model/options');
      return list(options.providers).flatMap(p=>Array.isArray(p.models) && p.slug ?
        p.models.filter((m:any)=>typeof m==='string' && m && !p.unavailable_models?.includes(m))
          .map((m:string)=>({id:p.slug+':'+m,name:m,group:p.name||p.slug,isDefault:options.provider===p.slug && options.model===m})):[]);
    }
    if (this.claw?.supports('models.list')) {
      return list((await this.claw.call('models.list',{})).models).filter(m=>m.provider && m.id)
        .map(m=>({id:m.provider+'/'+m.id,name:m.name||m.id,group:m.provider}));
    }
    if (this.kind !== 'opencode-web') return [];
    const data = await this.http('/provider');
    return list(data.all).filter(p => data.connected?.includes(p.id)).flatMap(p => Object.values(p.models || {}).map((m:any) =>
      ({id:p.id + '/' + m.id, name:m.name || m.id, group:p.name || p.id, ...(m.variants && Object.keys(m.variants).length && {efforts:Object.keys(m.variants)})})));
  }
  private async discoverHermes() {
    const web = this.webapp;
    if (!web) return;
    const controls = await web.controls().catch(() => undefined);
    if (this.webapp !== web) throw mismatch();
    if (controls) this.hermes = controls;
  }
  async deviceOptions(device: string, refresh = false) {
    this.check(device);
    await this.discoverHermes();
    if (refresh || !this.models || this.models.expires < Date.now())
      this.models = {expires:Date.now()+60000,request:this.catalog().catch(() => {this.models=undefined;return [];})};
    const {actions,workspace,controls}=this.features;
    return { models:await this.models.request, actions, ...(this.webapp&&{selectProject:true}), ...(controls.goal&&{goal:true}), workspace:!!workspace,dispatch:false, ...(controls.permissions&&{permissions:controls.permissions}) };
  }
  async revert(device:string,id:string,turn:string,tail:string){
    this.check(device);
    await this.discoverHermes();
    if(this.hermes){
      const controls=this.hermes,live=await this.attach(id);
      try{
        await controls.rewind(id,live,turn,tail,()=>this.hermes!==controls||(this.webapp ? !this.webapp.matches(id,live) : this.refs.get(id)!==live)||
          this.streams.has(id)||!!this.events.get(id)?.pending.size);
        this.events.delete(id);
      }finally{this.updates.get(id)?.()}
      return;
    }
    if(this.clawHistory){
      await this.clawHistory.rewind(id,turn,tail);
      this.check(device);
      this.events.delete(id);
      this.updates.get(id)?.();
      return;
    }
    const cwd=this.paths.get(id);
    if(this.kind!=='opencode-web'||!cwd) throw Error('此会话不支持按消息撤回');
    try {
      await this.openCodeHistory().rewind(id,cwd,turn,tail,()=>this.active.has(id)||!!this.events.get(id)?.pending.size||this.paths.get(id)!==cwd);
      this.events.delete(id);
    } finally { this.updates.get(id)?.(); }
  }
  async goal(device:string,id:string,objective?:string) {
    return this.native(device,id,'',objective ? {op:'setGoal',text:objective} : {op:'clearGoal'});
  }
  async workspaceSkills(device:string,cwd:string) {
    this.check(device);
    if(this.kind!=='opencode-web')return [];
    return openCodeSkills(path=>this.http(path,undefined,cwd,5000));
  }
  async capabilities(device: string, id?:string, project?:string) {
    this.check(device);
    await this.discoverHermes();
    const {controls,sessionModels}=this.features;
    const cwd=id ? this.paths.get(id) || project : project;
    const [models,rollback,extra]=await Promise.all([
      sessionModels ? this.deviceOptions(device).then(d=>d.models) : [],
      this.kind==='opencode-web' ? this.openCodeHistory().supported() : undefined,
      this.kind==='opencode-web' && cwd ? openCodeControls(path=>this.http(path,undefined,cwd,5000)) : undefined,
    ]);
    this.check(device);
    const skills = await this.hermes?.skills().catch(()=>[]);
    this.check(device);
    return {...noCapabilities(),...controls,...extra,...(skills && {skills}),...(rollback!=null && {rollback}),models};
  }
  async createSession(device: string, cwd: string, options: CreateOptions = {}): Promise<Session> {
    this.check(device);
    if (this.kind === 'openclaw') {
      const result = await this.claw!.call('sessions.create',options.model ? {model:options.model} : {});
      return this.row({...result.entry,key:result.key});
    }
    if(this.tui){
      const [provider,...rest]=(options.model||'').split(':');
      const id=await this.attach(undefined,{cwd,...(options.model&&{model:rest.join(':')||provider,...(rest.length&&{provider})})});
      return this.row({id,cwd,createdAt:Date.now()});
    }
    if (this.webapp) {
      const path = cwd && cwd !== '/' ? projectPath(cwd) : undefined;
      return this.row({id:await this.webapp.create(options.model,undefined,path),cwd:path,createdAt:Date.now()});
    }
    if (this.kind === 'hermes-web') return this.row((await this.http('/api/sessions', {})).session);
    if (!cwd.startsWith('/') || cwd.includes('\0')) throw Error('请填写 OpenCode 远程项目绝对路径');
    return this.row(await this.http('/session', options.permission?{permission:permissionRules(options.permission)}:{}, cwd));
  }
  private path(id: string) {
    const key = encode(nativeId(id));
    return this.kind === 'hermes-web' ? '/api/sessions/' + key : '/session/' + key;
  }
  private async startHermes(id:string,text:string,messageId:string,attachments:import('@agento/core/agent').Attachment[]=[],goal?:string) {
    if (this.streams.has(id)) throw Error('Hermes 正在回复');
    const run:HermesRun = {id:randomUUID(), prompt:text,reply:'',controller:new AbortController()};
    this.events.delete(id);this.streams.set(id,run);this.state(id).prompt=text;
    if (this.webapp||this.tui) {
      this.errors.delete(id);
      try {
        const prepared=(prompt:string)=>{
          if(this.streams.get(id)!==run)throw mismatch();
          this.state(id).prompt=run.prompt=prompt;
        };
        if(this.tui){
          const rpc=this.tui,session_id=await this.attach(id);
          const call=(method:string,params:object)=>rpc.rpc(method,{...params,session_id});
          return await submitHermes(call,text,attachments,async prompt=>{
            if(goal)await this.hermes!.start(session_id,goal);
            prepared(prompt);
            const ack=await call('prompt.submit',{text:prompt,submission_id:messageId});
            if(!['streaming','queued','steered','redirected'].includes(ack?.status))throw Error('Hermes 未确认接收，请检查会话');
          });
        }
        return await this.webapp!.send(id, text, messageId,attachments,prepared,goal);
      }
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
  private get features(){
    return cloudCapabilities(this.kind,{tui:!!this.tui,hermes:this.hermes?.flags,webapp:!!this.webapp,claw:this.claw});
  }
  get attachmentCapabilities(){
    const {images=false,files=false,binaryFiles=false}=this.features.controls;
    return {images,files,binaryFiles};
  }
  private errors=new Map<string,string>();
  async send(device: string, id: string, text: string, messageId: string, options: SendOptions & {taskFormat?: object} = {}) {
    this.check(device);
    this.openHistory?.assertIdle(id);
    this.clawHistory?.assertIdle(id);
    this.hermes?.assertIdle(id);
    if(this.events.get(id)?.pending.size)throw Error('请先处理当前会话的待回答或审批请求');
    if(!text.trim()&&!options.attachments?.length)throw Error('请输入消息或添加附件');
    if(options.attachments?.length&&!this.attachmentCapabilities.files)throw Error('该连接目前仅支持文本消息');
    if (options.goal || options.skill) await this.discoverHermes();
    if(options.goal&&!this.features.controls.goal)throw Error('该连接未声明目标模式');
    const path = this.path(id);
    switch (this.kind) {
      case 'openclaw':
        if (options.model && this.claw!.supports('sessions.patch')) await this.claw!.call('sessions.patch',{key:id,model:options.model});
        const attachments=(options.attachments||[]).filter(a=>a.mime.startsWith('image/')).map(a=>{
          if(!a.data)throw Error('图片缺少内容');
          return {type:'image',mimeType:a.mime,fileName:a.name,content:a.data};
        });
        const message=(options.goal||text)+textAttachments(options);
        this.events.delete(id);
        const sent=await this.claw!.call('chat.send',{sessionKey:id,message,idempotencyKey:messageId,deliver:false,
          ...(attachments.length&&{attachments}),
          ...(options.goal&&{intent:{kind:'session-goal-start',version:1,issuedAtMs:Date.now()}})});
        this.state(id).prompt=message;
        if(sent?.runId)this.runs.set(sent.runId,id);
        this.active.add(id);
        break;
      case 'hermes-web':
        if (options.model && (this.webapp || this.tui)) {
          const pick = options.model.match(/^([a-zA-Z0-9._-]+):([^\s]+)$/);
          const catalog = await this.deviceOptions(device);
          if (!pick || pick[1].startsWith('-') || pick[2].startsWith('-') ||
              !catalog.models.some(m => m.id === options.model)) throw Error('Hermes 模型不可用，请刷新');
          const result = this.webapp ? await this.webapp.setModel(id,pick[1],pick[2]) : await this.hermesCall(id, 'config.set', {
            key: 'model', value: pick[2] + ' --provider ' + pick[1] + ' --session',
          });
          if (result?.confirm_required) throw Error('请先在 Hermes 中确认该模型的费用');
          if (result?.key !== 'model' || result.scope !== 'session' || result.deferred || !result.value)
            throw Error('Hermes 尚未确认当前会话的模型，消息未发送');
        }
        if (options.skill) {
          if (!this.hermes) throw Error('此连接未提供 Hermes 技能');
          text = await this.hermes.skill(await this.attach(id),options.skill.name,text);
        }
        await this.startHermes(id,text,messageId,options.attachments,options.goal);
        break;
      case 'opencode-web': {
        const cwd=this.paths.get(id), signal=this.lifetime.signal;
        if(this.openCommands.has(id))throw Error('请先等待当前技能执行完成');
        const input=openCodeInput(text,options);
        if(options.taskFormat)Object.assign(input.body,{format:options.taskFormat});
        if(options.permission)await this.http(path,{permission:permissionRules(options.permission)},cwd,18000,'PATCH');
        signal.throwIfAborted();
        this.events.delete(id);
        this.errors.delete(id);
        if(input.path==='/command'){
          // /command stays open until completion, including approvals. Keep the
          // normal history and interaction subscription running while it waits.
          this.openCommands.add(id);
          const job=this.http(path+input.path,input.body,cwd,30*60*1000);
          this.active.add(id);
          void job.then(reply=>{
            if(reply?.info?.sessionID!==id || reply.info.error)throw Error('command failed');
          }).catch(()=>{
            if(!signal.aborted)this.errors.set(id,'OpenCode 未确认技能执行成功，请核对会话记录');
          }).finally(()=>{
            if(signal.aborted)return;
            this.openCommands.delete(id);
            this.updates.get(id)?.();
          });
        } else {
          await this.http(path+input.path,input.body,cwd);
          signal.throwIfAborted();
          this.active.add(id);
        }
      }
    }
    this.updates.get(id)?.();
  }
  async abort(device: string, id: string) {
    this.check(device);
    const path = this.path(id);
    if (this.kind === 'openclaw') await this.claw!.call('chat.abort',{sessionKey:id});
    else if (this.kind === 'opencode-web') await this.http(path + '/abort',{},this.paths.get(id));
    else if(this.tui)await this.tui.rpc('session.interrupt',{session_id:await this.attach(id)});
    else if (this.webapp) {
      const run = this.streams.get(id);
      await this.webapp.interrupt(id);
      if (this.streams.get(id) === run) this.streams.delete(id);
    }
    else if (this.streams.has(id)) this.streams.get(id)!.controller.abort();
    else throw Error('请在 Hermes 主机上停止任务');
    this.active.delete(id);
    this.updates.get(id)?.();
  }
  async answer(device:string,id:string,key:string,body:any){
    this.check(device);
    const state=this.events.get(id),item=state?.pending.get(key);
    if(!state||!item)throw Error('请求已失效，请刷新会话');
    const pos=key.indexOf(':'),kind=key.slice(0,pos),request=key.slice(pos+1);
    const approved=body?.decision==='approved';
    if(approved&&(item.request.can_approve===false||(body.scope&&!(body.scope==='session'&&item.request.session_scope||body.scope==='remember'&&item.request.remember_label))))throw Error('审批范围不可用');
    const replies=(item.request.questions||[]).map((q:any)=>answers(body?.answers?.[q.id]));
    if(kind==='claw'){
      if(!this.config?.approvals||!this.claw?.allows('operator.approvals')||!this.claw.supports('approval.resolve')||Date.now()>=item.request.expires)
        throw Error('审批已失效或网关未授权');
      const ack=await this.claw.call('approval.resolve',{kind:item.request.approval_kind,id:request,decision:approved?'allow-once':'deny'});
      if(!ack?.applied||ack.approval?.id!==request||ack.approval.status!==(approved?'allowed':'denied'))throw Error('审批结果未确认，请刷新');
    }else if(kind==='permission'||kind==='question'){
      const url='/'+kind+'/'+encode(nativeId(request));
      const cwd=this.paths.get(id);
      const current=list(await this.http('/'+kind,undefined,cwd)).find(x=>x.id===request&&x.sessionID===id);
      if(!current)throw Error('该请求已经结束');
      if(kind==='permission')await this.http(url+'/reply',{reply:approved?'once':'reject'},cwd);
      else if(body?.dismissed)await this.http(url+'/reject',{},cwd);
      else await this.http(url+'/reply',{answers:replies},cwd);
    }else{
      const method=kind+'.respond';
      const params=kind==='approval'?{choice:!approved?'deny':body.scope==='session'?'session':body.scope==='remember'?'always':'once'}:{request_id:request,answer:replies.flat().join('、')};
      const ack=this.tui?await this.tui.rpc(method,{session_id:this.refs.get(id),...params}):await this.webapp!.respond(id,method,params);
      if(ack?.resolved===false||ack?.status==='expired')throw Error('审批已过期');
    }
    state.pending.delete(key);
    this.updates.get(id)?.();
  }
  private async hermesCall(id:string,method:'config.set'|'session.compress'|'session.context_breakdown'|'session.usage',params:object={}){
    if(this.webapp)return this.webapp.sessionCall(id,method,params);
    if(this.tui)return this.tui.rpc(method,{...params,session_id:await this.attach(id)});
    throw Error('此连接不支持 Hermes 会话控制');
  }
  async native(device:string,id:string,_cwd:string,req:NativeRequest){
    this.check(device);
    await this.discoverHermes();
    if(this.hermes&&['getGoal','setGoal','clearGoal','pauseGoal','resumeGoal','completeGoal'].includes(req.op)){
      const controls=this.hermes;
      const live=await this.attach(id);
      if(req.op==='getGoal')return controls.status(live);
      controls.assertIdle(id);
      if(this.streams.has(id)||this.events.get(id)?.pending.size)throw Error('请等待当前回复完成');
      const result=await controls.update(live,req.op,req.text);
      this.updates.get(id)?.();
      return result;
    }
    if(req.op==='branches'&&this.claw?.supports('sessions.branches.list')){
      const result=await this.claw.call('sessions.branches.list',{sessionKey:id});
      return {rows:list(result.branches).map(b=>({name:b.headline||b.leafEntryId,description:[b.active?'当前分支':'',b.messageCount+' 条消息',b.updatedAt].filter(Boolean).join(' · ')}))};
    }
    if(req.op==='artifacts'&&this.claw?.supports('artifacts.list')){
      const result=await this.claw.call('artifacts.list',{sessionKey:id,limit:4,...(req.cursor&&{cursor:req.cursor})});
      return {cursor:result.nextCursor,rows:list(result.artifacts).filter(a=>a.sessionKey===id).map(a=>({
        name:a.title||a.fileName||a.id,id:a.id,description:[a.mimeType||a.type,a.sizeBytes!=null&&a.sizeBytes+' B'].filter(Boolean).join(' · '),
        download:a.download?.mode==='bytes'&&this.claw?.supports('artifacts.download')
      }))};
    }
    if(req.op==='artifactBytes'&&this.claw?.supports('artifacts.download')){
      const artifactId=nativeId(req.id);
      const result=await this.claw.call('artifacts.download',{sessionKey:id,artifactId});
      if(result?.artifact?.sessionKey!==id||result.artifact.id!==artifactId||result.encoding!=='base64'||typeof result.data!=='string')throw Error('无法确认会话产物');
      return checkedArtifact({dataBase64:result.data,mime:result.artifact.mimeType});
    }
    if(req.op==='usage'){
      const u=await this.hermesCall(id,'session.usage');
      this.state(id).usage=u;
      this.updates.get(id)?.();
      return {model:u.model,input:u.input,output:u.output,calls:u.calls,reasoning:u.reasoning,total:u.total};
    }
    if(req.op!=='context')throw Error('未提供此原生操作');
    const c=await this.hermesCall(id,'session.context_breakdown');
    return {model:c.model,tokens:{used:c.context_used||c.estimated_total,max:c.context_max||undefined},estimated:!c.context_used,
      groups:(c.categories||[]).filter((x:any)=>Number.isFinite(x.tokens)).map((x:any)=>({role:x.label||x.id,tokens:x.tokens}))};
  }
  async compact(device:string,id:string,instruction?:string){
    this.check(device);
    this.openHistory?.assertIdle(id);
    this.clawHistory?.assertIdle(id);
    this.hermes?.assertIdle(id);
    if(this.active.has(id)||this.streams.has(id))throw Error('请等待当前回复完成');
    if(this.tui||this.webapp)await this.hermesCall(id,'session.compress',{focus_topic:instruction||''});
    else if(instruction)throw Error('此服务不支持指定压缩重点');
    else if(this.claw?.supports('sessions.compact'))await this.claw.call('sessions.compact',{key:id});
    else if(this.kind==='opencode-web'){
      const cwd=this.paths.get(id);
      const messages=list(await this.http(this.path(id)+'/message',undefined,cwd));
      const previous=messages.findLast(m=>m.info?.role==='assistant'&&m.info?.providerID&&m.info?.modelID)?.info;
      if(!previous)throw Error('请在有模型回复的对话中压缩');
      if(!await this.http(this.path(id)+'/summarize',{providerID:previous.providerID,modelID:previous.modelID,auto:false},cwd,90000))throw Error('服务未确认压缩');
    }else throw Error('当前连接不支持压缩');
    this.updates.get(id)?.();
  }
  async steer(device:string,id:string,text:string,_messageId?:string,options:SendOptions={}){
    if(options.attachments?.length)throw Error('Hermes 插话仅支持文字，请在下一轮发送附件');
    this.check(device);
    if(!this.streams.has(id)||!this.tui&&!this.webapp)throw Error('此会话当前不能插话');
    const ack=this.tui?await this.tui.rpc('session.steer',{session_id:this.refs.get(id),text}):await this.webapp!.respond(id,'session.steer',{text});
    if(ack?.status!=='queued')throw Error('Hermes 未接收追加指令');
    return {accepted:true};
  }
  async workspaceDiff(device:string,cwd:string,id?:string){
    this.check(device);
    if(this.kind!=='opencode-web'||!id||cwd==='/'||!cwd.startsWith('/')||this.paths.get(id)!==cwd)throw Error('当前会话未提供工作区改动');
    const [info,diff,files]=await Promise.all([this.http('/vcs',undefined,cwd),this.http('/vcs/diff/raw',undefined,cwd,18000,'GET',true),this.http('/vcs/status',undefined,cwd).catch(()=>[])]);
    if(this.paths.get(id)!==cwd)throw mismatch();
    return {sha:'HEAD',branch:info.branch,diff,status:list(files).filter(x=>typeof x.file==='string').map(x=>({path:x.file,status:x.status}))};
  }
  async newWorktree(device:string,cwd:string){
    this.check(device);
    if(this.kind!=='opencode-web')throw Error('不支持独立工作树');
    const result=await this.http('/experimental/worktree',{},cwd,60000);
    if(!result.directory?.startsWith('/')||result.directory===cwd)throw Error('未确认新工作树');
    return result.directory;
  }
  async directory(device:string,cwd:string,path:string){
    this.check(device);
    if(!cwd||cwd==='/'||!path||path!==cwd&&!path.startsWith(cwd+'/')||path.split('/').includes('..'))throw Error('目录不属于当前项目');
    let rows;
    if(this.webapp)rows=list((await this.webapp.http('/api/files?path='+encode(path))).entries);
    else if(this.kind==='opencode-web')rows=list(await this.http('/file?path='+encode(path.slice(cwd.length+1)||'.'),undefined,cwd));
    else throw Error('此服务不提供文件目录');
    return {entries:rows.slice(0,1000).map(x=>({name:x.name,type:x.is_directory||x.type==='directory'?'directory':'file'})),truncated:rows.length>1000};
  }
  async readFile(device:string,id:string,path:string,cwd:string){
    this.check(device);
    if(!cwd||this.paths.get(id)!==cwd)throw Error('请重新确认会话目录');
    const full=artifactPath(cwd,path);
    if(this.webapp){
      const res=await this.webapp.http('/api/files/read?path='+encode(full));
      return checkedArtifact({dataBase64:res.data_url.split(';base64,')[1],mime:res.mime_type});
    }
    if(this.kind!=='opencode-web')throw Error('服务未提供文件读取');
    const data=await this.http('/file/content?path='+encode(full.slice(cwd.length+1)),undefined,cwd);
    if(typeof data.content!=='string'||data.type==='binary'&&!data.content)throw Error('服务未返回文件内容');
    return checkedArtifact({dataBase64:data.encoding==='base64'?data.content:Buffer.from(data.content).toString('base64'),mime:data.mimeType});
  }
  private async inspectOpenCode(id:string,status:any){
    const path=this.path(id),cwd=this.paths.get(id),state=this.state(id);
    const [perms,questions,todos,children]=await Promise.all(['/permission','/question',path+'/todo',path+'/children'].map(p=>this.http(p,undefined,cwd,5000).catch(()=>null)));
    for(const [kind,rows] of [['permission',perms],['question',questions]] as const){
      if(!Array.isArray(rows))continue;
      const current=rows.filter(p=>p.sessionID===id&&p.id);
      for(const key of state.pending.keys())if(key.startsWith(kind+':')&&!current.some(p=>key===kind+':'+p.id))state.pending.delete(key);
      for(const p of current)state.addRequest(kind+':'+p.id,p,kind==='question'?p.questions:undefined);
    }
    if(Array.isArray(todos))state.entries=plan(todos);
    if(Array.isArray(children)){
      state.tasks.clear();
      for(const c of children)if(c.id)state.update(['busy','retry'].includes(status[c.id]?.type)?'subagent.start':'subagent.complete',{child_session_id:c.id,goal:c.title});
    }
  }
  async older() { return { turns:[], has_more:false }; }

  private async history(id: string, observed?: (frames:Frame[])=>void) {
    const path = this.path(id);
    switch (this.kind) {
      case 'openclaw': {
        const page = await this.claw!.call('chat.history',{sessionKey:id,limit:200});
        if(this.updates.has(id))void this.claw!.subscribe(id);
        return clawTurns(page.messages,this.active.has(id));
      }
      case 'hermes-web': {
        if(this.tui){
          const rpc=this.tui, controls=this.hermes, session_id=await this.attach(id);
          const rows=await rpc.rpc('session.history',{session_id});
          if(observed&&controls?.flags.goal){
            const goal=await controls.status(session_id).catch(()=>undefined);
            if(goal!==undefined)observed([{type:'goal',goal}]);
          }
          return hermesTurns(rows.messages);
        }
        if (this.webapp) {
          const messages = await this.webapp.messages(id);
          if (observed && this.hermes?.flags.goal && this.webapp.isAttached(id)) {
            const goal = await this.hermes.status(await this.attach(id)).catch(() => undefined);
            if (goal !== undefined) observed([{type:'goal',goal}]);
          }
          return hermesTurns(messages);
        }
        return transcript((await this.http(path+'/messages')).data,false);
      }
      case 'opencode-web': {
        const cwd = this.paths.get(id);
        const [messages, status] = await Promise.all([this.http(path+'/message',undefined,cwd),this.http('/session/status',undefined,cwd)]);
        const busy=this.openCommands.has(id)||['busy','retry'].includes(status[id]?.type);
        if(busy||!this.events.has(id)||this.events.get(id)?.pending.size||this.active.has(id))await this.inspectOpenCode(id,status);
        if(!busy)this.active.delete(id);
        observed?.(openCodeFrames(list(messages)));
        return transcript(messages,busy);
      }
    }
  }
  watch(device: string, id: string | undefined, frame: (f:Frame)=>void, status:(s:string)=>void) {
    if (!id) return () => {};
    this.check(device);
    const signal = this.lifetime.signal;
    let timer: ReturnType<typeof setTimeout>, stopped = false, pending = false, repeat = false;
    const shown=new Map<string,string>();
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
        let metadata:Frame[]=[];
        if (!run || !cached) cached = await this.history(id,frames=>{metadata=frames;});
        let turns = cached;
        if (run && this.streams.get(id) === run) {
          const last=cached.at(-1);
          const base=last?.items.length===1 && last.items[0].type==='user_message' && last.items[0].text===run.prompt ? cached.slice(0,-1) : cached;
          turns=[...base,{turn_id:run.id, ordinal:base.length, status:'running', items:[
            {item_id:run.id+'-user',type:'user_message',text:run.prompt},
            ...(run.reply?[{item_id:run.id+'-reply',type:'assistant_message',text:run.reply}]:[])]}];
        }
        if (stopped || signal.aborted) return;
        const state=this.events.get(id);
        const final=state?.final;
        if(final&&!run){
          const last=turns.at(-1);
          const same=last?.items.some(x=>x.type==='user_message'&&x.text===final.prompt);
          if(same&&last!.items.some(x=>x.type==='assistant_message'&&x.text?.trim()===final.reply.trim()))state.final=undefined;
          else if(final.anchor===undefined||final.anchor===last?.turn_id||same){
            final.anchor=last?.turn_id||'';
            const tail=same?last!:{turn_id:final.id,ordinal:turns.length,status:'ended',items:[{item_id:final.id+'-user',type:'user_message',text:final.prompt}]};
            turns=[...(same?turns.slice(0,-1):turns),{...tail,items:[...tail.items,{item_id:final.id+'-reply',type:'assistant_message',text:final.reply}]}];
          }else state.final=undefined;
        }
        if(state?.items.size&&turns.length&&(!state.prompt||turns.at(-1)!.items.some(i=>i.type==='user_message'&&i.text===state.prompt))){
          const last=turns.at(-1)!;
          const extras=[...state.items.values()].filter(i=>!last.items.some(x=>x.item_id===i.item_id));
          if(extras.length)turns=[...turns.slice(0,-1),{...last,items:[...last.items,...extras]}];
        }
        if (turns.at(-1)?.status === 'running') delay = 1800;
        const next = JSON.stringify(turns);
        if (!connected) status('已连接');
        if (next !== previous || !connected)
          frame({type:'turns',session_id:id,agent_id:'main',turns,has_more:false,history_replay:true});
        if(state)for(const [k,v] of state.pending)if(v.request?.expires){
          const left=v.request.expires-Date.now();
          if(left<=0)state.pending.delete(k);else delay=Math.min(delay,left);
        }
        for(const key of shown.keys())if(key.startsWith('i:')&&!state?.pending.has(key.slice(2))){
          frame({type:'interaction',interaction_id:key.slice(2),status:'resolved',session_id:id});shown.delete(key);
        }
        const send=(key:string,value:Frame)=>{
          const json=JSON.stringify(value);if(shown.get(key)===json)return;
          shown.set(key,json);frame({...value,session_id:id,agent_id:'main'});
        };
        for(const event of metadata)send(event.type,event);
        if(state){
          const u=state.usage;
          if(u&&Number.isFinite(u.input)&&Number.isFinite(u.output))send('usage',{type:'usage',usage:{total:{inputTokens:u.input,outputTokens:u.output,totalTokens:u.total||u.input+u.output}}});
          if(u&&u.context_used>0&&u.context_max>0)send('context',{type:'context',context_tokens:u.context_used,max_context_tokens:u.context_max});
          for(const [k,v] of state.pending)send('i:'+k,v);
          if (this.kind==='opencode-web') {
            for(const key of shown.keys()) if(key.startsWith('t:')&&!state.tasks.has(key.slice(2))) shown.delete(key);
            send('children',{type:'task.list', tasks:[...state.tasks.values()].filter(t=>t.status!=='ended')});
          }
          for(const [k,v] of state.tasks) if(this.kind!=='opencode-web'||v.status==='ended')send('t:'+k,v);
          if(state.entries&&turns.length)send('plan',{type:'plan',turn_id:turns.at(-1)!.turn_id,entries:state.entries});
        }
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
    return () => { stopped = true; clearTimeout(timer); if (this.updates.get(id) === refresh){ this.updates.delete(id);this.claw?.unsubscribe(id);if(this.claw)this.events.get(id)?.pending.clear();} };
  }
}

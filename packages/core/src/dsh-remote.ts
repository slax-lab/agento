import { projectFolders, projectPath } from './project-folders';
import { artifactPath, checkedArtifact } from './artifacts';
import { DSHLive, remoteGoal } from './dsh-live';
import type { NativeRequest } from './session-native';
import { noCapabilities, textAttachments, type ChatAgent, type CreateOptions, type DeviceOptions, type SendOptions, type SessionAction } from './agent';
import type { Device, Frame, Session } from './kimi';
import type { StdioRPC } from './stdio';
import { dshHistory } from './dsh-history';
import type { UsageRecord } from './usage';

type Reading = { sessionId: string; completedTurn: number; readTurn: number; manualUnread: boolean };
const isUnread = (r: Reading) => r.manualUnread || r.completedTurn > r.readTurn;
type Config = { url: string; name: string };
type IO = { load(): Promise<Config | null>; save(value: Config | null): Promise<void>; connect(): Promise<StdioRPC>; uuid(): string };
type Attempt = {
  id: string; turn: number; step?: number; startedAfterSeq?: number;
  index: number; blocks: Map<number, { type: string; text: string }>;
};
type State = { records: Map<number, any>; cursor: number; before: number; hasMore: boolean; live?: Attempt; publish?: () => void };

function streamChunk(live: Attempt, chunk: any) {
  if (!Number.isSafeInteger(chunk?.index)) return;
  if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
    if (typeof chunk.text !== 'string') return;
    const block = live.blocks.get(chunk.index) || { type: chunk.type === 'text-delta' ? 'text' : 'reasoning', text: '' };
    block.text += chunk.text;
    live.blocks.set(chunk.index, block);
  } else if (chunk.type === 'block-end' && ['text', 'reasoning'].includes(chunk.block?.type)) {
    live.blocks.set(chunk.index, { type: chunk.block.type, text: chunk.block.text || '' });
  }
}

function openAttempt(active: any): Attempt {
  // Native snapshots pack runs of deltas and wrap non-deltas. The cursor
  // still counts individual chunks, including tools and other non-text data.
  const live: Attempt = {
    id: active.attemptId, turn: active.turn, step: active.step, startedAfterSeq: active.startedAfterSeq,
    index: (active.nextIndex ?? 0) - 1, blocks: new Map(),
  };
  for (const record of active.stream || []) {
    if (record.type === 'text-chunks' || record.type === 'reasoning-chunks') {
      if (Array.isArray(record.texts)) streamChunk(live, {
        type: record.type === 'text-chunks' ? 'text-delta' : 'reasoning-delta',
        index: record.index, text: record.texts.join(''),
      });
    } else {
      // Older DSH peers can also send raw deltas in the opening snapshot.
      streamChunk(live, record.type === 'chunk' ? record.chunk : record);
    }
  }
  return live;
}
// Only a client of an already running DSH Web service. No CLI/ACP startup and
// no file-system history reads. All discovery is session/list metadata.
export class DSHRemoteClient implements ChatAgent {
  private config: Config | null = null;
  private connection?: Promise<StdioRPC>;
  private states = new Map<string, State>();
  private live?: DSHLive;
  private rows: any[] = [];
  private listArgument: 'request' | '_request' = 'request';
  private archiveIds = new Set<string>();
  private stops = new Set<() => void>();
  private generation = 0;
  private readings?: Map<string, Reading>;
  onReading?: (device: string, session: string, unread: boolean, manual: boolean) => void;
  onUsage?: (records: UsageRecord[]) => void;
  get authorized() { return !!this.config; }
  get publicConfig() { return this.config ? { configured: true, name: this.config.name, origin: new URL(this.config.url).origin } : { configured: false }; }
  private get deviceID() { const url = new URL(this.config!.url); return url.origin + url.pathname; }
  async restore() { this.config = await this.io.load(); return !!this.config; }
  constructor(private io: IO) {}
  async configure(value: Config | null) {
    if (value) {
      const url = new URL(value.url.trim());
      if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw new Error('远程地址请使用 HTTPS；本机可使用 localhost HTTP');
      value = { url: url.href, name: value.name.trim() || 'DSH' };
    }
    await this.io.save(value); this.suspend(); this.config = value; this.rows = []; this.archiveIds.clear(); this.states.clear();
  }
  private connect(): Promise<StdioRPC> {
    if (!this.config) return Promise.reject(new Error('请先接入已运行的 DSH 远程服务'));
    if (!this.connection) {
      const url = this.config.url, generation = this.generation;
      const pending = this.io.connect().then(async rpc => {
        if (generation !== this.generation) { rpc.close(); throw new Error('连接已取消'); }
        const live = this.live = new DSHLive(rpc);
        rpc.subscribeClose(() => {
          if (this.connection === pending) { this.connection = undefined; this.readings = undefined; live.resetEvents(); live.resetControl(); }
        });
        rpc.subscribe?.(m => {
          if (this.connection !== pending) return;
          const closed = m.params?.type === 'disconnected';
          if (m.method === 'sessionStatus') {
            this.receiveReading(m.params);
            if (closed && m.params.all) {live.resetEvents(); live.resetControl();}
          }
          if (m.method === '$events') { if(closed)live.resetEvents(); else live.event(m.params); }
          if (m.method === 'session/control') { if(closed)live.resetControl(); else live.control(m.params); }
        });
        try { await rpc.rpc('configure', { url }); return rpc; } catch (e) { rpc.close(); throw e; }
      }).catch(e => { if (this.connection === pending) this.connection = undefined; throw e; });
      this.connection = pending;
    }
    return this.connection;
  }
  private async call(endpoint: string, request?: any) { return (await this.connect()).rpc('call', { endpoint: 'session/' + endpoint, args: request === undefined ? {} : { request } }, 35000); }
  // DSH 0.3 names its unused list argument "_request". Only retry this
  // metadata read on a descriptor mismatch, never an arbitrary RPC.
  private async sessionList(rpc: StdioRPC) {
    const read = () => rpc.rpc('call', { endpoint: 'session/list', args: { [this.listArgument]: {} } }, 35000);
    try { return await read(); } catch (error) {
      const other = this.listArgument === 'request' ? '_request' : 'request';
      if (!String(error).includes('missing "' + other + '"')) throw error;
      this.listArgument = other;
      return read();
    }
  }
  async devices(): Promise<{ devices: Device[] }> {
    if (!this.config) return { devices: [] };
    try {
      const rpc = await this.connect();
      const [list, index] = await Promise.all([this.sessionList(rpc), rpc.rpc('archiveIndex', {}).catch(() => null)]);
      if (index?.ids) this.archiveIds = new Set(index.ids);
      this.rows = list.items || [];
      return { devices: [{ device_id: this.deviceID, alias: this.config.name, status: 'online' }] };
    } catch (error) {
      if (this.config && this.rows.length && !/401|403|失效|登录|授权/.test(String(error)))
        return { devices: [{ device_id: this.deviceID, alias: this.config.name, status: 'offline' }] };
      return { devices: [] };
    }
  }
  private receiveReading(value: any) {
    if (value?.type === 'disconnected') { this.readings = undefined; return; }
    if (value?.type === 'baseline' && Array.isArray(value.items)) this.readings = new Map();
    const states = this.readings;
    if (!states) return;
    for (const state of value.type === 'baseline' ? value.items : [value.state]) {
      if (typeof state?.sessionId !== 'string' || state.sessionId.startsWith('agent-connect-')
          || !Number.isSafeInteger(state.completedTurn) || !Number.isSafeInteger(state.readTurn)) continue;
      states.set(state.sessionId, state);
      this.onReading?.(this.deviceID, state.sessionId, isUnread(state), !!state.manualUnread);
    }
  }
  reading(session: string) {
    if (!this.readings) return;
    const state = this.readings.get(session);
    return { version: state?.completedTurn ?? 0, unread: !!state && isUnread(state), manual: !!state?.manualUnread };
  }
  async setRead(device: string, session: string, read: boolean, acknowledge = false) {
    if (!this.readings || device !== this.deviceID || session.startsWith('agent-connect-')) return false;
    const state = this.readings.get(session);
    const action = read ? { type: acknowledge ? 'acknowledge' : 'read', throughTurn: state?.completedTurn ?? 0 } : { type: 'unread' };
    await (await this.connect()).rpc('call', { endpoint: 'sessionStatus/mark', args: { sessionId: session, action } });
    return true;
  }
  private workingDirectory(row: any): string {
    // The header cwd stays fixed when DSH changes a live session's root.
    return row?.projections?.values?.workingDirectory ?? row?.cwd ?? '';
  }
  private session(row: any): Session {
    const state = this.readings?.get(row.sessionId);
    return { ...(state && { unread: isUnread(state), manualUnread: state.manualUnread }), id: row.sessionId, title: row.projections?.values?.title || 'DSH · ' + row.sessionId.replace(/^session-/, '').slice(0, 8), cwd: this.workingDirectory(row), updated_at: new Date(row.updatedAt || Date.now()).toISOString(), activity: row.running ? 'turn' : 'idle' };
  }
  async sessions(_device: string) { this.emitUsage(this.rows); return { items: this.rows.filter(r => !this.archiveIds.has(r.sessionId)).map(row => this.session(row)), has_more: false }; }
  async archivePage(_device: string) {
    const index = await (await this.connect()).rpc('archiveIndex', {});
    if (!Array.isArray(index.ids)) throw Error('远程 DSH 暂不支持归档列表');
    this.archiveIds = new Set(index.ids);
    return { items: this.rows.filter(r => this.archiveIds.has(r.sessionId)).map(row => this.session(row)), has_more: false };
  }
  async archived() { return [...this.archiveIds]; }
  private async setArchived(session: string, archived: boolean) {
    const endpoint = archived ? 'workspace/archiveSession' : 'workspace/unarchiveSession';
    const result = await (await this.connect()).rpc('call', { endpoint, args: { request: { sessionId: session } } });
    if (!Array.isArray(result.archivedSessionIds) || result.archivedSessionIds.includes(session) !== archived) throw Error('DSH 未确认归档状态');
    this.archiveIds = new Set(result.archivedSessionIds);
  }
  async unarchive(_device: string, session: string) { await this.setArchived(session, false); }
  async usageSummary() {
    const devices = (await this.devices()).devices;
    if (!devices.length) return { sources: [] };
    const records = this.emitUsage(this.rows);
    return { sources: [{ id: JSON.stringify(['deepseek', this.deviceID]), provider: 'deepseek', name: this.config!.name, remote: true, state: records.length ? 'ready' : 'unavailable', detail: records.length ? 'DSH 会话列表的原生用量投影' : '服务未返回独立用量摘要', updated: Date.now() / 1000 }] };
  }
  private emitUsage(rows: any[]) {
    const records: UsageRecord[] = [];
    for (const row of rows) {
      if (row.parentSessionId) continue; // inherited fork spend is not new spend
      const p = row.projections?.values, u = p?.tokenUsage;
      if (!u || !['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].every(k => Number.isSafeInteger(u[k]) && u[k] >= 0)) continue;
      const input = u.uncachedInputTokens + u.cacheReadTokens + u.cacheWriteTokens;
      const model = p.modelSelection?.lastUsed?.model || p.modelSelection?.next?.model || '未归属模型';
      records.push({ id: `deepseek/${row.sessionId}/remote-projection`, provider: 'deepseek', session: row.sessionId, agentID: JSON.stringify(['deepseek', this.deviceID]), agentName: this.config!.name, channel: '远程 Agent', model, input, output: u.outputTokens, cached: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, total: input + u.outputTokens, source: 'summary:dsh-remote', kind: 'snapshot', modelBasis: 'session' });
    }
    if (records.length) this.onUsage?.(records);
    return records;
  }
  private async remote(endpoint: string, args: object = {}) {
    return (await this.connect()).rpc('call', { endpoint, args }, 35000);
  }
  async schedule(device:string, method:string, request:object){
    if(!this.config || device!==this.deviceID)throw Error('DSH 连接已变化');
    if(!['list','create','edit','run'].includes(method))throw Error('未知定时操作');
    return this.remote('schedule/'+method,{request});
  }
  private async models() {
    const current = await this.remote('models/catalog').catch(() => null);
    const catalog = Array.isArray(current?.groups) ? current : await this.call('modelCatalog');
    return (catalog.groups || []).flatMap((group: any) => (group.models || []).map((m: any) => ({
      id: JSON.stringify([group.id, m.id]), name: m.name || m.id, group: group.name || group.id,
      ...(catalog.default?.provider === group.id && catalog.default.model === m.id && {isDefault:true}),
      ...(m.reasoning?.efforts?.length && {efforts:m.reasoning.efforts.map((e:any)=>e.id), defaultEffort:m.reasoning.defaultEffort}),
    })));
  }
  private async commands(agentId:string) {
    const rows = await this.remote('commands/list',{agentId});
    const provided = (name:string,id:string) => Array.isArray(rows) &&
      rows.filter(c=>c.name===name).length===1 && rows.find(c=>c.name===name)?.definitionId===id;
    return {compact:provided('compact','@deepseek-ai/dsh-command-compact'),plan:provided('plan','@deepseek-ai/dsh-plan-mode')};
  }
  private async execute(agentId:string, line:'/compact'|'/plan'|'/plan off') {
    const options = await this.commands(agentId);
    if (!(line==='/compact' ? options.compact : options.plan)) throw Error('远程 DSH 未启用该命令');
    const {result} = await this.remote('commands/execute',{agentId,line,submittedAttachments:[]});
    if (result?.kind !== 'success') throw Error(result?.text || 'DSH 未确认命令');
    return result;
  }
  compact(_device:string,session:string,instruction?:string) {
    if (instruction?.trim()) throw Error('DSH 原生压缩不支持附加指令');
    return this.execute(session,'/compact');
  }
  private async permissions() {
    const result = await this.remote('permissionPresets/catalog');
    const names:Record<string,string> = {'read-only':'只读','workspace-write':'工作区可写','danger-full-access':'完全访问'};
    return (result.options || []).filter((p:any)=>p.value && p.name && p.value !== 'custom')
      .map((p:any)=>({id:p.value, name:p.name===p.value ? names[p.value] || p.name : p.name, detail:p.description}));
  }
  private async setPermission(sessionId:string, preset?:string) {
    if (!preset) return;
    const result = await this.remote('permissionPresets/set',{request:{sessionId,preset}});
    if (result?.currentValue !== preset) throw Error('远程 DSH 未确认所选权限，消息未发送');
  }
  private async skills(sessionId:string) {
    const result = await this.remote('skills/list',{request:{sessionId}});
    return (result.skills || []).filter((s:any)=>typeof s.name==='string' && /^[^\s/]+$/.test(s.name))
      .map((s:any)=>({name:s.name, description:s.description || '', path:s.path}));
  }
  private async controlGoal(agentId:string, op:string, objective?:string) {
    const current = await this.remote('goals/get',{agentId});
    if (op === 'getGoal') return remoteGoal(current);
    const text = objective?.trim();
    if (op === 'setGoal' && (!text || text.length>12000)) throw Error('请填写有效的持续目标');
    if (op === 'setGoal' && (!current || current.phase === 'complete')) {
      const ack = await this.remote('goals/create',{agentId,request:{objective:text}});
      if (!ack?.ref?.id) throw Error('DSH 未确认创建目标');
      const created = await this.remote('goals/get',{agentId});
      if (created?.id !== ack.ref.id || created.objective !== text) throw Error('远程目标已变化，请刷新');
      return remoteGoal(created);
    }
    if (!current?.id || !Number.isInteger(current.revision)) throw Error('请先刷新远程目标');
    const ref = {id:current.id,revision:current.revision};
    const action = new Map([['setGoal','edit'],['pauseGoal','pause'],['resumeGoal','resume'],['completeGoal','complete'],['clearGoal','clear']]).get(op);
    if (!action) throw Error('无效的目标操作');
    const result = await this.remote('goals/'+action,{agentId,ref,...(action==='edit' && {request:{objective:text}})});
    if (result?.id !== ref.id || !(result.revision > ref.revision)) throw Error('远端目标未确认变更，请刷新');
    return action==='clear' ? null : remoteGoal(result);
  }
  goal(_device:string,session:string,objective?:string) {
    return this.controlGoal(session,objective ? 'setGoal' : 'clearGoal',objective);
  }
  // The private desktop bridge and DSH 0.3 take relative paths. DSH 0.4
  // Web requires an absolute location. Only retry a rejected descriptor,
  // and never carry a peer's protocol decision across a reconnect.
  private locationPeers = new WeakSet<StdioRPC>();
  private async workspaceFile(method: 'list' | 'readBytes', id: string, cwd?: string, path?: string) {
    const endpoint = 'workspaceFiles/' + method;
    const args = { workspaceFileScopeId: id, ...(method === 'readBytes' && { options: {} }) };
    const root = cwd === undefined ? '' : projectPath(cwd);
    if (root === '/') throw Error('请重新确认会话目录');
    const target = method === 'list' && path === cwd ? undefined : artifactPath(root, path || '');
    const rpc = await this.connect();
    const call = (address: object) => rpc.rpc('call', { endpoint, args: { ...args, ...address } }, 35000);
    if (!this.locationPeers.has(rpc)) {
      try {
        return await call({ path: target ? target.slice(root.length + 1) : '.' });
      } catch (error) {
        if (!String(error).includes('missing "location"; unexpected "path"')) throw error;
        this.locationPeers.add(rpc);
      }
    }
    // Absolute reads in 0.4 are host-authorized. Keep Agento's narrower
    // project boundary, including after a session changes its working directory.
    const row = this.rows.find(r => r.sessionId === id) ??
      (await this.sessionList(rpc)).items?.find((r: any) => r.sessionId === id);
    const directory = projectPath(this.workingDirectory(row));
    if (directory === '/' || (root && root !== directory)) throw Error('请重新确认会话目录');
    return call({ location: { path: target ?? directory } });
  }
  async directory(device:string,cwd:string,path:string,id?:string) {
    if (!id || device !== this.deviceID || !cwd || cwd==='/') throw Error('请重新确认会话目录');
    const result = await this.workspaceFile('list', id, cwd, path);
    if (!Array.isArray(result?.entries)) throw Error('远端未返回目录');
    return {entries:result.entries,truncated:!!result.truncated};
  }
  async readFile(device:string,id:string,path:string,cwd:string) {
    if (!id || device !== this.deviceID) throw Error('DSH 连接已变化');
    return checkedArtifact(await this.workspaceFile('readBytes', id, cwd, path));
  }
  async projectFolders(device:string,path?:string){
    if(device!==this.deviceID)throw Error('DSH 连接已变化');
    const args=path ? {path:projectPath(path)} : {};
    const page=await (await this.connect()).rpc('call',{endpoint:'directoryPicker/list',args});
    if(!Array.isArray(page?.entries)||!page.path)throw Error('DSH 未提供目录列表');
    return projectFolders(page.path,page.entries.map((e:any)=>e.name));
  }
  async deviceOptions(): Promise<DeviceOptions> {
    const [models, permissions] = await Promise.all([this.models().catch(()=>[]), this.permissions().catch(()=>[])]);
    return { actions: ['rename','fork','archive'], models, permissions, workspace:false,dispatch:false };
  }
  readonly attachmentCapabilities = {images:true, files:true};
  async capabilities(_device?:string,id?:string) {
    const [options,skills,goal,workspaceFiles,commands] = await Promise.all([
      this.deviceOptions(),
      id ? this.skills(id).catch(()=>[]) : [],
      id ? this.remote('goals/get',{agentId:id}).then(v=>v==null || !!v.id).catch(()=>false) : false,
      id ? this.workspaceFile('list', id).then(v=>Array.isArray(v?.entries)).catch(()=>false) : false,
      id ? this.commands(id).catch(()=>({})) : {},
    ]);
    return {...noCapabilities(), ...commands, ...this.attachmentCapabilities, steer:true,skills,goal,goalControl:goal,workspaceFiles,
      nativeQueue:true,nativeActions:['queue','promote','edit','remove'],models:options.models,permissions:options.permissions};
  }
  private async selectModel(session: string, model?: string, reasoningEffort?: string) {
    if (!model) return;
    const [provider, id] = JSON.parse(model);
    if (typeof provider !== 'string' || typeof id !== 'string') throw new Error('模型选项无效');
    await this.call('selectModel', { sessionId: session, provider, model: id, ...(reasoningEffort && {reasoningEffort}) });
  }
  async createSession(_device: string, cwd: string, options?: CreateOptions) {
    if (options?.mcpServers?.length) throw new Error('此 DSH 服务尚未提供动态 MCP 接入');
    const row = await this.call('create', { cwd });
    await this.setPermission(row.sessionId,options?.permission);
    await this.selectModel(row.sessionId, options?.model);
    return this.session({ ...row, cwd, updatedAt: Date.now() });
  }
  async sessionAction(_device: string, session: string, action: SessionAction, value?: string) {
    if (action === 'archive') { await this.setArchived(session, true); return; }
    if (action !== 'rename' && action !== 'fork') throw new Error('当前 DSH 远程协议不提供此操作');
    let atSeq:number|undefined;
    if(action==='fork' && value!==undefined){
      const end=[...this.state(session).records.values()].find(e=>e.type==='turn/end'&&'dsh-turn:'+e.data.turn===value);
      if(!Number.isSafeInteger(end?.seq))throw Error('请重新加载已完成的轮次再分叉');
      atSeq=end.seq;
    }
    const row = await this.call(action, { sessionId: session, ...(action === 'rename' ? { title: value } : atSeq!==undefined?{atSeq}:{}) });
    const original = this.rows.find(r => r.sessionId === session) || { sessionId: session };
    return this.session({ ...original, sessionId: row.sessionId || session, projections: action === 'rename' ? { values: { ...original.projections?.values, title: value } } : original.projections, updatedAt: Date.now() });
  }
  private async prompt(mode:'queue'|'steer',session:string,text:string,messageId:string,options?:SendOptions){
    const content:object[]=[];
    let prompt=text+textAttachments(options);
    if (options?.skill) {
      const name = options.skill.name;
      if (!(await this.skills(session)).some((s:any)=>s.name===name)) throw Error('远程 DSH 技能已变化，请重新选择');
      if (prompt.trimStart().split(/\s+/)[0] !== '/'+name) prompt = '/'+name+' '+prompt;
    }
    if(prompt.trim())content.push({type:'text',text:prompt});
    for(const a of options?.attachments||[]){
      if(a.text!=null)continue;
      if(!a.data || !/^image\/(png|jpeg|webp|gif)$/.test(a.mime))throw Error('远程 DSH 支持图片和文本附件');
      content.push({type:'image',mediaType:a.mime,name:a.name,data:a.data});
    }
    if(!content.length)throw Error('请输入内容或添加附件');
    await this.setPermission(session,options?.permission);
    await this.selectModel(session,options?.model,options?.effort);
    if (options?.plan!=null) await this.execute(session,options.plan ? '/plan' : '/plan off');
    if (options?.goal) await this.controlGoal(session,'setGoal',options.goal);
    return this.call('prompt',{requestId:messageId,sessionId:session,mode,content});
  }
  send(_device:string,session:string,text:string,id:string,options?:SendOptions){return this.prompt('queue',session,text,id,options);}
  steer(_device:string,session:string,text:string,id:string,options?:SendOptions){return this.prompt('steer',session,text,id,options);}
  async childHistory(_device:string,session:string,child:string,cursor?:number){
    const entry=[...this.state(session).records.values()].find(e=>e.type==='subagent/catalog' && e.data?.childId===child);
    if(!entry || !['one-shot','continuable','unknown'].includes(entry.data.mode))throw Error('无法核对父会话');
    const page=dshHistory(await this.call('events',{address:{kind:'subagent',parentSessionId:session,childSessionId:child,mode:entry.data.mode},beforeSeq:cursor,maxMessages:30}));
    return {turns:page.turns,cursor:page.has_more?page.before:undefined};
  }
  async readAttachment(sessionId:string,attachmentId:string){
    const value=await this.call('attachment',{sessionId,attachmentId});
    if(value?.attachment?.attachmentId!==attachmentId || typeof value.data!=='string')throw Error('图片与当前会话不匹配');
    return {dataBase64:value.data,mime:value.attachment.mediaType};
  }
  abort(_device: string, session: string) { return this.call('cancel', { sessionId: session }); }
  async native(_device:string,session:string,_cwd:string,req:NativeRequest){
    if (['getGoal','setGoal','pauseGoal','resumeGoal','completeGoal','clearGoal'].includes(req.op))
      return this.controlGoal(session,req.op,req.text);
    if(!this.live)throw Error('远程 DSH 未连接');
    return this.live.queue(session,req);
  }
  async answer(_device:string,session:string,id:string,body:any){
    if(!this.live)throw Error('远程 DSH 未连接');
    return this.live.answer(session,id,body);
  }
  private state(id: string) { let s = this.states.get(id); if (!s) { s = { records: new Map(), cursor: 0, before: 0, hasMore: false }; this.states.set(id, s); } return s; }
  watch(_device: string, session: string | undefined, frame: (f: Frame) => void, status: (s: string) => void) {
    if (!session) return () => {};
    let unbind:(()=>void)|undefined;
    const s = this.state(session), stream = this.io.uuid(); let stopped = false, unsubscribe: (() => void) | undefined, close: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined, snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      const page = dshHistory({ records: [...s.records.values()].sort((a, b) => a.seq - b.seq).map(event => ({ type: 'event', event })), cursor: s.cursor, hasMore: s.hasMore });
      if (s.live) {
        const live = s.live, turnID = 'dsh-turn:' + live.turn;
        let turn = page.turns.find(t => t.turn_id === turnID);
        if (!turn) { turn = { turn_id: turnID, ordinal: live.turn, items: [], status: 'running' }; page.turns.push(turn); }
        turn.status = 'running';
        const blocks = [...live.blocks].sort(([a], [b]) => a - b).map(([, b]) => b);
        const reasoning = blocks.filter(b => b.type === 'reasoning').map(b => b.text).join('\n');
        const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
        if (reasoning) turn.items.push({ item_id: 'dsh-live-reasoning:' + live.id, type: 'reasoning', text: reasoning });
        if (text) turn.items.push({ item_id: 'dsh-live:' + live.id, type: 'assistant_message', text });
      }
      frame({ type: 'turns', session_id: session, agent_id: 'main', turns: page.turns, has_more: s.hasMore, history_replay: true });
    };
    s.publish = publish;
    const schedule = () => { if (!snapshotTimer) snapshotTimer = setTimeout(() => { snapshotTimer = undefined; if (!stopped) publish(); }, 70); };
    const retry = () => { if (!stopped && !timer) { status('DSH 未运行或连接中断'); timer = setTimeout(() => { timer = undefined; void start(); }, 5000); } };
    const start = async () => {
      unsubscribe?.(); close?.();
      try {
        const rpc = await this.connect(); if (stopped) return;
        unbind?.(); unbind=this.live?.watch(session,frame);
        void rpc.rpc('archiveIndex',{}).catch(()=>{});
        unsubscribe = rpc.subscribe(m => {
          if (m.method !== 'stream' || m.params?.id !== stream || stopped) return;
          const wire = m.params.frame;
          if (['error', 'end', 'closed', 'close'].includes(wire.type)) { retry(); return; }
          if (wire.type !== 'item') return;
          const value = wire.value;
          if (value.type === 'snapshot') {
            s.records.clear(); s.live = undefined;
            for (const r of value.records || []) if (r.type === 'event') s.records.set(r.event.seq, r.event);
            s.cursor = value.cursor; s.before = s.records.size ? Math.min(...s.records.keys()) : 0;
            const active = value.assistantStream?.activeAttempt;
            if (active) s.live = openAttempt(active);
            s.hasMore = value.hasMore === true;
            const row = this.rows.find(r => r.sessionId === session);
            if (row) this.emitUsage([{ ...row, projections: value.projections }]);
            this.live?.snapshot(session, value.projections);
            status('已连接'); publish();
          } else if (value.type === 'event') {
            s.records.set(value.event.seq, value.event); s.cursor = Math.max(s.cursor, value.event.seq);
            const { type, seq, data } = value.event;
            const live = s.live;
            if (live && (type === 'assistant/message' || type === 'assistant/attempt' || type === 'turn/end') &&
                (live.startedAfterSeq == null || seq > live.startedAfterSeq) &&
                (data?.turn == null || data.turn === live.turn) &&
                (data?.step == null || live.step == null || data.step === live.step)) s.live = undefined;
            schedule();
          } else if (value.type === 'assistant-stream') {
            const f = value.frame;
            if (f.type === 'start') s.live = openAttempt(f);
            else if (f.type === 'chunk' && s.live && s.live.id === f.attemptId && f.index > s.live.index) {
              s.live.index = f.index;
              streamChunk(s.live, f.chunk);
            } else if (f.type === 'end' && s.live?.id === f.attemptId && f.outcome?.kind === 'abandoned') s.live = undefined;
            schedule();
          }
        });
        close = rpc.subscribeClose(retry);
        await rpc.rpc('watch', { id: stream, endpoint: 'session/follow', args: { request: { address: { kind: 'session', sessionId: session }, maxMessages: 30, assistantStream: true } } });
        if (stopped) void rpc.rpc('unwatch', { id: stream }).catch(() => {});
      } catch { retry(); }
    };
    status('正在连接'); void start();
    const stop = () => { stopped = true; unbind?.(); clearTimeout(timer); clearTimeout(snapshotTimer); unsubscribe?.(); close?.(); if (s.publish === publish) s.publish = undefined; void this.connection?.then(r => r.rpc('unwatch', { id: stream })).catch(() => {}); this.stops.delete(stop); };
    this.stops.add(stop); return stop;
  }
  async older(_device: string, session: string) {
    const s = this.state(session); if (!s.hasMore) return { turns: [], has_more: false };
    const page = await this.call('events', { address: { kind: 'session', sessionId: session }, throughSeq: s.cursor, beforeSeq: s.before, maxMessages: 30 });
    for (const r of page.records || []) if (r.type === 'event') s.records.set(r.event.seq, r.event);
    s.before = Math.min(...s.records.keys()); s.hasMore = page.hasMore === true; s.publish?.();
    return dshHistory({ ...page, records: [...s.records.values()].sort((a, b) => a.seq - b.seq).map(event => ({ type: 'event', event })) });
  }
  suspend() { this.live?.resetEvents(); this.live=undefined; this.generation++; this.readings = undefined; for (const stop of [...this.stops]) stop(); void this.connection?.then(rpc => rpc.close()).catch(() => {}); this.connection = undefined; }
}

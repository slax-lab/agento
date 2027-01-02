import { approvalIdentity, checkedAnswer } from '@agento/core/approvals';
import { SessionControls, canRewind, attachmentSupport, checkAttachments } from '@agento/core/session-controls';
import {agentProfile,projectOptions} from '@agento/core/agent-profiles';
import {workspaceName, workspaceRoots} from '@agento/core/project-folders';
import { noCapabilities, type AgentCapabilities, type Attachment, type ChatAgent, type SendOptions } from '@agento/core/agent';
import type { AgentHub, HubSnapshot } from '@agento/core/hub';
import { emptyConversation, interrupted, reduceFrame, retainReplies, type Turn, type Conversation, type Frame } from '@agento/core/kimi';
import { InteractionState, checkedAsyncReply, questionsFor } from '@agento/core/questions';
import { codexWindow } from '@agento/core/codex-history';
import { ChatSync, SnapshotSync } from './sync';
import { previewTurns } from './preview';
import { floorBefore, windowed } from './window';
import { leadingThrottle } from '@agento/core/throttle';

type Shared = { capabilities?: Frame; lock?: Frame; provider?: string; device: string; conversation: Conversation; status: string; listeners: Set<{ frame(frame: Frame): void; status(status: string): void }>; stop?: () => void; pages: Map<number, ReturnType<ChatAgent['older']>> };
// A desktop tab and several phones can read the same conversation. Subscribe
// to the provider once, so a second reader cannot reset Codex's history cursor
// or erase a pending approval in the first reader.
export function shareConversations<T extends ChatAgent>(client: T): T & { hasLiveConnection(device: string): boolean } {
  const entries = new Map<string, Shared>(), watch = client.watch.bind(client), older = client.older.bind(client), answer = client.answer.bind(client);
  const identity = (device: string, session?: string) => JSON.stringify([device, session]);
  client.watch = (device, session, onFrame, onStatus, progressive) => {
    const key = identity(device, session), listener = { frame: onFrame, status: onStatus };
    let entry = entries.get(key);
    if (!entry) {
      entry = { device, conversation: emptyConversation(), status: '正在连接', listeners: new Set([listener]), pages: new Map() }; entries.set(key, entry);
      const current = entry;
      current.stop = watch(device, session, frame => {
        if (entries.get(key) !== current) return;
        if (frame.session_id === session) {
          if (frame.type === 'capabilities') current.capabilities = frame;
          if (frame.type === 'read_only') current.lock = frame;
          current.conversation = reduceFrame(current.conversation, frame);
          if (frame.type === 'turns') { current.pages.clear(); current.provider = frame.provider; }
        }
        for (const l of current.listeners) l.frame(frame);
      }, status => { current.status = status; for (const l of current.listeners) l.status(status); }, progressive);
    } else {
      entry.listeners.add(listener); onStatus(entry.status);
      const c = entry.conversation;
      // A second reader joins an existing provider stream. Replay settings
      // before the first turns frame so the phone paints the right model.
      if (entry.capabilities) onFrame(entry.capabilities);
      if (entry.lock) onFrame(entry.lock);
      if (c.status || c.compacting != null)
        onFrame({ type: 'agent', session_id: session, agent_id: 'main', status: c.status, compacting: c.compacting });
      if (c.notice) onFrame({ type: 'notice', session_id: session, ...c.notice });
      if (c.queueRevision) onFrame({ type: 'queue.changed', session_id: session });
      if (c.tower != null || c.profileRevision != null || c.model || c.effort || c.permission || c.planMode != null || c.swarm != null)
        onFrame({ type: 'model', session_id: session, agent_id: 'main', model: c.model, effort: c.effort, permission: c.permission, plan_mode: c.planMode, swarm_mode: c.swarm, tower_mode: c.tower, profile_revision: c.profileRevision });
      if (c.agentId) {
        const header = { type: 'turns', session_id: session, agent_id: c.agentId, provider: entry.provider, has_more: c.hasMore };
        // Joining an already open thread must not send its entire tool history in the first frame.
        if (progressive && entry.provider === 'codex') {
          const turns = c.turns.map(t => ({ ...t, items: t.items.filter(item => item.type === 'user_message').slice(0, 1), items_complete: false }));
          onFrame({ ...header, turns });
          for (const turn of [...c.turns].reverse()) onFrame({ ...header, history_replay: false, turns: [turn] });
        } else onFrame({ ...header, turns: c.turns });
      }
      // task.list replaces a single owner's tasks. Flattening all owners into
      // "main" loses child tasks and can conflate two unrelated task IDs.
      for (const task of [...(c.endedTasks || [])].reverse().concat(c.tasks || []))
        onFrame({ ...task, type: 'task', session_id: session, agent_id: task.agent_id || 'main' });
      for (const frame of c.interactions) onFrame(frame);
      if (c.usage) onFrame({type:'usage', session_id:session,usage:c.usage});
      if (c.context) onFrame({type:'context',session_id:session,context_tokens:c.context.used,max_context_tokens:c.context.total,estimated:c.context.estimated});
      for (const [turn_id, diff] of Object.entries(c.diffs || {}))
        onFrame({ type: 'turn.diff', session_id: session, turn_id, diff });
      const progress = (p: { entries: any[]; explanation?: string; at?: number }) => ({
        type: 'plan', session_id: session, entries: p.entries, explanation: p.explanation,
        event_created_at: p.at ? new Date(p.at).toISOString() : undefined,
      });
      for (const [turn_id, plan] of Object.entries(c.plans || {}))
        onFrame({ ...progress(plan), turn_id });
      if (c.plan && (!c.planTurn || !c.plans?.[c.planTurn]))
        onFrame({ ...progress({ entries: c.plan }), turn_id: c.planTurn });
      for (const [agent_id, plan] of Object.entries(c.childPlans || {}))
        onFrame({ ...progress(plan), agent_id });
      if (c.goal) onFrame({ type: 'goal', session_id: session, goal: c.goal });
    }
    const current = entry;
    return () => { current.listeners.delete(listener); if (!current.listeners.size && entries.get(key) === current) { entries.delete(key); current.stop?.(); } };
  };
  client.older = (device, session, agent, ordinal) => {
    const entry = entries.get(identity(device, session));
    if (!entry) return older(device, session, agent, ordinal);
    let page = entry.pages.get(ordinal);
    if (!page) { page = older(device, session, agent, ordinal); entry.pages.set(ordinal, page); void page.catch(() => entry.pages.delete(ordinal)); }
    return page;
  };
  client.answer = async (device, session, interaction, body, expected) => {
    const result = await answer(device, session, interaction, body, expected), entry = entries.get(identity(device, session));
    if (entry) { const frame = { type: 'interaction', session_id: session, status: 'resolved', interaction_id: interaction }; entry.conversation = reduceFrame(entry.conversation, frame); for (const l of entry.listeners) l.frame(frame); }
    return result;
  };
  return Object.assign(client, {
    hasLiveConnection(device: string) {
      for (const entry of entries.values()) if (entry.device === device && entry.status === '已连接') return true;
      return false;
    },
  });
}

export type WorkspaceMethod = 'sessionTools' | 'schedules' | 'workspaceDiff' | 'compact' | 'review' | 'send' | 'steer' | 'stop' | 'answer' | 'cloudProjects' | 'sessionOutput' | 'kanban' | 'forwarding' | 'sidebar' | 'mobileRewind' | 'workspace' | 'deviceOptions' | 'readState' | 'sessionAction' | 'createWorkspace' | 'create' | 'mcpStatus' | 'artifact' | 'quotas' | 'describeDevice';
export type WorkspaceBridge = (method: WorkspaceMethod, params: any) => Promise<any>;
type Upload = { key: string; value: Attachment; field: 'text' | 'data'; content: string; total: number; updated: number };
// `delta` readers (current phones) receive patches; older phone builds get full chat payloads.
type Reader = { floor?: number; thin?: boolean; ready: boolean; preview?: Conversation; selection?: number; codex: boolean; capabilities: AgentCapabilities; uploads: Map<string, Upload>; key: string; status: string; conversation: Conversation; stop?: () => void; timer?: ReturnType<typeof setTimeout>; last: number; generation: number; busy: Set<string>; delta: boolean; chat: ChatSync; list: SnapshotSync; sent: string };
type ReplyCache = {
  read(key: string): Promise<Pick<Conversation, 'turns' | 'model' | 'effort'> | undefined>;
  save(key: string, value: { conversation: Conversation; capabilities: AgentCapabilities }): void;
};
export class RelayWorkspace {
  private readers = new Map<string, Reader>();
  constructor(private hub: AgentHub, private client: (provider: string) => ChatAgent, private event: (peer: string, event: string, data: any) => void, private bridge?: WorkspaceBridge, private changed?: (key: string) => void, private cache?: ReplyCache, private prepare?: (key: string) => void, private project: (value:HubSnapshot)=>HubSnapshot = value=>value) {}
  readonly interactions = new InteractionState(key => {
    for (const [peer, r] of this.readers) if (r.key === key) this.publish(peer, r);
    this.changed?.(key);
  });
  hasReaders() { return this.readers.size > 0; }
  join(peer: string) { this.leave(peer); this.readers.set(peer, { ready: false, codex: false, capabilities: noCapabilities(), uploads: new Map(), key: '', status: '', conversation: emptyConversation(), last: 0, generation: 0, busy: new Set(), delta: false, chat: new ChatSync(), list: new SnapshotSync(), sent: '' }); this.event(peer, 'snapshot', this.project(this.hub.snapshot())); }
  leave(peer: string) { const r = this.readers.get(peer); this.readers.delete(peer); if (r) { r.generation++; clearTimeout(r.timer); r.stop?.(); } }
  snapshot(snapshot: HubSnapshot) {
    snapshot=this.project(snapshot);
    for (const [peer, r] of this.readers) {
      this.list(peer, r, snapshot);
      if (r.key && !snapshot.sessions.some(s => s.id === r.key)) this.select(peer, '');
      else if (r.key) {
        const d = this.hub.device(this.hub.session(r.key).deviceId);
        if (!r.stop && d.status === 'online' && d.access === 'ready') this.select(peer, r.key, r.selection);
        else if (r.stop && (d.offlineCache || (d.provider === 'codex' && d.status !== 'online'))) {
          // Only discovery failed. Keep the visible transcript read-only until
          // the device is back. Account removal still clears it.
          r.generation++; r.stop(); r.stop = undefined;
          clearTimeout(r.timer); r.timer = undefined; r.uploads.clear();
          r.status = d.status === 'offline' ? '设备离线，等待恢复连接' : '正在核实设备状态'; r.ready = false;
          r.preview = { ...(r.preview ?? r.conversation), interactions: [] }; r.chat.reset(); r.floor = undefined; this.publish(peer, r);
        }
      }
    }
  }
  private reader(peer: string) { const value = this.readers.get(peer); if (!value) throw new Error('手机连接已失效'); return value; }
  broadcast(event: string, data: any) { for (const peer of this.readers.keys()) this.event(peer, event, data); }
  private list(peer: string, r: Reader, snapshot: HubSnapshot) {
    if (!r.delta) { this.event(peer, 'snapshot', snapshot); return; }
    const patch = r.list.next(snapshot); if (patch) this.event(peer, 'sessions', patch);
  }
  private publish(peer: string, r: Reader) {
    const preview = !!r.key && !r.ready;
    const status = preview && r.status === '已连接' ? '正在同步' : r.status;
    const state = { key: r.key, status, selection: r.selection, preview, capabilities: preview ? noCapabilities() : r.capabilities };
    // The phone starts from the newest turns that fit one relay budget; `older` moves the floor back.
    if (!preview && r.floor === undefined) r.floor = floorBefore(r.conversation.turns);
    let conversation = preview ? r.preview ?? emptyConversation() : windowed(r.conversation, r.floor);
    if (preview && r.conversation.error) conversation = { ...conversation, error: r.conversation.error };
    if (r.codex && !preview && status === '已连接') {
      const prompts = this.interactions.pending(r.key, conversation.turns.at(-1));
      if (prompts.length) {
        // Older phones expect object options, even when Codex sends strings.
        const extra = prompts.map(prompt => ({ ...prompt, request: {
          ...prompt.request, questions: questionsFor(prompt.request).map((q: any) => ({ ...q, allow_other: true })),
        }}));
        conversation = { ...conversation, interactions: [...conversation.interactions, ...extra] };
      }
    }
    if (!r.delta) { this.event(peer, 'chat', { ...state, conversation }); return; }
    // A full model catalogue can dwarf token deltas. Legacy clients still receive it.
    const head = JSON.stringify([r.generation, status, preview, state.capabilities]), patch = r.chat.next(conversation);
    if (head === r.sent && !patch) return;
    const capabilities = r.thin && head === r.sent && patch && !('reset' in patch) ? undefined : state.capabilities;
    r.sent = head; this.event(peer, 'chat.patch', { ...state, capabilities, generation: r.generation, patch });
  }
  private rewinding = new Set<string>();
  beginRewind(key: string) {
    if (this.rewinding.has(key) || [...this.readers.values()].some(r => r.key === key && r.busy.size))
      throw Error('会话有未完成的操作，请稍后再试');
    this.rewinding.add(key);
    return () => this.rewinding.delete(key);
  }
  reloadAfterRewind(key: string) {
    const readers = [...this.readers].filter(([,r]) => r.key === key);
    // Detach every phone before the first one reconnects. Otherwise a shared
    // provider stream immediately replays the removed turns to the new reader.
    for (const [,r] of readers) {
      r.generation++;
      clearTimeout(r.timer);
      r.stop?.();
      r.stop = undefined;
      r.preview = undefined;
      r.conversation = emptyConversation();
    }
    for (const [peer,r] of readers) this.select(peer, key, r.selection);
  }
  private select(peer: string, key: string, selection?: number) {
    const r = this.reader(peer); r.stop?.(); r.stop = undefined; clearTimeout(r.timer); r.timer = undefined;
    const previous = r.key === key ? r.preview ?? r.conversation : undefined;
    const generation = ++r.generation;
    r.key = key; r.selection = selection; r.codex = false; r.ready = false; r.last = 0;
    r.uploads.clear(); r.capabilities = noCapabilities(); r.conversation = emptyConversation();
    r.preview = previous?.turns.length ? { ...previous, interactions: [] } : undefined;
    r.status = '正在连接'; r.chat.reset(); r.floor = undefined;
    if (!key) { this.publish(peer, r); return; }
    const s = this.hub.session(key), d = this.hub.device(s.deviceId);
    r.codex = agentProfile(s).protocol === 'codex';
    if (d.access !== 'ready' && !d.offlineCache) throw new Error('请先在 Mac 完成这台主机的配对');
    const current = () => this.readers.get(peer) === r && r.generation === generation;
    const update = leadingThrottle(() => { if (current()) this.publish(peer, r); }, 40, Date.now, r);
    // Keep provisional data out of the live reducer. A stale cache read must
    // not replace a newer snapshot, revive a prompt, or follow another peer.
    let prior: Turn[] | undefined = previous?.turns, readDone = !this.cache;
    const restore = () => {
      if (!r.ready || !prior?.length) return;
      const live = retainReplies(r.conversation.turns, prior, r.codex);
      const turns = r.codex ? codexWindow(live, prior, r.conversation.hasMore) : live;
      prior = undefined;
      if (turns.length !== r.conversation.turns.length || turns.some((turn, i) => turn !== r.conversation.turns[i])) {
        r.conversation = { ...r.conversation, turns };
        update();
      }
    };
    // Only fill missing settings for this selection. Never restore approval
    // requests or treat a cached model as a new instruction to the Agent.
    const fillSettings = (settings?: Pick<Conversation, 'model' | 'effort'>) => {
      if (!settings?.model || r.conversation.model) return;
      r.conversation = { ...r.conversation, model: settings.model, effort: r.conversation.effort || settings.effort };
      if (r.ready) update();
    };
    fillSettings(previous);
    void this.cache?.read(key).catch(() => undefined).then(cached => {
      if (!current()) return;
      const turns = cached?.turns;
      fillSettings(cached);
      prior = prior ?? turns; readDone = true;
      if (r.ready) {
        restore();
        this.cache?.save(key, r);
      } else if (!r.preview && turns?.length) {
        r.preview = previewTurns(turns, r.conversation);
        if (r.preview) this.publish(peer, r);
      }
    });
    if (d.status !== 'online') { r.status = d.status === 'offline' ? '设备离线，等待恢复连接' : '正在核实设备状态'; this.publish(peer, r); return; }
    try { this.prepare?.(key); }
    catch (error) {
      // A changed workspace must not break the snapshot loop for other phones.
      r.status = error instanceof Error ? error.message : '工作区已变化，请重新打开会话';
      this.publish(peer, r);
      return;
    }
    r.stop = () => {}; // Some adapters emit their initial state synchronously.
    const client = this.client(s.provider);
    r.capabilities = { ...r.capabilities, ...client.attachmentCapabilities };
    const controls = new SessionControls(r);
    const refine = () => {
      r.capabilities = { ...r.capabilities, ...attachmentSupport(s, r.capabilities) };
      if (client.canRevert) r.capabilities = { ...r.capabilities, rollback: canRewind(client, d.remoteId, s.remoteId, r.capabilities) };
    };
    let full = false;
    const discover = (catalog = false) => {
      const apply = controls.discovery();
      const read = catalog ? client.controls : client.capabilities;
      void read?.call(client, d.remoteId, s.remoteId, s.cwd).then(caps => {
        if (!current() || (full && !catalog)) return;
        if (catalog) full = true;
        apply(caps);
        refine();
        if (r.ready) update();
      }).catch(error => {
        if (!current() || full) return;
        r.capabilities = { ...r.capabilities, note: error.message };
        if (r.ready) update();
      });
    };
    discover();
    const stop = client.watch(d.remoteId, s.remoteId, frame => {
      if (r.generation !== generation) return;
      if (frame.type === 'session') return this.hub.observeSession(d.id, frame);
      if (frame.session_id !== s.remoteId) return;
      this.hub.observeLiveMessage(key, frame);
      if (frame.type === 'item.started' || frame.type === 'turn.started' || frame.type === 'turns' || frame.type === 'turn.ended')
        this.hub.observePrompt(key, frame);
      if (frame.type === 'turn.ended' || frame.type === 'read_state') this.hub.observeReading(key, frame);
      if (controls.frame(frame)) refine();
      else r.conversation = reduceFrame(r.conversation, frame);
      if (frame.type === 'turns') {
        const first = !r.ready;
        r.ready = true; r.preview = undefined; restore();
        refine();
        if (first && client.controls) discover(true);
        if (first && readDone) this.cache?.save(key, r);
      }
      if ((frame.type === 'turn.ended' && (r.ready || interrupted(frame.turn))) || (r.codex && r.ready && frame.type === 'turn.started') ||
          (r.ready && frame.type === 'model')) this.cache?.save(key, r);
      if (frame.type === 'turn.started' || frame.type === 'turn.ended' || frame.type === 'interaction') this.hub.activity(key, r.conversation.turns.some(t => t.status === 'running'), r.conversation.interactions.length > 0);
      if (r.ready || frame.type === 'turns.failed') update();
    }, status => {
      if (!current()) return;
      r.status = status;
      if (r.ready || r.preview || !['正在连接', '已连接'].includes(status)) update();
    });
    if (r.generation === generation) r.stop = stop; else stop();
  }
  async command(peer: string, method: string, p: any) {
    const r = this.reader(peer);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('操作参数无效');
    const str = (name: string, max = 4096) => { const value = p[name]; if (typeof value !== 'string' || value.length > max) throw new Error('操作参数无效'); return value; };
    // No pass-through to the native command dispatcher. Pairing grants workspace
    // access, never account tokens, keychain operations or arbitrary native RPC.
    switch (method) {
      case 'snapshot': return this.project(this.hub.snapshot());
      // Phones that understand patches opt in; `sync` also recovers from a missed base.
      case 'sync': {
        // join() already sent the full list on this ordered socket. Seed
        // the delta encoder once, but keep explicit recovery authoritative.
        const joined = p.initial === true && !r.delta;
        if (joined) {
          r.thin = p.thin === true;
          r.chat = new ChatSync(p.itemDelta === true);
        }
        r.delta = true; r.list.reset(); const list = r.list.next(this.project(this.hub.snapshot()));
        if (r.key) { r.chat.reset(); r.floor = undefined; r.sent = ''; this.publish(peer, r); }
        return joined ? null : list;
      }
      case 'projectFolders': {
        const d = this.hub.device(str('deviceId'));
        const client = this.client(d.provider);
        if (d.access !== 'ready' || d.status !== 'online' || d.reconnecting || d.remoteId === 'localhost' ||
            d.browseOnly || !projectOptions(d).browse || !client.projectFolders) throw Error('此设备不支持远程目录');
        const listing = await client.projectFolders(d.remoteId, p.path == null ? undefined : str('path'));
        const current = this.hub.device(d.id);
        if (current.access !== 'ready' || current.status !== 'online' || current.remoteId !== d.remoteId) throw Error('设备连接已变化');
        return listing;
      }
      case 'schedules': {
        if(!this.bridge)throw Error('请更新 Mac 插件');
        const action=str('action',32);
        if(action==='schedules' && Number.isSafeInteger(p.offset??0) && (p.offset??0)>=0)
          return this.bridge(method,{action,offset:p.offset??0});
        const id=str('id',512);
        if(!id||p.confirm!==id)throw Error('请确认定时任务操作');
        if(action==='runSchedule')return this.bridge(method,{action,id});
        const expectedUpdatedAt=p.expectedUpdatedAt;
        if(expectedUpdatedAt!==null && !Number.isFinite(expectedUpdatedAt) && typeof expectedUpdatedAt!=='string')
          throw Error('请刷新定时任务');
        if(action==='editSchedule' && typeof p.active==='boolean')return this.bridge(method,{action,id,expectedUpdatedAt,patch:{active:p.active}});
        throw Error('无效的定时操作');
      }
      case 'sessionTools': {
        if(!this.bridge)throw Error('请更新 Mac 插件');
        const key=str('key'), row=this.hub.session(key), d=this.hub.device(row.deviceId);
        if(d.access!=='ready'||d.status!=='online')throw Error('设备尚未连接');
        const op=str('op',32);
        const cursor=p.cursor==null?undefined:Number.isSafeInteger(p.cursor)?p.cursor:str('cursor');
        if(op==='child')return this.bridge(method,{key,action:op,child:str('child',512),cursor});
        if(op==='job')return this.bridge(method,{key,action:op,op:'watch',id:str('id',2048)});
        if(!['timeline','plugins','search','branches','queue','voices','attachments','realtime'].includes(op))
          throw Error('不支持该会话操作');
        return this.bridge(method,{key,op,cursor,...(op==='search'&&{text:str('text',500)})});
      }
      case 'kanban': case 'forwarding': {
        if(!this.bridge)throw Error('请更新 Mac 插件');
        const action=str('action',20);
        if(action==='list')return this.bridge(method,{action});
        if(method==='forwarding'){
          if(action==='remove')return this.bridge(method,{action,id:str('id',512)});
        }else if(action==='review' && Number.isSafeInteger(p.id) && Number.isSafeInteger(p.rev) && ['accept','return'].includes(p.decision)){
          return this.bridge(method,{action,id:p.id,rev:p.rev,decision:p.decision});
        }else if(action==='setConcurrency' && Number.isInteger(p.value) && p.value>=1 && p.value<=6){
          return this.bridge(method,{action,revision:str('revision',100),value:p.value});
        }else if(action==='moveRule' && [-1,1].includes(p.direction)){
          return this.bridge(method,{action,revision:str('revision',100),id:str('id',100),direction:p.direction});
        }else if(action==='toggleRule'&&typeof p.enabled==='boolean'){
          return this.bridge(method,{action,id:str('id',100),revision:str('revision',100),enabled:p.enabled});
        }else if(action==='move'&&Number.isSafeInteger(p.id)&&Number.isSafeInteger(p.rev)&&['inbox','todo','active','review','done'].includes(p.stage)){
          return this.bridge(method,{action,id:p.id,rev:p.rev,stage:p.stage});
        }else if(action==='reply'&&Number.isSafeInteger(p.id)&&Number.isSafeInteger(p.rev)){
          return this.bridge(method,{action,id:p.id,rev:p.rev,text:str('text',6000)});
        }else if(['session','create','link'].includes(action)){
          const key=str('key');
          this.hub.session(key);
          if(action==='session')return this.bridge(method,{action,key});
          if(action==='create')return this.bridge(method,{action,key,title:str('title',180)});
          if(Number.isSafeInteger(p.id)&&Number.isSafeInteger(p.rev))return this.bridge(method,{action,key,id:p.id,rev:p.rev});
        }else if(['queue','cancelAuto'].includes(action)&&Number.isSafeInteger(p.id)&&Number.isSafeInteger(p.rev)){
          return this.bridge(method,{action,id:p.id,rev:p.rev,...(action==='queue'&&{rule:str('rule',100),revision:str('revision',100)})});
        }
        throw Error('无效的管理操作');
      }
      case 'sidebar': {
        if (!this.bridge) throw Error('请更新 Mac 插件');
        const action = str('action', 20);
        if (action === 'list') return this.bridge(method, { action });
        const key = str('key');
        this.hub.session(key);
        if (action === 'pin' && typeof p.pinned === 'boolean') return this.bridge(method, { action, key, pinned: p.pinned });
        if (action === 'folderPin' && typeof p.pinned === 'boolean') return this.bridge(method, { action, key, id: str('id', 100), pinned: p.pinned });
        if (action === 'move') return this.bridge(method, { action, key, id: p.id == null ? undefined : str('id', 100) });
        if (action === 'create') return this.bridge(method, { action, key, name: str('name', 64) });
        throw Error('不支持的整理操作');
      }
      case 'workspaceDiff': case 'compact': case 'review': {
        const key = str('key'), row = this.hub.session(key), d = this.hub.device(row.deviceId);
        if (!this.bridge || r.key !== key || !r.ready || r.status !== '已连接' ||
            d.access !== 'ready' || d.status !== 'online' || d.reconnecting || d.browseOnly ||
            !r.capabilities[method]) throw Error('此会话暂不支持该操作');
        if (method === 'workspaceDiff') return this.bridge(method, { key, refresh: p.refresh === true });
        if (r.capabilities.readOnly || r.busy.size || this.rewinding.has(key) ||
            r.conversation.interactions.length || r.conversation.turns.some(t => t.status === 'running'))
          throw Error('请等待当前操作完成并确认会话可写');
        r.busy.add(method);
        try {
          await this.bridge(method, { key, ...(method === 'review' && { target: { type: 'uncommittedChanges' } }) });
          return null;
        } finally { r.busy.delete(method); }
      }
      case 'mobileRewind': {
        const key = str('key'), turn = str('turn', 1000), tail = str('tail', 1000);
        const d = this.hub.device(this.hub.session(key).deviceId);
        if (!this.bridge || !key || key !== r.key || !r.ready || r.status !== '已连接' || !r.capabilities.rollback ||
            r.capabilities.readOnly || d.access !== 'ready' || d.status !== 'online' || d.reconnecting ||
            r.conversation.interactions.length || r.conversation.turns.some(t => t.status === 'running') ||
            r.conversation.turns.at(-1)?.turn_id !== tail || !r.conversation.turns.some(t => t.turn_id === turn))
          throw Error('会话未就绪或已变化，请刷新后重试');
        return this.bridge(method, { key, turn, tail, item: str('item', 1000),
          revision: p.revision === undefined ? undefined : str('revision', 100) });
      }
      case 'workspace': return this.bridge ? this.bridge('workspace', {}) : { descriptions: {}, workspaces: [], dispatchTasks: [], features: [] };
      case 'quotas': if (this.bridge) return this.bridge('quotas', { refresh: p.refresh === true }); throw new Error('Client 尚未开放额度中转');
      case 'deviceOptions': case 'createWorkspace': case 'describeDevice': {
        const id = str('deviceId'), d = this.hub.device(id);
        if (method !== 'describeDevice' && (d.access !== 'ready' || d.status !== 'online')) throw new Error('设备尚未连接');
        if (method === 'deviceOptions') return this.bridge ? this.bridge(method, { id, ...(p.refresh === true && { refresh: true }) }) : await this.client(d.provider).deviceOptions?.(d.remoteId) || { actions: [], models: [], workspace: false, dispatch: false };
        if (!this.bridge) throw new Error('Client 尚未开放此操作');
        if (method === 'createWorkspace') return this.bridge(method, { deviceId: id, path: str('path') });
        return this.bridge(method, { deviceId: id, description: str('description', 500) });
      }
      case 'sessionAction': case 'readState': case 'mcpStatus': case 'sessionOutput': case 'artifact': {
        const key = str('key'), row = this.hub.session(key), d = this.hub.device(row.deviceId);
        const offlineRead = method === 'readState' && (d.access === 'ready' || d.offlineCache);
        if (!offlineRead && (d.access !== 'ready' || d.status !== 'online')) throw new Error('设备尚未连接');
        if (!this.bridge) throw new Error('Client 尚未开放此操作');
        if (method === 'sessionAction') { const action = str('action', 20); if (!['archive', 'delete', 'fork', 'rename'].includes(action)) throw new Error('会话操作无效'); return this.bridge(method, { key, action, value: action === 'rename' ? str('value', 200) : undefined }); }
        if (method === 'sessionOutput') {
          if (!agentProfile(row).outputs) throw Error('该对话没有网关产物');
          return this.bridge(method,{key,...(p.id?{id:str('id',512)}:p.cursor?{cursor:str('cursor',2048)}:{})});
        }
        if (method === 'artifact') return this.bridge(method, { key, path: str('path') });
        if (p.readVersion !== undefined && (!Number.isSafeInteger(p.readVersion) || p.readVersion < 0))
          throw new Error('会话已读版本无效');
        return this.bridge(method, { key, read: p.read !== false, readVersion: p.readVersion });
      }
      case 'refresh': void this.hub.refresh(true); return null;
      case 'more': await this.hub.loadMore(); return null;
      case 'retryDevice': await this.hub.loadDevice(str('id')); return null;
      case 'select': this.select(peer, str('key'), Number.isSafeInteger(p.selection) ? p.selection : undefined); return null;
      case 'create': {
        const d = this.hub.device(str('deviceId')), cwd = str('cwd');
        if (d.access !== 'ready' || d.status !== 'online') throw new Error('目标设备未接入或已离线');
        if (!cwd.startsWith('/') || cwd.includes('\0')) throw new Error('请输入有效的项目绝对路径');
        if (r.busy.has('create')) throw new Error('正在创建对话'); r.busy.add('create');
        try {
          if(d.browseOnly||d.reconnecting)throw Error('此设备暂不可新建对话');
          const project=projectOptions(d);
          if(p.additionalDirs!=null&&(!project.multi||!this.bridge))throw Error('此设备不支持多项目工作区');
          if(p.workspaceName!=null&&(!project.named||!this.bridge))throw Error('此设备不支持工作区命名');
          const additionalDirs=p.additionalDirs!=null?workspaceRoots(cwd,p.additionalDirs).slice(1):undefined;
          const row = this.bridge ? await this.bridge('create', { deviceId: d.id, cwd,
            ...(additionalDirs?.length&&{additionalDirs}), ...(p.workspaceName!=null&&{workspaceName:workspaceName(p.workspaceName)}), ...(p.permission != null && { permission: str('permission', 100) }), model: p.model == null ? undefined : str('model', 200), dispatch: p.dispatch === true })
            : this.hub.upsert(d,await this.client(d.provider).createSession(d.remoteId,cwd));
          if(row?.id && row.deviceId===d.id) this.hub.expectFirstMessage(row);
          return row;
        } finally { r.busy.delete('create'); }
      }
      case 'send': case 'steer': case 'stop': case 'answer': case 'older': case 'attachment': break;
      default: throw new Error('手机端不支持此操作，请在 Mac 中管理账号与连接');
    }
    const key = str('key'); if (!key || r.key !== key) throw new Error('请先打开目标会话');
    if (r.busy.has('review') || r.busy.has('compact')) throw Error('请等待当前操作完成');
    if (this.rewinding.has(key)) throw Error('正在撤回消息，请稍后再试');
    const s = this.hub.session(key), d = this.hub.device(s.deviceId), client = this.client(s.provider);
    if (d.access !== 'ready' || d.status !== 'online' || !r.ready || r.status !== '已连接') throw new Error('会话尚未连接，请稍后重试');
    if (method !== 'older' && (d.reconnecting || d.browseOnly || r.capabilities.readOnly))
      throw Error(r.capabilities.readOnly || '设备正在重连或仅可浏览');
    const operation = method + key; if (r.busy.has(operation)) throw new Error('上一项操作尚未完成'); r.busy.add(operation);
    const generation = r.generation;
    try {
      if (method === 'attachment') {
        // Multipart transport only: keep the Agent's Attachment shape unchanged.
        // Uploads are scoped to this live reader and discarded on selection/disconnect.
        for (const [id, upload] of r.uploads) if (Date.now() - upload.updated > 600000) r.uploads.delete(id);
        const id = str('id', 100), chunk = str('chunk', 48000);
        if (p.offset === 0) {
          if (r.uploads.size >= 8 && !r.uploads.has(id)) throw new Error('最多添加 8 个附件');
          if (!Number.isSafeInteger(p.total) || p.total < 0 || p.total > 12 * 1024 * 1024 || !['text', 'data'].includes(p.field)) throw new Error('附件大小或格式无效');
          const value: Attachment = { id, name: str('name', 256), mime: str('mime', 128), size: p.size };
          if (!Number.isSafeInteger(value.size) || value.size < 0 || value.size > 8 * 1024 * 1024) throw new Error('附件不得超过 8 MB');
          r.uploads.set(id, { key, value, field: p.field, content: '', total: p.total, updated: Date.now() });
        }
        const upload = r.uploads.get(id);
        if (!upload || upload.key !== key || p.offset !== upload.content.length || upload.content.length + chunk.length > upload.total) throw new Error('附件传输中断，请重新发送');
        if ([...r.uploads.values()].reduce((n, u) => n + u.content.length, 0) + chunk.length > 16 * 1024 * 1024) throw new Error('附件合计过大');
        upload.content += chunk; upload.updated = Date.now(); return { received: upload.content.length };
      }
      if (method === 'send' || method === 'steer') {
        if (method === 'steer' && p.options != null) throw Error('运行中不能切换发送选项');
        const text = str('text', 100000), messageId = str('messageId', 100);
        if (!messageId || !p.options || typeof p.options !== 'object' || Array.isArray(p.options)) { if (p.options != null || !messageId) throw new Error('消息参数无效'); }
        const options: SendOptions = {}, caps = r.capabilities;
        // Only composer fields can enter the desktop command path. In particular
        // workspaceRoots and dispatch flags belong to the owner on the host.
        for (const field of ['model','effort','permission','mode','goal'] as const)
          if (p.options?.[field] != null) {
            const value = p.options[field];
            if (typeof value !== 'string' || value.length > (field === 'goal' ? 100000 : 512)) throw Error('消息参数无效');
            options[field] = value;
          }
        for (const field of ['plan','swarm','tower'] as const)
          if (p.options?.[field] != null) {
            if (typeof p.options[field] !== 'boolean' || !caps[field]) throw Error('当前 Agent 不支持所选模式');
            options[field] = p.options[field];
          }
        if (p.options?.skill) {
          options.skill = caps.skills.find(v => v.name === p.options.skill.name && v.path === p.options.skill.path);
          if (!options.skill) throw Error('当前 Agent 不支持所选技能');
        }
        if (p.options?.attachments != null) throw Error('请先上传附件');
        if (p.attachmentIds != null) {
          if (!Array.isArray(p.attachmentIds) || p.attachmentIds.length > 8 || new Set(p.attachmentIds).size !== p.attachmentIds.length) throw new Error('附件格式无效');
          options.attachments = p.attachmentIds.map((id: string) => { const u = r.uploads.get(id); if (!u || u.key !== key || u.content.length !== u.total) throw new Error('附件尚未传输完成'); return { ...u.value, [u.field]: u.content }; });
        }
        if (!text.trim() && !options.attachments?.length) throw new Error('消息不能为空');
        if (options.goal && !caps.goal || options.plan && !caps.plan || options.skill && !caps.skills.some(v => v.name === options.skill!.name && v.path === options.skill!.path)) throw new Error('当前 Agent 不支持所选能力');
        for (const [value, choices] of [[options.permission, caps.permissions], [options.model, caps.models], [options.mode, caps.modes]] as const) if (value && !choices?.some(v => v.id === value)) throw new Error('当前 Agent 不支持所选选项');
        if (options.effort != null) { const efforts = caps.models.find(v => v.id === (options.model || r.conversation.model))?.efforts || caps.models.flatMap(v => v.efforts || []); if (typeof options.effort !== 'string' || !efforts.includes(options.effort)) throw new Error('当前模型不支持所选思考强度'); }
        checkAttachments(s, caps, options.attachments, method === 'steer');
        const submittedAt = Date.now();
        if (method === 'steer' && (!caps.steer || !client.steer)) throw Error('该 Agent 不支持运行中追加指令');
        const before = r.conversation;
        if (this.bridge) await this.bridge(method, { key, text, messageId, options, submittedAt });
        else if (method === 'steer') {
          await client.steer!(d.remoteId, s.remoteId, text, messageId, options);
          this.hub.userSent(key, submittedAt);
        }
        else {
          await client.send(d.remoteId, s.remoteId, text, messageId, options);
          this.hub.acceptedMessage(key,text);
          this.hub.userSent(key, submittedAt);
        }
        if (r.generation === generation && (options.model || options.effort) &&
            before.model === r.conversation.model && before.effort === r.conversation.effort) {
          r.conversation = reduceFrame(r.conversation, { type: 'model', agent_id: 'main', session_id: s.remoteId, model: options.model, effort: options.effort });
          this.cache?.save(key, r);
          this.publish(peer, r);
        }
        if (generation === r.generation) for (const id of p.attachmentIds || []) r.uploads.delete(id);
      }
      if (method === 'stop') {
        if (r.codex && r.ready && r.conversation.turns.length) this.cache?.save(key, r);
        if (this.bridge) await this.bridge('stop', { key });
        else await client.abort(d.remoteId, s.remoteId);
      }
      if (method === 'answer') {
        const id = str('interaction', 256);
        const pending = r.conversation.interactions.find(i => i.interaction_id === id);
        if (!p.body || typeof p.body !== 'object' || Array.isArray(p.body)) throw new Error('回答格式无效');
        if (!pending) {
          const prompt = r.codex && this.interactions.pending(key, r.conversation.turns.at(-1)).find(q => q.interaction_id === id);
          if (!prompt || !client.steer) throw new Error('问题或审批已失效，请刷新会话');
          const text = checkedAsyncReply(prompt.request, p.body);
          await this.interactions.submit(key, id, true, () => {
            const options = { replyTurnId: prompt.request.asyncTurn };
            return this.bridge
              ? this.bridge('steer', { key, text, messageId: id, options })
              : client.steer!(d.remoteId, s.remoteId, text, id, options);
          });
          return null;
        }
        const body = checkedAnswer(s.sourceProvider || s.provider, pending, p.body, p.expected);
        const expected = approvalIdentity(pending.request || {});
        await this.interactions.submit(key, id, false, () => this.bridge
          ? this.bridge('answer', { key, interaction: id, body, expected })
          : client.answer(d.remoteId, s.remoteId, id, body, expected));
        // All phones viewing this conversation immediately lose the resolved prompt.
        for (const [other, value] of this.readers) if (value.key === key) { value.conversation = { ...value.conversation, interactions: value.conversation.interactions.filter(i => i.interaction_id !== id) }; this.publish(other, value); }
      }
      const first = r.conversation.turns[0];
      // Turns the Mac already holds come first; only then ask the Agent for more.
      if (method === 'older' && first && r.floor !== undefined && first.ordinal < r.floor) {
        r.floor = floorBefore(r.conversation.turns, r.floor); this.publish(peer, r);
      } else if (method === 'older' && r.conversation.hasMore && r.conversation.agentId && first) {
        const page = await client.older(d.remoteId, s.remoteId, r.conversation.agentId, first.ordinal);
        if (r.generation === generation) {
          r.conversation = { ...r.conversation, hasMore: page.has_more, turns: [...new Map([...page.turns, ...r.conversation.turns].map(t => [t.turn_id, t])).values()].sort((a, b) => a.ordinal - b.ordinal) };
          if (r.floor !== undefined) r.floor = floorBefore(r.conversation.turns, r.floor);
          this.publish(peer, r);
        }
      }
      return null;
    } finally { r.busy.delete(operation); }
  }
}

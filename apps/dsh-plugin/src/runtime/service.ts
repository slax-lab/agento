import { taskTool, TaskTools, openCodeTaskFormat, structuredTask } from './task-tools';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { requireWritable } from '@agento/core/presence';
import { approvalIdentity, checkedAnswer } from '@agento/core/approvals';
import { canRewind, checkAttachments } from '@agento/core/session-controls';
import { artifactRoute, projectOptions, sourceAgent } from '@agento/core/agent-profiles';
import { DesktopAgent, DesktopHost } from './desktop';
import { relayServer } from '@agento/transport/protocol';
import type { IngressRequest } from '@agento/transport/host';
import { notAvailable, streamAgentApi } from './agent-ingress';
import { registerProviders } from './providers';
import { workspaceRoots, workspaceName } from '@agento/core/project-folders';
import { randomBytes, randomUUID } from 'node:crypto';
import { version as pluginVersion } from '../../manifest.json';
import { QuotaStore } from '@agento/core/quota';
import { LatestValue } from '@agento/core/latest-value';
import { recordsFromFrame, sessionModelFromFrame } from '@agento/core/usage';
import { codexUsageDescription, parseCodexUsage, type CodexUsageRow } from '@agento/core/codex-usage';
import { artifactPath, checkedArtifact, kimiDelivery } from '@agento/core/artifacts';
import { DSHRemoteClient } from '@agento/core/dsh-remote';
import { ClaudeClient } from '@agento/core/claude';
import { ConversationPool, type CachedConversation, type PooledConversation } from '@agento/core/conversation-pool';
import { BackgroundConnections } from '@agento/core/background-connections';
import { type SendOptions, type CreateOptions, type DeviceOptions, type SessionAction, type MCPServer, type ReviewTarget } from '@agento/core/agent';
import { KimiCalls } from '@agento/core/kimi-mcp';
import { mentionNames } from '@agento/core/mentions';
import { RemoteTools, remoteTool } from '@agento/core/remote-tools';
import { validateModel } from '../controls';
import { DispatchJournal } from '@agento/core/dispatch-journal';
import { nativeCLIIDs, localAgentIDs, localAgentSettings, type LocalAgentID } from '@agento/core/local-launch';
import { handoffPrompt, type HandoffMode } from '@agento/core/handoff';
import { agentTools, TaskDeduplicator } from '@agento/core/ai-tools';
import { processRPC } from './process';
import { platform, platformCall, emit, socket } from './platform';
import { LocalCodexActivity } from './codex-activity';
import { CodexAccounts } from '@agento/core/codex-accounts';
import { CodexClient, type CodexIO } from '@agento/core/codex';
import { KimiClient, interrupted, type Runtime } from '@agento/core/kimi';
import { CloudAgent } from './cloud';
import { cloudProviders, AgentHub, providers, type ProviderID, type HubSnapshot } from '@agento/core/hub';
import { alertBody } from '@agento/transport/alerts';
import { RelayHost } from '@agento/transport/host';
import { RequestMeter } from '@agento/core/request-governor';
import { RelayWorkspace, shareConversations } from '@agento/transport/workspace';

// Counts outgoing HTTP per host and minute; a burst over the limit is reported once.
const requestMeter = new RequestMeter(120, (host, count) => emit('fatal', { message: `检测到对 ${host} 的请求过于频繁（每分钟 ${count} 次），请检查连接状态` }));
const base = {
  uuid: () => randomUUID(), request: (url: string, options: any) => { requestMeter.record(url); return platformCall('http', { url, options }); },
  load: (provider: string) => platformCall('load', { provider }), save: (provider: string, value: any) => platformCall('save', { provider, value }),
};
const kimiIO: Runtime = { ...base, trace: (event, data) => { if (event === 'connection') { connectionDiagnostics.push({ ...data, at: Date.now() }); if (connectionDiagnostics.length > 80) connectionDiagnostics.shift(); } }, binary: (url, headers) => platformCall('binaryHTTP', { url, headers }), load: () => base.load('kimi'), save: value => base.save('kimi', value), socket: (url, token) => socket(url, { Authorization: `Bearer ${token}` }) };
const connectionDiagnostics: any[] = [];
const hostActivity = new LocalCodexActivity();
const codexIO: CodexIO = {
  hostActivity: {
    matches: name => hostActivity.matches(name),
    read: (home,thread) => home === join(homedir(),'.codex') ? hostActivity.read(home,thread) : Promise.resolve(undefined),
  },
  clientVersion: pluginVersion,
  ...base, load: () => base.load('codex'), save: value => base.save('codex', value), socket,
  trace: (event, data) => { if (event === 'connection') { connectionDiagnostics.push({ ...data, at: Date.now() }); if (connectionDiagnostics.length > 80) connectionDiagnostics.shift(); } },
  randomSecret: () => randomBytes(32).toString('base64url'), sha256: text => platformCall('sha256', { text }),
  readDesktopLogin: () => platformCall('desktopLogin'),
  createKey: () => platformCall('key', { operation: 'create' }), getKey: keyId => platformCall('key', { operation: 'get', keyId }),
  deleteKey: keyId => platformCall('key', { operation: 'delete', keyId }), sign: (keyId, payload) => platformCall('key', { operation: 'sign', keyId, payload }),
  authorize: (url, state) => platformCall('authorize', { url, state }),
};
const remote = { kimi: new KimiClient(kimiIO), codex: new CodexClient(codexIO) };
let activeCodex: CodexClient | CodexAccounts = remote.codex;
const dsh = new DSHRemoteClient({ load: () => base.load('dsh-remote'), save: value => base.save('dsh-remote', value), connect: () => processRPC('deepseek-remote'), uuid: base.uuid });
dsh.onReading = (device, session, unread, manual) =>
  hub.setRead(JSON.stringify(['deepseek', device, session]), !unread, manual);
dsh.onUsage = records => emit('usageRecords', { records });
export const desktops = new DesktopAgent({
  socket:url=>socket(url,{},true),
  load:()=>base.load('relay-desktops'),
  save:value=>base.save('relay-desktops',value),
  self:()=>relay.hostId,
  index:(device,items,removed)=>hub.forwardedIndex(device,items,removed),
  changed:(removed)=>{
    clearDeviceOptions('relay');
    if (removed?.length) hub.forgetForwardedAgents(removed);
    void hub.refresh(true);
  },
  pair:async(ticket,name)=>{
    const response=await platformCall('relayHttp',{url:relayServer()+'/v1/pair',options:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,name})}});
    if(response.status!==200) throw Error('配对码已失效，请重新生成');
    return JSON.parse(response.text);
  },
});
const clients = registerProviders({remote, codexIO, desktops, dsh, base});
for (const provider of ['codex', 'codex-local'] as const) {
  (clients[provider] as CodexClient).onTitle = (device, thread, title) => {
    const key = JSON.stringify([provider, device, thread]);
    if (hub.findSession(key)) hub.setTitle(key, title);
  };
  (clients[provider] as CodexClient).onReading = (device, frame) => {
    const key = JSON.stringify([provider, device, frame.session_id]);
    hub.observeReading(key, frame);
    if (frame.type === 'turn.ended') hub.activity(key, false, false);
  };
  (clients[provider] as CodexClient).onUsage = (device, frame) => {
    const agentID = JSON.stringify([provider, device]), known = hub.findDevice(agentID);
    const records = recordsFromFrame({ provider, session: frame.session_id!, agentID, agentName: known?.name || (provider === 'codex-local' ? '本机 · Codex' : '远程 Codex'), channel: provider === 'codex-local' ? '本机 Agent' : '远程 Agent' }, frame);
    if (records.length) emit('usageRecords', { records });
  };
}
let preferences: any = {};
let dispatchEnabled = true;
let cacheTimer: ReturnType<typeof setTimeout> | undefined, pendingSummary: HubSnapshot | undefined, summarySavedAt = 0, refreshTimer: ReturnType<typeof setInterval>;
// Inside DSH the host opens conversations on demand. Warming would resume Codex
// threads nobody opened, and Codex then reports them as just updated.
let warmingEnabled = false;
const cacheWrites = new Map<string, ReturnType<typeof setTimeout>>();
export function releaseIdleReader(key: string) {
  const entry = pool.get(key);
  if (!entry || pool.observed(key) || entry.conversation.interactions.length) return;
  const { client, session, device } = entry;
  if (client instanceof CloudAgent) {
    if (entry.conversation.turns.some(t => t.status === 'running')) return;

  } else if (client instanceof CodexAccounts ? client.holdsThread(device, session) : !(client instanceof CodexClient) || client.holdsThread(session, device)) return;
  if (entry.loaded && entry.conversation.turns.length && cacheWrites.has(key)) {
    clearTimeout(cacheWrites.get(key));
    cacheWrites.delete(key);
    saveTranscript(key, entry);
  }
  pool.close(key);
}
// Each write stores the whole conversation, so streaming turns are coalesced
// to one write per 15 s; a finished turn (or idle change) is written after 1 s.
function cacheConversation(entry: PooledConversation, settled = false) {
  if (!entry.loaded) return;
  const running = entry.conversation.turns.some(t => t.status === 'running');
  if (settled) { clearTimeout(cacheWrites.get(entry.key)); cacheWrites.delete(entry.key); }
  if (cacheWrites.has(entry.key)) return;
  cacheWrites.set(entry.key, setTimeout(() => {
    cacheWrites.delete(entry.key);
    if (pool.get(entry.key) === entry && entry.loaded) {
      void platformCall('conversationCacheWrite', { key: entry.key, value: { conversation: entry.conversation, capabilities: entry.capabilities } }).catch(() => {});
      releaseIdleReader(entry.key);
    }
  }, running && !settled ? 15000 : 1000));
}
// Workspace diffs are fetched only on demand and cached briefly per conversation.
const workspaceDiffs = new Map<string, { value: { sha: string; diff: string }; until: number }>();
const pool = new ConversationPool((entry, frame) => {
  if (frame?.type === 'session') {
    const row = hub.findSession(entry.key);
    if (row) hub.observeSession(row.deviceId, frame);
    return;
  }
  if ((frame?.type === 'turn.ended' && interrupted(frame.turn)) ||
      (frame?.type === 'turn.started' && entry.loaded && entry.conversation.turns.length > 1)) {
    // The reader can be released immediately on switch. Persist its last
    // streamed answer now instead of losing the deferred write on close.
    clearTimeout(cacheWrites.get(entry.key));
    cacheWrites.delete(entry.key);
    saveTranscript(entry.key, entry);
  } else cacheConversation(entry, frame?.type === 'turn.ended');
  if (!frame && entry.status !== '已连接') {
    kimiCalls.end(entry.key);
    remoteTools.end(entry.key);
  }
  if (frame && entry.client instanceof KimiClient) kimiCalls.observe(entry.key, frame);
  if (frame?.type === 'turn.ended' && !frame.history_replay && (!frame.agent_id || frame.agent_id === 'main')) remoteTools.end(entry.key);
  dispatchJournal.event(entry.key, entry.conversation, frame);
  if (frame) {
    const row = hub.findSession(entry.key);
    if (row) {
      hub.observeLiveMessage(entry.key, frame);
      const device = hub.device(row.deviceId), identity = { provider: row.provider, session: row.remoteId, agentID: row.deviceId, agentName: device.name, channel: device.remoteId === 'localhost' ? '本机 Agent' : '远程 Agent' };
      const records = recordsFromFrame(identity, frame), reference = sessionModelFromFrame(identity, frame);
      if (reference) emit('usageModel', reference);
      if (records.length) emit('usageRecords', { records });
    }
  }
  if (frame?.type === 'item.started' || frame?.type === 'turn.started' || frame?.type === 'turns' || frame?.type === 'turn.ended')
    hub.observePrompt(entry.key, frame);
  if (frame?.type === 'turn.ended' || frame?.type === 'read_state') hub.observeReading(entry.key, frame);
  if (frame?.type === 'turn.ended' || frame?.type === 'turn.diff') workspaceDiffs.delete(entry.key);
  // A forwarded subscription can join mid-turn and receive only snapshots.
  // Use the merged tail, never a historical child or a detail-only page.
  if (frame?.type === 'turns' && (entry.client === desktops || entry.client instanceof CodexClient || entry.client instanceof CodexAccounts) &&
      (!frame.agent_id || frame.agent_id === 'main')) {
    const last = entry.conversation.turns.at(-1);
    if (last && frame.turns?.some((t:any) => t.turn_id === last.turn_id))
      hub.activity(entry.key, last.status === 'running');
  }
  // A Kimi reconnect may start with a running snapshot and no turn.started.
  if (frame?.type === 'turns' && entry.client instanceof KimiClient && entry.conversation.turns.at(-1)?.status === 'running')
    hub.activity(entry.key, true);
  if (frame && (['turn.started', 'turn.ended', 'interaction'].includes(frame.type) || (frame.type === 'turns' && entry.client instanceof CloudAgent))) hub.activity(entry.key, entry.conversation.turns.some(t => t.status === 'running'), entry.conversation.interactions.length > 0, entry.conversation.interactions[0]?.kind);
}, 32);
// Startup snapshots hide Codex until its account store is restored. They must
// not replace the on-disk session index while a slow login is still loading.
let summariesReady = false;
const desktopSnapshots = new LatestValue<HubSnapshot>(snapshot => emit('snapshot', { ...snapshot, folderDevices:hub.removedDevices() }));
let lastSnapshot: HubSnapshot | undefined;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let notice = '';
function notifyPhones(snapshot: HubSnapshot) {
  const previous = lastSnapshot;
  lastSnapshot = snapshot;
  if (!previous || !relay.notificationTargets().length) return;
  const body = alertBody(previous, snapshot);
  if (!body) return;
  if (!notice || body.includes('审批')) notice = body;
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    const body = notice; notice = ''; pushTimer = undefined;
    for (const to of relay.notificationTargets()) {
      // Fixed destination. No message content, user names, session IDs or paths.
      void fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, title: 'Agento', body, sound: 'default', ttl: 300 }),
        signal: AbortSignal.timeout(12000),
      }).then(r => r.json()).catch(() => {});
    }
  }, 2500);
}
const hub = new AgentHub(clients, snapshot => {
  desktopSnapshots.push(snapshot); quotaStore.reconcile(snapshot.devices);
  relayWorkspace.snapshot(snapshot);
  desktopHost.syncTitles();
  notifyPhones(phoneSnapshot(snapshot));
  if (!snapshot.devices.some(d => d.provider === 'deepseek' && d.status === 'online')) emit('usageSources', { provider: 'deepseek', replace: true, sources: [] });
  // Running sessions change updatedAt on every activity; persist the summary at most every 10 s.
  if (summariesReady) pendingSummary = snapshot;
  if (!cacheTimer) cacheTimer = setTimeout(() => { cacheTimer = undefined; const value = pendingSummary; pendingSummary = undefined; if (value) { summarySavedAt = Date.now(); void platformCall('cacheSave', hub.cacheIndex(value)); } }, Date.now() - summarySavedAt > 10000 ? 1500 : 10000 - (Date.now() - summarySavedAt));
  // The sidebar hides duplicate Codex threads. A paired peer can still be
  // using the hidden remote writer, so only retire genuinely inaccessible rows.
  const allowed = new Set<string>(), active = new Set<string>();
  for (const key of pool.keys()) {
    const row = hub.accessibleSession(key);
    if (!row) continue;
    allowed.add(key);
    if (row.isRunning || row.needsAttention) active.add(key);
  }
  pool.reconcile(allowed);
  pool.retain(active);
  if (warmingEnabled) { background.reconcile(snapshot.devices); }
}, id => preferences.localAgents?.[id]?.enabled !== false);
function saveTranscript(key: string, { conversation, capabilities }: CachedConversation) {
  void platformCall('conversationCacheWrite', { key, value: { conversation, capabilities } }).catch(() => {});
}
let hiddenRows=new Set<string>();
let hideDelegated=true;
const phoneSnapshot=(value:HubSnapshot)=>({...value,sessions:value.sessions.filter(s=>!s.layout?.hidden && !hiddenRows.has(s.id) && (!hideDelegated||!s.delegated))});
const relayWorkspace = new RelayWorkspace(hub, provider => clients[provider as ProviderID], (peer, event, data) => relay.event(event, data, peer), relayCommand,
  key => { emit('dshInteraction', { key }); }, {
    read: async key => (await platformCall<CachedConversation | null>('conversationCacheRead', { key }))?.conversation,
    save: (key, value) => { if (!pool.get(key)?.loaded) saveTranscript(key, value); },
  }, prepareConversation,phoneSnapshot);
export const interactionState = relayWorkspace.interactions;
// The shared Agent's public API. Toagent turns it on and authenticates callers.
let agentIngress = false;
const agentApi = (request: IngressRequest, write: (frame: any) => void, signal: AbortSignal) =>
  phoneBridge.action && agentIngress
    ? streamAgentApi(phoneBridge.action, request, write, signal)
    : Promise.resolve(notAvailable(write));
const relay: RelayHost = new RelayHost({
  ingress: { enabled: () => agentIngress, request: agentApi },
  random: () => randomBytes(32).toString('base64url'),
  load: () => platformCall('load', { provider: 'relay' }),
  save: value => platformCall('save', { provider: 'relay', value }),
  request: (url, options) => platformCall('relayHttp', { url, options }), socket: url => socket(url, {}, true),
  changed: state => emit('relay', state), join: peer => { if(!relay.scope(peer)) relayWorkspace.join(peer); },
  leave: peer => { desktopHost.leave(peer);relayWorkspace.leave(peer); },
  command: (peer, method, params) => relay.scope(peer) ? desktopHost.request(peer,method,params) : method === 'notifications'
    ? relay.registerNotifications(peer, params?.token)
    : relayWorkspace.command(peer, method, params),
});
export const desktopHost = new DesktopHost(relay,hub,clients,command,prepareConversation);
const quotaStore = new QuotaStore(d => clients[d.provider].quota?.(d.remoteId), rows => { emit('quotas', { rows }); relayWorkspace.broadcast('quotas', { rows }); });
const background = new BackgroundConnections(d => clients[d.provider], (device, frame) => {
  if ((frame.type === 'item.started' || frame.type === 'turn.started' || frame.type === 'turn.ended') && frame.session_id)
    hub.observePrompt(JSON.stringify([device.provider, device.remoteId, frame.session_id]), frame);
  if (frame.session_id && (!frame.agent_id || frame.agent_id === 'main')) {
    const key = JSON.stringify([device.provider, device.remoteId, frame.session_id]);
    hub.observeReading(key, frame);
    if (!frame.history_replay && frame.type === 'turn.started') hub.activity(key, true);
    if (!frame.history_replay && frame.type === 'turn.ended') hub.activity(key, false, false);
  }
  if (frame.type === 'threadStatus') {
    hub.activity(JSON.stringify([device.provider,device.remoteId,frame.session_id]), frame.running, frame.pending, frame.pendingKind);
  }
  if (frame.type === 'session') hub.observeSession(device.id, frame);
}, device => {
  // Prime only device-wide metadata on the persistent socket. Opening a
  // conversation, even momentarily, would be the wrong lifecycle here.
  if (!warmingEnabled) return;
  void deviceOptions(device.id).catch(() => {});
}, () => { if (warmingEnabled) void hub.refresh(); },
(device, connected) => { if (warmingEnabled) hub.deviceLink(device.id, connected); });
export function savedProjectRoots(key: string) {
  return preferences.projectRoots?.[key];
}
function restoreProjects(key: string) {
  const roots = preferences.projectRoots?.[key];
  if (!roots) return;
  const row = hub.session(key), client = clients[row.provider];
  if (client.rememberProjects) {
    if (row.cwd !== roots[0]) throw Error('会话主目录已变化，请重新确认项目');
    client.rememberProjects(row.remoteId, workspaceRoots(row.cwd!,roots.slice(1)));
  }
}
function prepareConversation(key: string) {
  const s = hub.session(key), client = clients[s.provider];
  restoreProjects(key);
  client.remember?.({ id: s.remoteId, title: s.title, cwd: s.cwd, updated_at: s.updatedAt });
}
function open(key: string, force = false) {
  const s = hub.session(key), d = hub.device(s.deviceId);
  if (d.access !== 'ready') throw new Error('请先完成这台设备的配对');
  if (d.status !== 'online' && !offlineReadable(s.provider)) throw new Error('设备离线，请确认 Agent 正在运行');
  const client = clients[s.provider];
  prepareConversation(key);
  return pool.open(key, client, d.remoteId, s.remoteId, s.cwd, force);
}
/** Claude Code transcripts on this Mac open read-only while the agent is off. */
function offlineReadable(provider: ProviderID) { return provider === 'claude';
}
async function settings() { relayWorkspace.broadcast('workspace', mobileWorkspace()); emit('settings', { preferences, localAgents: await platformCall('localCatalog'), aiAccess: await platformCall('aiStatus'), dshRemote: dsh.publicConfig }); }
async function saveSettings(p: any) {
  const restart = p.localAgent?.id as ProviderID | undefined;
  if (restart && !localAgentIDs.includes(restart as LocalAgentID)) throw new Error('未知本机 Agent');
  if (restart) {
    const client = clients[restart];
    const active = hub.snapshot().sessions.some(row => row.provider === restart &&
      (row.isRunning || row.needsAttention ||
       pool.get(row.id)?.conversation.turns.at(-1)?.status === 'running'));
    if (active) throw Error('这个本机 Agent 还有任务在执行或等待确认，请在结束后再修改设置');
    const next = localAgentSettings(restart as LocalAgentID, p.localAgent, preferences.localAgents?.[restart]);
    const localAgents = { ...preferences.localAgents, [restart]: next };
    await platformCall('preferencesSave', { ...preferences, localAgents });
    preferences.localAgents = localAgents;
    // Configuring a disabled agent must not start it or disturb other providers.
    if (next.enabled || p.localAgent.enabled === false) {
      clearDeviceOptions(restart);
      hub.forget(restart);
      client.suspend?.();
      await hub.restore([restart]);
      void hub.refresh(true);
    }
    return settings();
  }
  if (p.deviceId) { hub.device(p.deviceId); preferences.descriptions = { ...preferences.descriptions, [p.deviceId]: String(p.description || '').slice(0, 500) }; }
  if (p.aiAccess) preferences.aiAccess = { allowConfig:p.aiAccess.allowConfig===true, enabled: !!p.aiAccess.enabled, allowTasks: !!p.aiAccess.allowTasks };
  if (typeof p.relayEnabled === 'boolean') preferences.relayEnabled = p.relayEnabled;
  await platformCall('preferencesSave', preferences);
  await settings();
}
// User actions re-arm parked connections and auth-blocked discovery.
function rearm(provider?: string, device?: string) {
  if (!provider || provider === 'codex') activeCodex.resetConnections(provider ? device : undefined);
  if (!provider || provider === 'kimi') remote.kimi.resetConnections(provider ? device : undefined);
  if (provider === 'codex' || provider === 'kimi') hub.unblock(provider); else if (!provider) hub.unblock();
}
const loginFlows = new Map<string, any>(); let loginGeneration = 0;
function loginProvider(provider: unknown) {
  if (provider === 'kimi' || provider === 'codex') return provider;
  throw new Error('不支持的登录账号');
}
async function login(provider: 'kimi' | 'codex', accountId?: string) {
  const generation = ++loginGeneration;
  const client = provider === 'codex' ? activeCodex : remote.kimi;
  const flow = client instanceof CodexAccounts ? await client.beginLogin(accountId) : await client.beginLogin();
  if (generation !== loginGeneration) return;
  loginFlows.set(provider, flow);
  emit('login', { provider, code: flow.user_code, url: flow.verification_uri_complete || flow.verification_uri });
  let interval = Math.max(5, Number(flow.interval) || 5) * 1000;
  const poll = async () => { if (generation !== loginGeneration) return; try {
    const result = client instanceof CodexAccounts
      ? await client.pollLogin(flow, () => generation === loginGeneration)
      : await client.pollLogin(flow);
    if (generation !== loginGeneration) return;
    if (result === 'success') {
      loginFlows.delete(provider); rearm(provider);
      await hub.restore([provider]);
      if (generation === loginGeneration) emit('login', { provider, complete: true });
      void hub.refresh(true);
      return;
    }
    if (result === 'slow_down') interval += 5000; setTimeout(poll, interval);
  } catch (e) { if (generation === loginGeneration) emit('login', { provider, error: e instanceof Error ? e.message : '登录失败' }); } };
  setTimeout(poll, interval); return null;
}
const tasks = new Map<string, TaskDeduplicator>();
let dispatchSave: ReturnType<typeof setTimeout> | undefined;
const dispatchJournal = new DispatchJournal(rows => {
  preferences.dispatchTasks = rows; emit('dispatchTasks', { rows }); relayWorkspace.broadcast('dispatchTasks', { rows });
  clearTimeout(dispatchSave); dispatchSave = setTimeout(() => { void platformCall('preferencesSave', preferences).catch(e => emit('fatal', { message: e.message })); }, 400);
});
async function persistDispatch() { clearTimeout(dispatchSave); await platformCall('preferencesSave', preferences); }

const deviceOptionCache = new Map<string, DeviceOptions>();
const optionsAt = new Map<string,number>();
let usageSummaryTask: Promise<any[]> | undefined;
async function usageSummaries(kimiTargets: { device: string; session: string }[] = [], localRows: CodexUsageRow[] = []) {
  if (usageSummaryTask) return usageSummaryTask;
  usageSummaryTask = (async () => {
    const results: any[] = [];
    emit('usageSummaryStatus', { running: true });
    try {
      const emitCodex = (rows: CodexUsageRow[], device: string, name: string, local = false) => {
        const records = rows.map(r => ({ ...r, id: `codex/${device}/${r.session}/database`, provider: 'codex', agentID: JSON.stringify([local ? 'codex-local' : 'codex', device]), agentName: name, channel: local ? '本机 Agent' : '远程 Agent', model: r.model || '未归属模型', modelBasis: r.model ? 'session' : undefined, input: r.input ?? 0, output: r.output ?? 0, cached: r.cached ?? 0, source: local ? 'summary:codex-local-usage' : `summary:codex-remote:${device}`, kind: 'snapshot' }));
        emit('usageRecords', { records });
      };
      await Promise.all([(async () => { const value = await dsh.usageSummary(); emit('usageSources', { provider: 'deepseek', replace: true, sources: value.sources }); results.push(...value.sources); })(), ...(localRows.length ? [(async () => {
        try {
          const rows = parseCodexUsage({ exitCode: 0, stdout: JSON.stringify({ rows: localRows }) });
          const details = await (clients['codex-local'] as CodexClient).usageBreakdown('localhost', rows, found => emitCodex(found, 'localhost', '本机 · Codex', true));
          emit('usageSources', { sources: [{ id: JSON.stringify(['codex-local', 'localhost']), provider: 'codex-local', name: 'Codex', remote: false, state: 'ready', detail: '用量索引已读取 · ' + codexUsageDescription(details), updated: Date.now() / 1000 }] });
          results.push({ provider: 'codex-local', ...details });
        } catch { results.push({ provider: 'codex-local', unavailable: true }); }
      })()] : []), ...(['codex', 'kimi'] as const).map(async provider => {
        if (!hub.snapshot().accounts.find(a => a.id === provider)?.connected) {
          emit('usageSources', { provider, replace: true, sources: [] }); return;
        }
        try {
          // Independent device discovery, without listing conversations. Do not
          // infer remote availability from an old sidebar snapshot.
          const { devices } = await (provider === 'codex' ? activeCodex : remote.kimi).devices();
          const sources = devices.map(d => ({ id: JSON.stringify([provider, d.device_id]), provider, name: d.alias || provider, remote: true, state: 'probing', detail: '正在探测设备用量接口' }));
          emit('usageSources', { provider, replace: true, sources });
          for (let i = 0; i < devices.length; i += 2) {
            const batch = await Promise.all(devices.slice(i, i + 2).map(async d => {
              const source = { id: JSON.stringify([provider, d.device_id]), provider, name: d.alias || provider, remote: true };
              if (provider === 'codex' && d.pairing !== 'paired') return { ...source, state: 'unavailable', detail: '已发现设备 · 需要单独配对' };
              if (d.status !== 'online') return { ...source, state: 'unavailable', detail: '设备离线 · 保留上次已读用量' };
              try {
                if (provider === 'kimi') {
                  const sessions = [...new Set(kimiTargets.filter(t => t?.device === d.device_id && typeof t.session === 'string' && t.session.length > 0 && t.session.length <= 500).map(t => t.session))].slice(0, 5000);
                  let matched = 0, done = 0, failed = 0;
                  const quota = await remote.kimi.probeUsage(d.device_id).catch(() => ({ state: 'events', detail: '额度暂不可读' }));
                  for (let j = 0; j < sessions.length; j += 2) {
                    const references = (await Promise.all(sessions.slice(j, j + 2).map(async session => {
                      try { const model = await remote.kimi.sessionModel(d.device_id, session); if (model) { matched++; return { provider, session, agentID: source.id, model }; } failed++; }
                      catch { failed++; }
                      finally { done++; }
                    }))).filter(Boolean);
                    emit('usageModels', { models: references });
                    emit('usageSources', { sources: [{ ...source, state: 'probing', detail: `补全会话模型 ${done}/${sessions.length} · 已匹配 ${matched}` }] });
                  }
                  return { ...source, ...quota, detail: sessions.length ? `模型元数据 ${matched}/${sessions.length} 已补全${failed ? ` · ${failed} 个暂不可读` : ''}；无设备级 Token 汇总` : quota.detail, updated: Date.now() / 1000, models: matched, modelRequests: sessions.length, modelFailures: failed };
                }
                const rows = await activeCodex.usageSummary(d.device_id);
                emitCodex(rows, d.device_id, source.name);
                const breakdown = await activeCodex.usageBreakdown(d.device_id, rows, found => emitCodex(found, d.device_id, source.name));
                return { ...source, state: 'ready', detail: `用量索引 ${rows.length} 个会话 · ${codexUsageDescription(breakdown)}`, updated: Date.now() / 1000, rows: rows.length, models: rows.filter(r => r.model).length, breakdown };
              } catch (e) { return { ...source, state: 'unavailable', detail: e instanceof Error ? e.message : '设备用量探测失败' }; }
            }));
            results.push(...batch); emit('usageSources', { sources: batch });
          }
        } catch (e) {
          const detail = e instanceof Error ? e.message : '远程设备发现失败';
          // Preserve known devices on a transient discovery error, but label
          // their counters as cached instead of reporting successful probing.
          const sources = hub.snapshot().devices.filter(d => d.provider === provider).map(d => ({ id: d.id, provider, name: d.name, remote: true, state: 'unavailable', detail: '自动探测失败 · ' + detail }));
          emit('usageSources', { provider, replace: true, sources }); results.push(...sources);
        }
      })]);
      return results;
    } finally { emit('usageSummaryStatus', { running: false }); }
  })().finally(() => { usageSummaryTask = undefined; });
  return usageSummaryTask;
}
const optionsLoading = new Map<string, Promise<DeviceOptions>>();
export function cachedOptions(id: string) { return deviceOptionCache.get(id); }
function clearDeviceOptions(provider: ProviderID) {
  for (const d of hub.snapshot().devices) if (d.provider === provider) {
    deviceOptionCache.delete(d.id); optionsAt.delete(d.id); optionsLoading.delete(d.id);
  }
}

async function deviceOptions(id: string, refresh = false) {
  const d = hub.device(id), client = clients[d.provider];
  if (d.access !== 'ready' || d.status !== 'online') throw new Error('设备尚未连接');
  const cached = deviceOptionCache.get(id);
  if (!refresh && cached?.models.length && Date.now() - (optionsAt.get(id) || 0) < 60000) return cached;
  const pending = optionsLoading.get(id);
  if (pending && !refresh) return pending;
  const request: Promise<DeviceOptions> = Promise.resolve().then(async () => {
    let options: DeviceOptions = await client.deviceOptions?.(d.remoteId, refresh) || { actions: [], models: [], workspace: d.remoteId === 'localhost', dispatch: false };
    // Kimi and Codex expose device-wide catalogs. Never open someone else's
    // conversation to fill in a temporary empty result from these endpoints.
    if (!options.models.length && !localAgentIDs.some(id=>id===d.provider) && !['kimi','codex','relay'].includes(d.provider) && client.capabilities) {
      const recent = hub.snapshot().sessions.find(s => s.deviceId === id && !s.cached && !s.isRunning);
      if (recent) {
        try {
          const caps = await client.capabilities(d.remoteId, recent.remoteId, recent.cwd);
          options = { ...options, models: caps.models };
        } catch (error) {
          options = { ...options, note: error instanceof Error ? error.message : '读取模型失败' };
        }
      }
    }
    if (optionsLoading.get(id) === request && hub.findDevice(id)?.access === 'ready') {
      if (options.models.length) optionsAt.set(id, Date.now());
      deviceOptionCache.set(id, options);
      emit('deviceOptions', { id, ...options });
    }
    return options;
  }).finally(() => { if (optionsLoading.get(id) === request) optionsLoading.delete(id); });
  optionsLoading.set(id, request);
  return request;
}

export async function permissionsFor(id: string, cwd: string) {
  const d = hub.device(id);
  if (d.access !== 'ready' || d.status !== 'online') throw Error('设备尚未连接');
  const client = clients[d.provider];
  if (client.workspacePermissions) return client.workspacePermissions(d.remoteId, cwd);
  return (await deviceOptions(id)).permissions ?? [];
}

export async function deviceModels(id: string) {
  const device = hub.device(id);
  if (device.access !== 'ready' || device.status !== 'online') throw new Error('设备尚未连接');
  if (device.provider === 'relay' && sourceAgent(device)?.startsWith('kimi')) return desktops.call(device.remoteId,'models');
  if (device.provider === 'kimi' || device.provider === 'kimi-local') return (clients[device.provider] as KimiClient).listModels(device.remoteId);
  return (await deviceOptions(id)).models;
}
async function dispatchServers(source = ''): Promise<MCPServer[]> { return [await platformCall<MCPServer>('dispatchConfig', { source })]; }
async function restoreDispatch() {
  for (const device of new Set<string>([...(preferences.kimiMcp || []), ...(preferences.kimiTaskMcp || [])])) {
    if (!await platformCall('kimiMcp', { device, op: 'load' })) continue;
    if (preferences.kimiMcp?.includes(device)) kimiActive.add(device);
    if (preferences.kimiTaskMcp?.includes(device)) kimiTasks.add(device);
  }
  const saved = Object.entries(preferences.dispatchSessions || {}) as [string, { provider: ProviderID; session: string }][];
  for (const [key, row] of saved) if (!['codex', 'kimi'].includes(row.provider)) clients[row.provider]?.configureDispatch?.(row.session, await dispatchServers(key));
}

// The source only needs to be read. When its host refuses a live connection (another client
// holds the Codex thread), the loaded or cached transcript is enough to brief the new Agent.
async function handoffSource(key: string) {
  const live = pool.get(key);
  // What is already on screen (loaded or restored from cache) is enough; never wait on a host that refuses.
  if (live?.loaded || live?.conversation.turns.length) return live.conversation;
  return pool.ready(open(key), 8000).then(e => e.conversation, async error => {
    const cached = await platformCall<CachedConversation | null>('conversationCacheRead', { key }).catch(() => null);
    if (cached?.conversation?.turns?.length) return cached.conversation;
    throw new Error('读取不到原对话：' + readableError(error));
  });
}
const changedInteraction = (key: string) => { emit('dshInteraction', { key }); desktopHost.syncInteractions(key); };
const remoteTools = new RemoteTools({
  snapshot: () => hub.snapshot(), changed: changedInteraction, uuid: base.uuid,
  submit: (key, args) => aiTool('create_task', args, true, key),
  wait: (key, id) => dispatchJournal.wait(key, id),
});
const taskTools=new TaskTools();
(clients['codex-local'] as CodexClient).onRemoteTool=async(device,thread,args,name)=>{
  if(name!==taskTool.name) throw Error('未知工具');
  return taskTools.submit(JSON.stringify(['codex-local',device,thread]),args as Record<string,string>);
};
remote.codex.onRemoteTool = async (device, thread, args, name) => {
  const key = JSON.stringify(['codex', device, thread]);
  if(name===taskTool.name)return taskTools.submit(key,args as Record<string,string>);
  if (!preferences.dispatchSessions?.[key]?.remoteTools) throw Error('当前线程未注册调度工具');
  return platformCall('mcpBridge', { source: key, args });
};
const kimiCalls = new KimiCalls(key => pool.get(key)?.conversation);
const kimiActive = new Set<string>();
const kimiTasks = new Set<string>();
const settingUpTasks = new Set<string>();
const settingUpDispatch = new Set<string>();
export function kimiTasksReady(id:string) { return kimiTasks.has(id); }
const changing = new Set<string>();
const testing = new Map<string, Promise<void>>();
function verifyKimi(device: string) {
  let check = testing.get(device);
  if (!check) {
    check = kimiSetup(device, 'test').finally(() => testing.delete(device));
    testing.set(device, check);
  }
  return check;
}

async function kimiSetup(deviceId: string, op: 'install' | 'remove' | 'test', tasks=false) {
  const d = hub.device(deviceId);
  if (!['kimi','kimi-local'].includes(d.provider) || d.access !== 'ready' || d.status !== 'online' || d.reconnecting)
    throw Error('请先连接 Kimi 主机');
  if (changing.has(deviceId)) throw Error('正在检查这台设备');
  changing.add(deviceId);
  if(tasks)settingUpTasks.add(deviceId);
  else if(op==='install')settingUpDispatch.add(deviceId);
  try {
    const server = await platformCall('kimiMcp', { device: deviceId, op: op === 'install' ? 'prepare' : 'load' });
    if (!server) throw Error('请先为这台设备启用 MCP');
    if (op !== 'remove') await platformCall('kimiProbe', { device: deviceId });
    const installed = await (clients[d.provider] as KimiClient).checkMcp(d.remoteId, server, op, async () => {
      if (!await platformCall('kimiDetected', { device: deviceId })) throw Error('这台 Mac 没有收到 Kimi 的 MCP 回调');
    });
    if (op === 'test') {
      if (!installed) throw Error('请在设置里重新启用 Kimi MCP');
      return;
    }
    const ids = new Set<string>(preferences.kimiMcp || []);
    if (op === 'install') {
      if (tasks) kimiTasks.add(deviceId);
      else { ids.add(deviceId); kimiActive.add(deviceId); }
    }
    else {
      ids.delete(deviceId); kimiActive.delete(deviceId); kimiTasks.delete(deviceId);
      for (const row of hub.snapshot().sessions) if (row.deviceId === deviceId) {
        remoteTools.end(row.id); kimiCalls.end(row.id);
      }
      await platformCall('kimiMcp', { device: deviceId, op: 'forget' });
    }
    preferences.kimiMcp = [...ids];
    preferences.kimiTaskMcp = [...kimiTasks];
    await platformCall('preferencesSave', preferences);
    for (const row of hub.snapshot().sessions) if (row.deviceId === deviceId && pool.get(row.id)) changedInteraction(row.id);
  } finally { changing.delete(deviceId); settingUpTasks.delete(deviceId); settingUpDispatch.delete(deviceId); }
}

export async function canLead(key?: string, deviceId?: string, forwarded=false) {
  if (!dispatchEnabled) return false;
  const row = key ? hub.findSession(key) : undefined;
  if (key && !forwarded) {
    const entry = pool.get(key);
    if (!row || !entry?.loaded || entry.status !== '已连接' || entry.capabilities.readOnly) return false;
  }
  const id = row?.deviceId || deviceId;
  const target=id && hub.device(id);
  if(target && target.provider==='relay')
    return !target.browseOnly && target.status==='online' && await desktops.call(target.remoteId,'canLead',{id:row?.remoteId}).catch(()=>false);
  if (!await platformCall('mcpBridge', { source: 'probe' })) return false;
  if (!id) return true; // native DSH
  const device = hub.device(id);
  if (device.access !== 'ready' || device.status !== 'online' || device.reconnecting) return false;
  if (device.provider === 'kimi') {
    if (!kimiActive.has(id)) return false;
    await verifyKimi(id);
    return !row || remote.kimi.hasDispatchTool(device.remoteId, row.remoteId);
  }
  if (row) return !!preferences.dispatchSessions?.[row.id] &&
    (device.remoteId === 'localhost' || (device.provider === 'codex' && preferences.dispatchSessions[row.id].remoteTools === true));
  return (device.remoteId === 'localhost' || device.provider === 'codex') && (await deviceOptions(id)).dispatch;
}

export function wantsDispatch(p: any) {
  return !p.delegated && dispatchEnabled && mentionNames(p.mentionText ?? p.text ?? '').length > 0;
}

async function prepareLead(key: string, text: string, message: string) {
  remoteTools.end(key);
  kimiCalls.end(key);
  if (!dispatchEnabled || !mentionNames(text).length) return;
  if (!await canLead(key)) throw Error('此对话未连接 Agento MCP，不能使用 @Agent。请改用支持调度的对话');
  const row = hub.session(key);
  if (row.provider === 'relay') return;
  if (row.provider === 'kimi') kimiCalls.begin(key, row.deviceId, message);
  remoteTools.begin(key, text);
}

const required = (v: any, label: string, max = 200000) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error('Invalid ' + label); return v; };
// The Kimi MCP request carries no session. A shared Agent never acts as the
// owner, so refuse while one is active on the device; then the caller is the
// one owner conversation working in that directory.
function boardCaller(device: string, cwd: unknown) {
  const recent = Date.now() - 300000;
  const rows = hub.snapshot().sessions.filter(s => s.deviceId === device && (s.isRunning || Date.parse(s.updatedAt) > recent));
  if (rows.some(s => s.delegated && (s.isRunning || Date.parse(s.updatedAt) > recent)))
    throw Error('共享 Agent 正在此设备运行，无法确认调用对话，请稍后再试');
  const dir = typeof cwd === 'string' ? cwd : '';
  const running = rows.filter(s => s.isRunning && (!dir || s.cwd === dir));
  const pick = running.length ? running : rows.filter(s => dir && s.cwd === dir).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 1);
  if (pick.length !== 1) throw Error(pick.length ? '有多个对话正在运行，请传入 cwd' : '未找到调用此工具的对话，请传入 cwd');
  return { id: pick[0].id, deviceId: pick[0].deviceId, cwd: pick[0].cwd, title: pick[0].title };
}
async function aiTool(name: string, a: any, internal = false, source = "", firstSend?: SendOptions, dispatch = false) {
  const snapshot = hub.snapshot();
  switch (name) {
    case 'list_devices': return snapshot.devices.filter(d => d.access === 'ready').map(d => ({ ...d, description: preferences.descriptions?.[d.id] || '', activeTasks: snapshot.sessions.filter(s => s.deviceId === d.id && s.isRunning).length, capabilities: deviceOptionCache.get(d.id) || null }));
    case 'list_projects': {
      const ready = new Set(snapshot.devices.filter(d => d.access === 'ready').map(d => d.id)), seen = new Set<string>();
      return snapshot.sessions.filter(s => ready.has(s.deviceId) && s.cwd.startsWith('/') && (!a.deviceId || s.deviceId === a.deviceId)).filter(s => { const key = JSON.stringify([s.deviceId, s.cwd]); if (seen.has(key)) return false; seen.add(key); return true; }).map(s => ({ deviceId: s.deviceId, cwd: s.cwd })).slice(0, 200);
    }
    case 'list_conversations': return snapshot.sessions.filter(s => (!a.deviceId || s.deviceId === a.deviceId) && (!a.search || (s.title + ' ' + s.cwd).toLowerCase().includes(String(a.search).toLowerCase()))).slice(0, Math.min(100, Math.max(1, Number(a.limit) || 50)));
    case 'read_conversation': case 'get_task': {
      const key = required(a.conversationId || a.taskId, 'conversationId', 1000), entry = await pool.ready(open(key));
      return { conversationId: key, status: entry.status, error: entry.conversation.error, taskStatus: entry.conversation.error ? 'failed' : entry.conversation.interactions.length ? 'needs_attention' : entry.conversation.turns.some(t => t.status === 'running') ? 'running' : 'idle', running: entry.conversation.turns.some(t => t.status === 'running'), needsAttention: entry.conversation.interactions.length > 0, turns: entry.conversation.turns.slice(-12), plan: entry.conversation.plan, goal: entry.conversation.goal, usage: entry.conversation.usage };
    }
    case 'wait_task': return dispatchJournal.wait(source, required(a.taskId, 'taskId', 1000));
    case 'create_task': {
      if (!internal && !preferences.aiAccess?.allowTasks) throw new Error('Task access is disabled');
      const deviceId = required(a.deviceId, 'deviceId', 1000), cwd = required(a.cwd, 'cwd', 4096), prompt = required(a.prompt, 'prompt'), requestKey = required(a.requestKey, 'requestKey', 200);
      if (!cwd.startsWith('/')) throw new Error('cwd must be an absolute path on the target device');
      const model = firstSend?.model ?? (a.model == null ? undefined : required(a.model, 'model', 200));
      const effort = firstSend?.effort ?? (a.effort == null ? undefined : required(a.effort, 'effort', 100));
      if (effort && !model) throw Error('推理强度需要对应的模型');
      const input = { deviceId, cwd, prompt, model, effort, ...(firstSend?.workspaceName && {workspaceName:firstSend.workspaceName,workspaceId:firstSend.workspaceId}), ...(firstSend?.workspaceRoots && {workspaceRoots:firstSend.workspaceRoots}), permission: firstSend?.permission };
      let deduplicator = tasks.get(source); if (!deduplicator) { deduplicator = new TaskDeduplicator(); tasks.set(source, deduplicator); }
      return deduplicator.run(requestKey, input, async () => {
        const previous = dispatchJournal.previous(source, requestKey, input);
        if (previous) {
          if (!previous.taskId || ['unknown', 'submitting', 'failed'].includes(previous.status)) throw new Error('该任务已提交过，结果尚未确认；请查看调度记录，不要重复下发。');
          return { taskId: previous.taskId, conversationId: previous.taskId, deviceId, accepted: true, status: previous.status };
        }
        const d = hub.device(deviceId);
        requireWritable(d);
        const record = { id: base.uuid(), requestKey, source, ...input, delegated:!firstSend, deviceName: d.name, provider: d.provider, reason: typeof a.reason === 'string' ? a.reason.slice(0, 1000) : '', status: 'submitting' as const, createdAt: Date.now(), updatedAt: Date.now() };
        dispatchJournal.add(record); await persistDispatch();
        let created = false;
        try {
          const cloud = clients[d.provider];
          if (cloud instanceof CloudAgent && ((firstSend?.workspaceRoots && !projectOptions(d).multi) || dispatch || (firstSend?.attachments?.length&&!cloud.attachmentCapabilities.files)||(cloud.kind!=='opencode-web'&&firstSend?.permission)))
            throw Error('云端连接目前仅支持文本消息');
          const row = await createConversation({deviceId,cwd,model,dispatch,workspaceName:firstSend?.workspaceName,workspaceId:firstSend?.workspaceId,permission:firstSend?.permission,additionalDirs:firstSend?.workspaceRoots?.slice(1)});
          created = true;
          if (!row.title || row.title === '新对话') hub.upsert(d,{ id:row.remoteId, title:prompt.replace(/\s+/g,' ').slice(0,80),
            cwd, last_prompt:prompt.slice(0,240), updated_at:row.updatedAt });
          dispatchJournal.update(record.id, { taskId: row.id }); await persistDispatch();
          let conversationId = row.id, origin: string | undefined;
          if (firstSend) {
            hub.expectFirstMessage(hub.session(row.id));
            const sent = await command('send', { key: row.id, text: prompt, messageId: record.id, delegated: !dispatch, mentionText: a.mentionText, options: firstSend,
              trackOrigin: internal && a.trackOrigin === true }) as {key?:string;origin?:string} | null;
            origin = sent?.origin;
            conversationId = sent?.key || row.id;
          } else {
            hub.expectFirstMessage(row);
            const sent = await command('send', { key: row.id, text: prompt, messageId: record.id,
              delegated: true, options: { model, effort } }) as {key?:string} | null;
            conversationId = sent?.key || row.id;
          }
          if (conversationId !== row.id) dispatchJournal.update(record.id, { taskId: conversationId });
          if (dispatchJournal.rows.find(r => r.id === record.id)?.status === 'submitting') dispatchJournal.update(record.id, { status: 'accepted' });
          await persistDispatch();
          return { taskId: conversationId, conversationId, deviceId, accepted: true, ...(origin && {origin}) };
        } catch (error) {
          const current = dispatchJournal.rows.find(r => r.id === record.id);
          if (current && !['completed', 'failed', 'stopped'].includes(current.status)) dispatchJournal.update(record.id, { status: 'unknown', error: error instanceof Error ? error.message : String(error) });
          await persistDispatch();
          if (firstSend && d.provider === 'kimi' && /tunnel timeout/i.test(readableError(error))) {
            // Creation carries no prompt. Only a new explicit click may try
            // again. Never repeat a prompt whose acknowledgement was lost.
            if (!created) return { draftError: 'Kimi 隧道超时，首条消息尚未发送。请检查是否已有空会话，或点击发送重试。' };
            throw Error('Kimi 会话已创建，但隧道超时，首条消息状态未确认。请打开该会话核对，避免重复发送。');
          }
          throw error;
        }
      }, async () => {
        if (dispatchJournal.previous(source, requestKey, input)) return;
        const d = hub.device(deviceId);
        if (d.access !== 'ready' || d.status !== 'online' || d.reconnecting) throw Error('设备尚未连接，消息尚未发送');
        if (model) validateModel(await deviceModels(deviceId), model, effort);
      });
    }
    default: throw new Error('Unknown tool');
  }
}
// The mobile facade reuses desktop commands; it cannot reach internal RPC,
// account secrets or arbitrary settings. Creation keeps desktop selection intact.
export const phoneBridge = {
  action: undefined as undefined | ((method: string, input: any) => Promise<any>),
  async refresh(p?:{hidden:string[];hideDelegated:boolean}) {
    if(p?.hidden){
      hiddenRows=new Set(p.hidden);
      hideDelegated=p.hideDelegated;
      if(relayWorkspace.hasReaders())relayWorkspace.snapshot(hub.snapshot());
    }
    desktopHost.index.notify();
    if (this.action && relayWorkspace.hasReaders()) relayWorkspace.broadcast('sidebar', await this.action('sidebar', { action: 'list' }));
  },
};
function mobileWorkspace() {
  return { descriptions: preferences.descriptions || {}, workspaces: preferences.workspaces || [], dispatchTasks: dispatchJournal.rows,
    features: ['workspaceDiff', 'compact', 'review', 'projectFolders', 'projectSets', 'createPermission', 'push', ...(phoneBridge.action ? ['sidebar', 'mobileRewind','kanban','forwarding','sessionOutput','schedules','sessionTools'] : []), 'deviceOptions', 'readState', 'sessionAction', 'createWorkspace', 'create', 'mcpStatus', 'artifact', 'quotas', 'describeDevice'] };
}
async function relayCommand(method: import('@agento/transport/workspace').WorkspaceMethod, p: any) {
  if(method==='forwarding'){
    if(p.action==='remove'){
      if(!desktops.list().some(d=>d.id===p.id))throw Error('此转发已移除');
      if (phoneBridge.action) await phoneBridge.action('desktopDisconnect',{id:p.id});
      else await command('desktopRemove',{deviceId:p.id});
    }
    return desktops.list().map(({id,label,online,provider,agents,write})=>({id,label,online,provider,agents,write}));
  }
  if(method==='sessionTools' && p.action && desktopHost.activity)return desktopHost.activity(p);
  if (method==='sessionTools'||method==='schedules'||method === 'sidebar' || method==='sessionOutput'|| method==='kanban'|| method === 'mobileRewind') {
    if (!phoneBridge.action) throw Error('请更新 DSH 插件');
    const result = await phoneBridge.action(method, p);
    if (method === 'sidebar' && p.action !== 'list') relayWorkspace.broadcast('sidebar', result);
    return result;
  }
  if (method === 'workspace') return mobileWorkspace();
  if (method === 'describeDevice') { await saveSettings({ deviceId: p.deviceId, description: p.description }); return mobileWorkspace(); }
  if (method === 'create') return createConversation(p);
  return command(method, p);
}
async function createConversation(p: any) {
      const d = hub.device(p.deviceId); requireWritable(d);
      const options: CreateOptions = p.model ? { model: required(p.model, 'model', 200) } : {};
      if (p.workspaceName !== undefined) {
        if (!projectOptions(d, deviceOptionCache.get(d.id)).named || !clients[d.provider].namedWorkspaces) throw Error('该 Agent 不支持命名工作区');
        options.workspaceName = workspaceName(p.workspaceName);
        if (p.workspaceId !== undefined) options.workspaceId = required(p.workspaceId,'workspaceId',512);
        p.cwd = workspaceRoots(p.cwd,[])[0];
      }
      if (p.additionalDirs?.length) {
        if (!projectOptions(d, deviceOptionCache.get(d.id)).multi)
          throw Error('该 Agent 不支持多项目工作区');
        options.workspaceRoots = workspaceRoots(p.cwd,p.additionalDirs);
        p.cwd = options.workspaceRoots[0];
      }
      if (p.permission) {
        const permissions = await permissionsFor(d.id, p.cwd);
        if (!permissions.some(item => item.id === p.permission)) throw Error('当前 Agent 不支持所选权限');
        options.permission = p.permission;
      }
      const dispatchScope = p.sharedTool ? 'board:pending:' + base.uuid() : p.dispatch ? 'pending:' + base.uuid() : '';
      if(p.delegated)options.sharedSession=true;
      if(p.sharedTool){
        if(p.dispatch)throw Error('共享任务会话不能同时配置跨设备调度');
        if (d.provider.startsWith('codex') || d.provider==='relay')options.taskTool=taskTool;
        if(d.provider==='claude')options.mcpServers=await dispatchServers(dispatchScope);
      }
      if (p.dispatch && d.provider !== 'kimi') {
        const supported = deviceOptionCache.get(d.id) || await deviceOptions(d.id);
        if (!supported.dispatch) throw Error('此 Agent 不支持原生协作工具');
        if (d.provider === 'codex' || d.provider==='relay') options.remoteTools = true;
        else if (d.remoteId === 'localhost') options.mcpServers = await dispatchServers(dispatchScope);
        else throw Error('远程设备无法使用本机 MCP');
      }
      const client = clients[d.provider];
      const s = await client.createSession(d.remoteId, p.cwd, options);
      const item = hub.upsert(d, s);
      if(p.delegated)emit('delegated',item.id);
      if(p.sharedTool && d.provider==='claude')await platformCall('dispatchBind',{source:dispatchScope,conversation:'board:'+item.id});
      if (options.workspaceRoots && !d.provider.startsWith('kimi')) {
        preferences.projectRoots = {...preferences.projectRoots, [item.id]: options.workspaceRoots};
        await platformCall('preferencesSave', preferences);
      }
      if (p.dispatch && d.provider !== 'kimi' && d.provider!=='relay') {
        if (!options.remoteTools) await platformCall('dispatchBind', { source: dispatchScope, conversation: item.id });
        preferences.dispatchSessions = { ...preferences.dispatchSessions, [item.id]: { provider: d.provider, session: s.id, remoteTools: options.remoteTools } };
        await platformCall('preferencesSave', preferences);
      }
      return item;
}
const compacting = new WeakSet<object>();
const writes = new Set(['send', 'steer', 'answer', 'review', 'compact', 'rollback', 'sessionAction']);
async function command(method: string, p: any, recheck?: () => void) {
  if (writes.has(method)) requireWritable(hub.device(hub.session(p.key).deviceId));
  switch (method) {
    case 'resumeTaskTools': {
      const row=hub.session(p.key), d=hub.device(row.deviceId);
      requireWritable(d);
      if(d.provider==='relay')return desktops.call(d.remoteId,'resumeTaskTools',{id:row.remoteId});
      if(d.provider==='claude')clients.claude.configureDispatch?.(row.remoteId,await dispatchServers('board:'+row.id));
      return true;
    }
    case 'mcpStatus': {
      const row = hub.session(p.key), d = hub.device(row.deviceId), client = clients[d.provider];
      if(row.provider==='relay') return desktops.call(d.remoteId,'mcpStatus',{id:row.remoteId});
      return { supported: !!client.mcpStatus, servers: await client.mcpStatus?.(d.remoteId, row.remoteId) || [], dispatch: dshSettings(row.id).bound };
    }
    case 'deviceModels': return deviceModels(required(p.id, 'deviceId', 1000));
    case 'deviceOptions': return deviceOptions(required(p.id, 'deviceId', 1000), p.refresh === true);
    case 'readState': {
      const row = hub.session(p.key), d = hub.device(row.deviceId), read = p.read !== false;
      if (p.refresh) await hub.loadDevice(d.id);
      const version = row.readVersion ?? 0;
      // Marking unread is a manual reminder on the session, never an
      // acknowledgement of a particular turn. Only reads need a stale fence.
      if (read && p.readVersion !== undefined && p.readVersion !== version) return { synced: false, stale: true };
      if (version !== (hub.findSession(row.id)?.readVersion ?? 0)) return { synced: false, stale: true };
      const acknowledge = read && p.acknowledge === true;
      if (acknowledge && row.manualUnread) return { synced: false, stale: true };
      const online = hub.online(d.id) && d.access === 'ready';
      const client = clients[d.provider];
      if (!online && (d.access === 'ready' || d.offlineCache)
          && (client instanceof CodexClient || client instanceof CodexAccounts))
        client.deferRead(d.remoteId, row.remoteId, read);
      let synced = false;
      if (online && client === desktops && !d.browseOnly && row.forwardedRead) {
        const result = await desktops.markReceipt(d.remoteId, row.remoteId, read, row.forwardedRead, acknowledge);
        if (result?.stale) {
          await hub.loadDevice(d.id);
          return { synced:false, stale:true };
        }
        synced = !!result?.synced;
      } else if (online && client === dsh) synced = await dsh.setRead(d.remoteId, row.remoteId, read, acknowledge);
      else if (online) synced = !!await client.setRead?.(d.remoteId, row.remoteId, read);
      const current = hub.findSession(row.id);
      if (current && !(acknowledge && current.manualUnread) &&
          ((current.readVersion ?? 0) === version || current.unread === !read)) hub.setRead(row.id, read, !read);
      desktopSnapshots.flush();
      return { synced };
    }
    case 'sessionAction': {
      const row = hub.session(p.key), d = hub.device(row.deviceId), client = clients[d.provider], action = p.action as SessionAction;
      const branchProvider = ['codex', 'codex-local', 'kimi', 'kimi-local'].includes(sourceAgent(d) || '');
      if (branchProvider && (d.access !== 'ready' || d.status !== 'online'))
        throw Error('设备离线，恢复连接后才能管理会话');
      // Fork and its optional rename are independent of model discovery.
      // Codex provides both directly. Kimi verifies its actual action schema.
      const direct = branchProvider && (action === 'fork' || action === 'rename');
      if (!client.sessionAction || (!direct && !(deviceOptionCache.get(d.id) || await deviceOptions(d.id)).actions.includes(action)))
        throw new Error('该 Agent 未提供此操作');
      let value = action === 'rename' ? required(p.value, 'title', 200).trim() : p.value;
      if (row.isRunning && action !== 'rename') {
        if (action !== 'fork' || !client.lastCompletedTurn) throw new Error('请先停止当前任务，再管理此会话');
        // Sidebar forks may have no open reader. Do not resume the source or
        // let an in-progress prompt leak into the new conversation.
        value ??= await client.lastCompletedTurn(d.remoteId, row.remoteId);
        if (!value) throw Error('还没有已结束的轮次可以分叉');
      }
      if (action === 'fork') restoreProjects(row.id);
      const result = await client.sessionAction(d.remoteId, row.remoteId, action, value);
      if (action === 'fork') {
        if (!result?.id || result.id === row.remoteId) throw Error('Agent 没有返回独立的新对话');
        const current = hub.findDevice(row.deviceId);
        if (!current || current.access !== 'ready') throw Error('设备状态已改变，请刷新列表查看分叉结果');
        const child = hub.upsert(current, { ...result, cwd: result.cwd || row.cwd, title: result.title || row.title,
          updated_at: result.updated_at || new Date().toISOString() });
        if (client instanceof ClaudeClient && preferences.projectRoots?.[row.id] && row.cwd === child.cwd) {
          preferences.projectRoots[child.id] = preferences.projectRoots[row.id];
          await platformCall('preferencesSave',preferences);
        }
        return child;
      }
      if (action === 'delete' && preferences.projectRoots?.[row.id]) {
        delete preferences.projectRoots[row.id];
        await platformCall('preferencesSave', preferences);
      }
      if (action === 'archive' || action === 'delete') { pool.close(row.id); hub.remove(row.id); void platformCall('conversationCacheRemove', { keys: [row.id] }).catch(() => {}); }
      else if (action === 'rename') {
        hub.setTitle(row.id, value);
        desktopSnapshots.flush();
      }
      else if (result) return hub.upsert(d, result);
      return null;
    }
    case 'createLocalWorkspace': return platformCall('createLocalWorkspace',{path:p.path});
    case 'createWorkspace': {
      const d = hub.device(p.deviceId), path = required(p.path, 'path', 4096).trim();
      if (d.access !== 'ready' || d.status !== 'online' || !path.startsWith('/') || path.includes('\0')) throw new Error('请选择在线设备及有效的绝对路径');
      if (d.remoteId === 'localhost') await platformCall('createLocalWorkspace', { path });
      else { const client = clients[d.provider]; if (!client.createWorkspace) throw new Error('该 Agent 未提供远程工作区创建接口'); await client.createWorkspace(d.remoteId, path); }
      preferences.workspaces = [...(preferences.workspaces || []).filter((w: any) => w.deviceId !== d.id || w.path !== path), { deviceId: d.id, path }].slice(-200);
      await platformCall('preferencesSave', preferences); await settings(); return { path, deviceId: d.id };
    }
    case 'requestStats': return { perMinute: requestMeter.snapshot() };
    case 'connectionDiagnostics': { const rows = connectionDiagnostics.slice(); if (p.clear) connectionDiagnostics.length = 0; return rows; }
    case 'connectionCheck': {
      const deadline = Date.now() + 25000;
      let snapshot = hub.snapshot(), d = snapshot.devices.find(d => d.provider === 'codex' && d.name === 'm1' && d.access === 'ready');
      let s = d && snapshot.sessions.find(s => s.deviceId === d?.id && s.cwd === p.cwd);
      while (!s && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 250)); snapshot = hub.snapshot();
        d = snapshot.devices.find(d => d.provider === 'codex' && d.name === 'm1' && d.access === 'ready');
        s = d && snapshot.sessions.find(s => s.deviceId === d?.id && s.cwd === p.cwd);
      }
      if (!d || !s) throw new Error('目标 Codex 主机或会话尚未返回');
      const entry = await pool.ready(open(s.id), 65000).catch(error => { throw new Error(error.message + '\n' + JSON.stringify(connectionDiagnostics)); });
      await platformCall('conversationCacheWrite', { key: entry.key, value: { conversation: entry.conversation, capabilities: entry.capabilities } });
      return { device: d.name, connected: entry.status === '已连接', turns: entry.conversation.turns.length, running: entry.conversation.turns.some(t => t.status === 'running'), background: background.snapshot(), diagnostics: connectionDiagnostics };
    }
    case 'dispatchSetting':
      dispatchEnabled = p.enabled === true;
      if (!dispatchEnabled) {
        for (const row of hub.snapshot().sessions) {
          remoteTools.end(row.id);
          kimiCalls.end(row.id);
        }
      }
      return null;
    case 'boot':
      dispatchEnabled = p.dispatchEnabled !== false;
      summariesReady = false;
      if (!(activeCodex instanceof CodexAccounts)) {
        activeCodex = new CodexAccounts(codexIO, base);
        activeCodex.onTitle = remote.codex.onTitle;
        activeCodex.onReading = remote.codex.onReading;
        activeCodex.onUsage = remote.codex.onUsage;
        activeCodex.onRemoteTool = remote.codex.onRemoteTool;
        clients.codex = shareConversations(activeCodex);
        const localCodex = clients['codex-local'] as CodexClient;
        localCodex.useOnDemandThreads();
        localCodex.pairedWriter = activeCodex.pairedWriter.bind(activeCodex);
      }
      preferences = await platformCall('preferencesLoad');
      for (const id of ['claude', 'kimi-local', ...nativeCLIIDs] as const) {
        if (preferences.localAgents?.[id]?.enabled == null)
          preferences.localAgents = { ...preferences.localAgents, [id]: { ...preferences.localAgents?.[id], enabled: false } };
      }
      dispatchJournal.restore(preferences.dispatchTasks || []); await settings();
      hub.seedRemoved(platform().store.load('removed-devices'));
      if (!p.localOnly) {
        const cache=await platformCall<Partial<HubSnapshot>>('cacheLoad');
        await desktops.restore().catch(()=>false);
        desktops.seed(cache?.devices||[]);
        hub.seed(cache);
      }
      await hub.restore(p.localOnly ? ['codex-local'] : undefined);
      summariesReady = true;
      await settings();
      if (!p.localOnly) {
        void restoreDispatch().catch(e => emit('fatal', { message: e.message }));
        void relay.restore(!!preferences.relayEnabled).catch(e => emit('relay', { status: e.message, enabled: false, connected: false, server: 'https://agent-connect-api.lixapi.cn', qr: '', expiresAt: 0, devices: [] }));
      }
      warmingEnabled = !p.localOnly;
      void platformCall('conversationCacheTouch', { keys: [] }).catch(() => {});
      void hub.refresh().then(() => {
        desktopSnapshots.flush();
        emit('dshReady',{});
      });
      clearInterval(refreshTimer);
      refreshTimer = setInterval(() => { void hub.refresh(); void platformCall('conversationCacheTouch', { keys: pool.connectedKeys() }).catch(() => {}); }, 60000);
      return { providers };
    case 'resumeConnections':
      if (warmingEnabled) { activeCodex.nudgeConnections(); remote.kimi.nudgeConnections(); activeCodex.wake(); background.reconcile(hub.snapshot().devices); void hub.refresh(); }
      return null;
    case 'relayAutoConnect': await relay.autoConnect(); return null;
    case 'relayConfigure': await relay.configure(typeof p.registrationKey === 'string' ? p.registrationKey : ''); return null;
    case 'desktopUpdate':
      await desktopHost.update(p.deviceId,p.deviceIds,p.writeIds,p.automation,p.rights);return true;
    case 'desktopPair':
      desktopHost.pair(p.deviceIds ?? [p.deviceId],p.write===true,p.writeIds,p.automation,p.rights);return true;
    case 'desktopAdd':
      await desktops.add(p.link);
      await hub.restore(['relay']);void hub.refresh(true);return true;
    case 'desktopRemove':
      clearDeviceOptions('relay');
      await desktops.remove(p.deviceId);
      hub.forgetForwarding(p.deviceId);
      desktopSnapshots.flush();
      await hub.restore(['relay']);
      void hub.refresh(true);
      return true;
    case 'relayPair': relay.pair(); return null;
    case 'agentIngress': agentIngress = p.enabled === true; relay.setIngress(agentIngress); return { hostId: relay.hostId ?? null };
    case 'relayRevoke': await relay.revoke(p.deviceId); return null;
    case 'relayDisable': await relay.disable(); return null;
    case 'cloudProjects': {
      const d = hub.device(p.deviceId), client = clients[d.provider];
      if (d.provider === 'relay' && d.hostName === 'opencode-web') return desktops.call(d.remoteId, 'cloudProjects');
      if (!(client instanceof CloudAgent)) throw Error('不支持该项目列表');
      return client.projects(d.remoteId);
    }
    case 'cloudSave': {
      if (!cloudProviders.includes(p.provider)) throw Error('未知云端 Agent');
      const provider = p.provider as typeof cloudProviders[number];
      const client = clients[provider] as CloudAgent;
      await client.configure(p.disconnect === true ? null : p);
      clearDeviceOptions(provider);
      hub.forget(provider);
      await hub.restore([provider]);
      void hub.refresh(true);
      return null;
    }
    case 'dshRemoteSave':
      await dsh.configure(p.url ? { url: p.url, name: p.name || 'DSH' } : null); hub.forget('deepseek');
      await hub.restore(['deepseek']); void hub.refresh(true); await settings(); return dsh.publicConfig;
    case 'settings': await settings(); return null;
    case 'usageSummary': void usageSummaries(Array.isArray(p.kimiSessions) ? p.kimiSessions : [], Array.isArray(p.localCodexRows) ? p.localCodexRows : []); return null;
    case 'quotas':
      if (p.refresh || p.ifStale) await Promise.all(hub.snapshot().devices.map(d => quotaStore.refresh(d, !!p.refresh)));
      return { rows: quotaStore.snapshot() };
    case 'artifact': {
      const s = hub.session(p.key), d = hub.device(s.deviceId);
      if (d.access !== 'ready' || d.status !== 'online') throw new Error('设备离线或尚未配对，暂时无法读取工件');
      // A relayed local client is local only on the sharing computer.
      const via = artifactRoute(s);
      const api = clients[s.provider];
      if (!via || (via === 'agent' && !api.readFile)) throw new Error('该远程服务未提供项目文件预览');
      const path = artifactPath(s.cwd, p.path, via === 'agent' && s.provider === 'kimi');
      try {
        const value = via === 'agent'
          ? await api.readFile!(d.remoteId, s.remoteId, path, s.cwd)
          : await platformCall('localArtifact', { path, cwd: s.cwd });
        return { ...checkedArtifact(value), path };
      } catch (error) {
        // Kimi serves only the session's directories. A file this computer's
        // Kimi linked in a reply is read here, one exact path at a time.
        if (!kimiDelivery(s, d, path, pool.get(s.id)?.conversation.turns, desktopHost.delivered(s.id, path), hostname())) throw error;
        const value = await platformCall('localArtifact', { path, cwd: '/' + path.split('/')[1] });
        return { ...checkedArtifact(value), path };
      }
    }
    case 'saveSettings': await saveSettings(p); return null;
    case 'copyAIConfig': return platformCall('aiCopyConfig');
    case 'kimiSetup': return kimiSetup(p.deviceId, p.op);
    case 'setupTaskTools': {
      const device=hub.device(p.deviceId);
      requireWritable(device);
      if(device.provider==='relay')return desktops.call(device.remoteId,'setupTaskTools');
      if(device.provider.startsWith('kimi')){
        if(p.verifyOnly && !kimiTasks.has(device.id))throw Error('请先在共享主机启用任务工具，或授予管理权限');
        return kimiSetup(device.id,p.verifyOnly?'test':'install',true);
      }
      throw Error('设备不支持自动注册任务工具');
    }
    case 'finishTaskTool': {
      const row=hub.session(p.key), d=hub.device(row.deviceId);
      requireWritable(d);
      if(d.provider==='relay')return desktops.call(d.remoteId,'finishTaskTool',{id:row.remoteId,messageId:p.messageId});
      if(sourceAgent(d)?.startsWith('opencode')){
        const turn=pool.get(row.id)?.conversation.turns.at(-1);
        const op=structuredTask(turn,p.messageId);
        if(op) {
          try { taskTools.submit(row.id,op,p.sharedPeer??''); }
          catch(error){ taskTools.finish(row.id,p.messageId,p.sharedPeer); throw error; }
        }
      }
      return taskTools.finish(row.id,p.messageId,p.sharedPeer);
    }
    case 'dispatchTools': {
      if(typeof p.source==='string' && p.source.startsWith('board:'))return {tools:[taskTool]};
      if(typeof p.source==='string' && p.source.startsWith('kimi:')){
        const id=p.source.slice(5);
        const tasks=kimiTasks.has(id)||settingUpTasks.has(id);
        const dispatch=kimiActive.has(id)||settingUpDispatch.has(id);
        const board=phoneBridge.action?await phoneBridge.action('boardTools',{}).catch(()=>[]):[];
        return {tools:[...(dispatch?[remoteTool]:[]),...(tasks?[taskTool]:[]),...board]};
      }
      return {tools:[remoteTool]};
    }
    case 'aiTools':
    case 'aiTool': {
      const allowed = ()=>preferences.aiAccess?.enabled===true && preferences.aiAccess.allowConfig===true && !!phoneBridge.action;
      if(method==='aiTools')return {tools:allowed()?[...agentTools,...await phoneBridge.action!('mcpTools',{})]:agentTools};
      if(p.name!=='agento_config' && p.name!=='toagent_config')return aiTool(p.name,p.arguments||{},false,'');
      const check=()=>{if(!allowed())throw Error('未授予外部 MCP 管理权限');};
      check();
      return phoneBridge.action!('mcpConfig',{name:p.name,arguments:p.arguments??{},check});
    }
    // In-process model orchestration does not enable or expand external MCP access.
    case 'dispatchTool': {
      if(p.name==='toagent_board'){
        if(typeof p.source!=='string'||!p.source.startsWith('kimi:')||!phoneBridge.action)throw Error('仅限本机 Kimi 对话');
        return phoneBridge.action('boardTool',{args:p.arguments??{},row:boardCaller(p.source.slice(5),p.arguments?.cwd)});
      }
      if(p.name===taskTool.name && typeof p.source==='string'){
        if(p.source.startsWith('kimi:')&&!kimiTasks.has(p.source.slice(5)))throw Error('未启用任务工具');
        const key=p.source.startsWith('kimi:') ? await kimiCalls.claim(p.source.slice(5),p.arguments,5000,'mcp__agent-connect__'+taskTool.name)
          : p.source.startsWith('board:')?p.source.slice(6):'';
        if(!key)throw Error('仅限飞书共享会话');
        return taskTools.submit(key,p.arguments);
      }
      if (!dispatchEnabled) throw Error('远程 Agent 调度已关闭');
      if (p.name !== remoteTool.name || !p.source || !p.arguments || typeof p.arguments !== 'object')
        throw Error('不支持的调度操作');
      // This scope is minted in-process after DSH approved this exact job.
      if (typeof p.source === 'object') {
        if (!p.source.approved || p.arguments.action !== 'create_task') throw Error('无效的调度授权');
        return aiTool('create_task', p.arguments, true, p.source.approved);
      }
      if(p.source.startsWith('kimi:')&&!kimiActive.has(p.source.slice(5)))throw Error('未启用调度');
      const key = p.source.startsWith('kimi:') ? await kimiCalls.claim(p.source.slice(5), p.arguments) : p.source;
      const d = hub.device(hub.session(key).deviceId);
      if (d.access !== 'ready' || d.status !== 'online' || d.reconnecting) throw Error('主 Agent 未连接');
      return remoteTools.call(key, p.arguments);
    }
    case 'refresh': await settings(); rearm(); void hub.refresh(true); return null;
    case 'more': await hub.loadMore(p.devices); return null;
    case 'retryDevice': { const d = hub.snapshot().devices.find(x => x.id === p.id); if (d) rearm(d.provider, d.remoteId); await hub.loadDevice(p.id); return null; }
    case 'handoffPreview': {
      const from = hub.session(required(p.key, 'key', 1000)), c = await handoffSource(from.id);
      const source = { title: from.title, agent: hub.device(from.deviceId).name, device: hub.device(from.deviceId).name, cwd: from.cwd, conversationId: from.id };
      return { turns: c.turns.filter(t => t.items.some(i => i.type === 'user_message')).length, summary: handoffPrompt('summary', source, c).length, full: handoffPrompt('full', source, c).length };
    }
    case 'handoff': {
      // Continue a conversation with another Agent: a new session in the same project, briefed with the old one.
      const from = hub.session(required(p.key, 'key', 1000)), target = hub.device(required(p.deviceId, 'deviceId', 1000));
      if (target.id === from.deviceId) throw new Error('已经是这个 Agent');
      const sourceConversation = await handoffSource(from.id);
      if (sourceConversation.turns.some(t => t.status === 'running') || sourceConversation.interactions.length) throw new Error('请等当前回复结束、处理完待确认事项后再切换');
      const mode: HandoffMode = p.mode === 'full' ? 'full' : 'summary';
      const item = await createConversation({ deviceId: target.id, cwd: from.cwd, model: p.model });
      const brief = handoffPrompt(mode, { title: from.title, agent: hub.device(from.deviceId).name, device: hub.device(from.deviceId).name, cwd: from.cwd, conversationId: from.id }, sourceConversation, typeof p.text === 'string' ? p.text : '');
      preferences.handoffs = { ...preferences.handoffs, [item.id]: { from: from.id, mode, at: Date.now() } }; await platformCall('preferencesSave', preferences);
      const sent = await command('send', { key: item.id, messageId: base.uuid(), text: brief, delegated: true }) as {key?:string} | null;
      const key = sent?.key || item.id;
      if (key !== item.id) {
        preferences.handoffs = { ...preferences.handoffs, [key]: preferences.handoffs[item.id] };
        delete preferences.handoffs[item.id];
        await platformCall('preferencesSave', preferences);
      }
      { const row = hub.snapshot().sessions.find(r => r.id === key); if (row && row.title === '新对话') hub.upsert(target, { id: row.remoteId, title: '接手：' + from.title, cwd: row.cwd, updated_at: new Date().toISOString(), last_prompt: typeof p.text === 'string' ? p.text : '' } as any); }
      return { key };
    }
    case 'forkTo': {
      // The transcript is not a task and must not be copied to the dispatch
      // journal, phone task list, MCP routing or the user's source session.
      const d = hub.device(required(p.deviceId, 'deviceId', 1000));
      const cwd = required(p.cwd,'cwd',4096), text = required(p.prompt,'prompt');
      if (!cwd.startsWith('/') || d.access !== 'ready' || d.reconnecting || d.status !== 'online')
        throw Error('目标设备或目录已不可用');
      const child = await createConversation({deviceId:d.id,cwd});
      try {
        const sent = await command('send',{ key:child.id, text, messageId:base.uuid(), delegated:true }) as {key?:string} | null;
        return hub.session(sent?.key || child.id);
      } catch (error) {
        throw Error('已创建目标会话，请先检查首条消息是否送达。' + readableError(error));
      } finally { releaseIdleReader(child.id); }
    }
    case 'create': {
      const row=await createConversation(p);
      if(p.forwarded)hub.expectFirstMessage(row);
      return row;
    }
    case 'send': {
      const entry = await pool.ready(open(p.key)), options: SendOptions = {...p.options};
      if (options.attachments?.length && !entry.capabilities.images && !entry.capabilities.files || options.goal || options.plan != null || options.skill || options.swarm != null || options.tower != null || options.mode) await pool.controls(entry);
      if (entry.capabilities.readOnly) throw Error(entry.capabilities.readOnly);
      const roots = preferences.projectRoots?.[p.key];
      if (roots) {
        if (roots[0] !== hub.session(p.key).cwd || (options.workspaceRoots && JSON.stringify(roots) !== JSON.stringify(options.workspaceRoots)))
          throw Error('会话工作区已变化，请重新确认');
        options.workspaceRoots = workspaceRoots(roots[0], roots.slice(1));
      } else if (options.workspaceRoots && !hub.session(p.key).provider.startsWith('kimi')) throw Error('未找到工作区配置');
      if (options.goal && !entry.capabilities.goal || options.plan != null && !entry.capabilities.plan ||
        options.swarm != null && !entry.capabilities.swarm || options.tower != null && !entry.capabilities.tower ||
        options.mode && !entry.capabilities.modes.some(m => m.id === options.mode) || options.skill && !entry.capabilities.skills.some(s => s.name === options.skill!.name)) throw new Error('当前 Agent 不支持所选能力，请刷新会话');
      if (options.permission) {
        const row = hub.session(p.key);
        const permissions = entry.client.workspacePermissions || !entry.capabilities.permissions
          ? await permissionsFor(row.deviceId, entry.cwd) : entry.capabilities.permissions;
        if (!permissions.some(v => v.id === options.permission)) throw Error('当前 Agent 不支持所选权限');
      }
      checkAttachments(hub.session(p.key), entry.capabilities, options.attachments);
      const text = p.text;
      dispatchJournal.cancelWaits(p.key);
      if (!p.delegated) await prepareLead(p.key, p.mentionText ?? text ?? '', p.messageId);
      const submittedAt = p.submittedAt ?? Date.now();
      if(entry.client===desktops) options.lead=wantsDispatch(p);
      recheck?.();
      if(entry.client instanceof KimiClient && kimiTasks.has(hub.session(p.key).deviceId) && !p.sharedRights)
        Object.assign(options,{disabledTools:['mcp__agent-connect__'+taskTool.name]});
      if(p.sharedRights){
        if(!p.delegated || !text?.startsWith('[Agento '+p.messageId+']'))throw Error('无效的共享任务消息');
        const row=hub.session(p.key);
        if(entry.client instanceof KimiClient){
          if(!kimiTasks.has(row.deviceId))throw Error('请保存共享设置以启用任务工具');
          kimiCalls.begin(p.key,row.deviceId,p.messageId);
        }
        if(sourceAgent(row)?.startsWith('opencode') && row.provider!=='relay')Object.assign(options,{taskFormat:openCodeTaskFormat});
        taskTools.begin(p.key,p.messageId,p.sharedPeer??'',p.sharedRights);
      }
      const result = await entry.client.send(entry.device, entry.session, text, p.messageId, options)
        .catch(error => { remoteTools.end(p.key); kimiCalls.end(p.key); throw error; }) as any;
      hub.userSent(p.key, submittedAt);
      if (result?.session?.id && result.session.id !== entry.session) {
        const row = hub.session(p.key), device = hub.device(row.deviceId);
        pool.close(p.key); hub.remove(p.key);
        const created = hub.upsert(device, result.session);
        return { key: created.id };
      }
      hub.acceptedMessage(p.key,text);
      if (p.trackOrigin && (result?.turn?.id || result?.prompt_id))
        return {origin:result.turn?.id || result.prompt_id};
      return null;
    }
    case 'stop': {
      remoteTools.end(p.key); kimiCalls.end(p.key); dispatchJournal.cancelWaits(p.key);
      const e = open(p.key);
      if (e.loaded && e.conversation.turns.length) saveTranscript(e.key, e);
      await e.client.abort(e.device, e.session);
      return null;
    }
    case 'steer': {
      const e = await pool.ready(open(p.key)); if (!e.client.steer) throw new Error('该 Agent 不支持运行中追加指令');
      if (e.capabilities.readOnly) throw Error(e.capabilities.readOnly);
      if (e.client !== desktops && !e.conversation.turns.some(t => t.status === 'running'))
        throw Object.assign(Error('当前一轮已经结束'), { code: 'turn-inactive' });
      checkAttachments(hub.session(p.key), e.capabilities, p.options?.attachments, true);
      const submittedAt = p.submittedAt ?? Date.now();
      dispatchJournal.cancelWaits(p.key);
      if (!p.delegated) await prepareLead(p.key, p.mentionText ?? p.text ?? '', p.messageId);
      try {
        const options = e.client === desktops
          ? { ...p.options, lead: wantsDispatch(p) }
          : p.options;
        recheck?.();
        await e.client.steer(e.device, e.session, p.options?.attachments?.length && !p.text ? '' : required(p.text, 'text'), required(p.messageId, 'messageId', 200), options);
      } catch (error) { remoteTools.end(p.key); kimiCalls.end(p.key); throw error; }
      hub.userSent(p.key, submittedAt); return null;
    }
    case 'review': {
      const e = await pool.ready(open(p.key));
      if (e.capabilities.readOnly) throw Error(e.capabilities.readOnly);
      if (!e.client.review) throw new Error('该 Agent 不支持代码审查');
      const t = p.target || {}, target: ReviewTarget = t.type === 'baseBranch' ? { type: 'baseBranch', branch: required(t.branch, 'branch', 300) } : t.type === 'commit' ? { type: 'commit', sha: required(t.sha, 'sha', 80), ...(t.title ? { title: String(t.title).slice(0, 200) } : {}) } : t.type === 'custom' ? { type: 'custom', instructions: required(t.instructions, 'instructions', 20000) } : { type: 'uncommittedChanges' };
      return e.client.review(e.device, e.session, target, !!p.detached);
    }
    case 'rollback': {
      const key = required(p.key, 'key', 1000);
      const entry = open(key);
      if (p.fromDesktop) await pool.ready(entry);
      const { client, device, session, conversation } = entry;
      if (!entry.loaded || entry.status !== '已连接' || entry.capabilities.readOnly) throw Error('请等待会话连接完成');
      if (!client.revert || !canRewind(client, device, session, entry.capabilities))
        throw Error('当前会话不支持撤回');
      if (conversation.turns.at(-1)?.turn_id !== p.tail) throw Error('对话已变化，请重新选择撤回位置');
      if (conversation.turns.some(t => t.status === 'running') || conversation.interactions.length || dshPending(key).length)
        throw Error('请先停止当前任务并处理待确认的问题');
      const unlock = relayWorkspace.beginRewind(key);
      try {
        await client.revert(device, session, required(p.turn, 'turn', 1000), required(p.tail, 'tail', 1000));
        clearTimeout(cacheWrites.get(key));
        cacheWrites.delete(key);
        pool.close(key);
        workspaceDiffs.delete(key);
        // Remote history has committed. A cache or reconnect failure must never
        // turn a successful edit into a second destructive request.
        let warning = '';
        try { await platformCall('conversationCacheRemove', { keys: [key] }); }
        catch { warning = '已撤回，但本机缓存清理失败，请联网重新打开会话'; }
        try { relayWorkspace.reloadAfterRewind(key); }
        catch { warning ||= '已撤回，请在手机上重新打开会话'; }
        return { warning };
      } finally { unlock(); }
    }
    case 'compact': {
      const e = await pool.ready(open(p.key));
      if (e.capabilities.readOnly) throw Error(e.capabilities.readOnly);
      if (!e.capabilities.compact && e.client.controls) await pool.controls(e);
      if (!e.client.compact || !e.capabilities.compact || e.capabilities.readOnly) throw new Error('该 Agent 不支持压缩上下文');
      if (e.conversation.compacting || compacting.has(e)) throw Error('正在压缩上下文');
      if (p.afterTurn && (e.conversation.turns.at(-1)?.turn_id !== p.afterTurn ||
          e.conversation.turns.at(-1)?.outcome !== 'completed' || e.conversation.interactions.length ||
          e.conversation.turns.some(t => t.status === 'running'))) throw Error('对话状态已变化');
      compacting.add(e);
      try {
        const result = await e.client.compact(e.device, e.session, typeof p.instruction === 'string' ? p.instruction.slice(0, 4000) : undefined);
        const ack = result as { accepted_as?: string; queued?: boolean } | undefined;
        return { queued: ack?.accepted_as === 'queue' || ack?.queued === true };
      } finally { compacting.delete(e); }
    }
    case 'workspaceDiff': {
      const s = hub.session(p.key), d = hub.device(s.deviceId), client = clients[s.provider];
      if (d.access !== 'ready' || d.status !== 'online') throw new Error('设备离线或尚未配对');
      if (!s.cwd.startsWith('/')) throw new Error('该对话没有项目目录');
      const cached = workspaceDiffs.get(s.id); if (!p.forge && cached && !p.refresh && cached.until > Date.now()) return cached.value;
      if (!client.workspaceDiff) throw new Error('该 Agent 不提供工作区改动');
      const value = await client.workspaceDiff(d.remoteId, s.cwd, s.remoteId, p.forge === true);
      workspaceDiffs.set(s.id, { value, until: Date.now() + 120000 }); return value;
    }
    case 'answer': {
      if (p.interaction?.startsWith('remote-task:') && hub.session(p.key).provider!=='relay') {
        if (p.delegated) throw Error('不允许转发此调度审批');
        remoteTools.answer(p.key, p.interaction, p.body?.decision === 'approved');
        return null;
      }
      const e = await pool.ready(open(p.key)), row = hub.session(p.key);
      if (e.capabilities.readOnly) throw Error(e.capabilities.readOnly);
      const pending = e.conversation.interactions.find(i => i.interaction_id === p.interaction);
      if (!pending) throw Error('问题或审批已失效，请刷新会话');
      const body = checkedAnswer(row.sourceProvider || row.provider, pending, p.body, p.expected);
      recheck?.();
      const submit = () => e.client.answer(e.device, e.session, p.interaction, body, approvalIdentity(pending.request || {}));
      if (p.delegated) await interactionState.submit(p.key, p.interaction, false, submit);
      else await submit();
      return null;
    }
    case 'older': {
      const e = open(p.key), c = e.conversation; if (!c.turns.length || !c.agentId) return null;
      const page = await e.client.older(e.device, e.session, c.agentId, c.turns[0].ordinal);
      e.conversation = { ...e.conversation, hasMore: page.has_more, turns: [...new Map([...page.turns, ...e.conversation.turns].map(t => [t.turn_id, t])).values()].sort((a, b) => a.ordinal - b.ordinal) }; cacheConversation(e); return null;
    }
    case 'removedDevices': return hub.removedDevices();
    case 'removeDevice':
      hub.removeDevice(p.deviceId, rows => platform().store.write('removed-devices', rows));
      desktopSnapshots.flush();
      return null;
    case 'restoreDevice': {
      hub.restoreDevice(p.deviceId, rows => platform().store.write('removed-devices', rows));
      // Return the refreshed list when available, without waiting on an unrelated slow account.
      let timer;
      try {
        await Promise.race([hub.refresh(true), new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
      } finally {
        clearTimeout(timer);
        desktopSnapshots.flush();
      }
      return null;
    }
    case 'codexAccounts': {
      if (!(activeCodex instanceof CodexAccounts)) throw Error('当前未启用多账号');
      await activeCodex.restore();
      return activeCodex.list();
    }
    case 'login': return login(loginProvider(p.provider), p.accountId);
    case 'cancelLogin': loginGeneration++; loginFlows.clear(); await platformCall('cancelAuthorization'); return null;
    case 'desktopLogin': await activeCodex.useDesktopLogin(); rearm('codex'); await hub.restore(['codex']); void hub.refresh(true); return null;
    case 'verify': await activeCodex.authorizeDevice(p.accountId); rearm('codex'); await hub.restore(['codex']); void hub.refresh(true); return null;
    case 'pair': try { return await activeCodex.pair(p.code, p.environmentId || undefined, p.accountId); } finally { rearm('codex'); await hub.refresh(true); }
    case 'logout': {
      const provider = loginProvider(p.provider);
      loginGeneration++; const keys = hub.snapshot().sessions.filter(s => s.provider === provider).map(s => s.id);
      for (const key of keys) { remoteTools.end(key); kimiCalls.end(key); dispatchJournal.cancelWaits(key); }
      await remote[provider].logout();
      clearDeviceOptions(provider);
      hub.forget(provider);
      await platformCall('conversationCacheRemove', { keys }).catch(() => {});
      emit('usageSources', { provider, replace: true, sources: [] }); return null;
    }
    case 'shutdown': clearTimeout(pushTimer); if (pendingSummary) { clearTimeout(cacheTimer); cacheTimer = undefined; await platformCall('cacheSave', hub.cacheIndex(pendingSummary)).catch(() => {}); pendingSummary = undefined; }
      for (const key of [...cacheWrites.keys()]) { const e = pool.get(key); if (e?.loaded) await platformCall('conversationCacheWrite', { key, value: { conversation: e.conversation, capabilities: e.capabilities } }).catch(() => {}); }
      await persistDispatch().catch(e => emit('fatal',{message:e.message})); warmingEnabled = false; background.closeAll(); relay.shutdown(); desktops.suspend(); clients['kimi-local'].suspend?.(); clearInterval(refreshTimer); for (const timer of cacheWrites.values()) clearTimeout(timer); cacheWrites.clear(); pool.closeAll();
      {
        // Bound the wait for thread release if a remote host is unreachable.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all([activeCodex.releaseIdleThreads(), (clients['codex-local'] as CodexClient).releaseIdleThreads()]),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); }),
        ]);
        clearTimeout(timer);
      }
      for (const client of Object.values(clients)) client.suspend?.();
      return null;
    default: throw new Error('不支持的操作');
  }
}
/** Host errors that only make sense to protocol authors, phrased for the person using the app. */
export function readableError(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败';
  if (/thread \S+ already has an active writer/i.test(message)) return '这个 Codex 对话正在另一个 Codex 窗口中打开，这里只能查看。请先在那边关闭它。';
  if (/session \S+ is archived/i.test(message)) return '这个 Codex 对话已归档，取消归档后才能继续';
  return message;
}
// Read only the desktop fields used by owner-only DSH routes. In particular
// never include saved environment values, API keys or the dispatch journal in settings.
export function dshSettings(key?: string) {
  const row = key && hub.findSession(key);
  const kimi = key ? [] : hub.snapshot().devices.filter(d => d.provider === 'kimi' && d.access === 'ready')
    .map(d => ({ id: d.id, name: d.name, enabled: !!preferences.kimiMcp?.includes(d.id), online: d.status === 'online' && !d.reconnecting }));
  return { kimi, bound: !!(row && (row.provider === 'kimi' ? kimiActive.has(row.deviceId) : preferences.dispatchSessions?.[key!])), tasksAllowed: !!preferences.aiAccess?.allowTasks };
}
export function dshTasks() { return dispatchJournal.rows; }
export function dshWait(source: string, keys: string[]) {
  return Promise.all(dispatchJournal.rows.filter(r => r.source === source && keys.includes(r.requestKey) && r.taskId)
    .map(async r => ({ key: r.requestKey, ...await dispatchJournal.wait(source, r.taskId!, 60000) })));
}
export function dshPending(key: string) { return remoteTools.pending(key); }
export { hub, clients, pool, open, command, aiTool };

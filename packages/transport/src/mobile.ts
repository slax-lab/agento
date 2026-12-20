import type { AgentCapabilities } from '@agento/core/agent';
import type { DispatchRecord } from '@agento/core/dispatch-journal';
import type { Conversation } from '@agento/core/kimi';
import type { HubSnapshot } from '@agento/core/hub';
import type { DeviceQuota } from '@agento/core/quota';
import { RecentChats } from './preview';
import { RelayTransport, relayServer, type MobileCredentials, type RelaySocket } from './protocol';
import { applyChatPatch, applySnapshotPatch, type ChatPatch, type SnapshotPatch } from './sync';

const emptyConversation = (): Conversation => ({ turns: [], interactions: [], hasMore: false });
const emptySnapshot = (): HubSnapshot => ({ accounts: [], devices: [], sessions: [], hasMore: false, refreshing: false });
export type MobileWorkspace = { descriptions: Record<string, string>; workspaces: { deviceId: string; path: string }[]; dispatchTasks: DispatchRecord[]; features: string[] };
const emptyWorkspace = (): MobileWorkspace => ({ descriptions: {}, workspaces: [], dispatchTasks: [], features: [] });
export type Sidebar = { pins: string[]; folders: { id: string; name: string; pinned: boolean; members: string[] }[] };
export type MobileState = { sidebar?: Sidebar; listReady: boolean; workspace: MobileWorkspace; capabilities: AgentCapabilities | null; status: string; connected: boolean; online: boolean; snapshot: HubSnapshot; key: string; chatStatus: string; conversation: Conversation; error: string; quotas: DeviceQuota[] };
export const initialMobileState = (): MobileState => ({ listReady: false, workspace: emptyWorkspace(), capabilities: null, status: '正在连接', connected: false, online: false, snapshot: emptySnapshot(), key: '', chatStatus: '', conversation: emptyConversation(), error: '', quotas: [] });
type Listener = () => void;

// Keep the displayed conversation separate from the incoming patch base.
// A Mac may start a subscription with an empty reset before history arrives.
export class RelayMobile {
  private transport: RelayTransport;
  private state = initialMobileState();
  private sidebarRevision = 0;
  private workspaceRevision = 0;
  private snapshotRevision = 0;
  private connectionRevision = 0;
  private selection = 0;
  private chatGeneration = -1;
  private base = emptyConversation();
  private recent = new RecentChats();
  private backgroundTimer?: ReturnType<typeof setTimeout>;
  private pausedAt?: number;
  private resyncing = false;
  private listeners = new Set<Listener>();
  constructor(credentials: MobileCredentials, socket: (url: string) => RelaySocket, private changed: (state: MobileState) => void, unauthorized: () => void, random: () => string) {
    const sync = () => {
      const revision = this.snapshotRevision, connection = ++this.connectionRevision;
      // Older Mac builds do not know `sync`; they answer with an error and keep pushing full snapshots.
      void this.transport.request('sync', { initial: true, thin: true, itemDelta: true }).then((patch: SnapshotPatch | null) => {
        if (connection === this.connectionRevision && revision === this.snapshotRevision && this.state.online && patch) this.snapshot(applySnapshotPatch(this.state.snapshot, patch));
      }, () => this.transport.request('snapshot').then(snapshot => {
        if (connection === this.connectionRevision && revision === this.snapshotRevision && this.state.online) this.snapshot(snapshot);
      })).catch(error => { if (connection === this.connectionRevision && this.state.online) this.publish({ error: error.message }); });
      void this.loadWorkspace(connection).catch(() => {});
      if (this.state.key) void this.select(this.state.key, true).catch(() => {});
    };
    this.transport = new RelayTransport({ phone: { pair: credentials, random }, server: relayServer(), auth: { role: 'mobile', hostId: credentials.hostId, deviceId: credentials.deviceId, token: credentials.token }, socket,
      status: (status, connected) => {
        if (!connected) this.disconnect(status, false);
        else this.publish({ status, connected });
      },
      unauthorized: () => { this.recent.clear(); this.base = emptyConversation(); this.state = initialMobileState(); this.emit(); unauthorized(); },
      message: message => {
        if (message.type === 'ready' || message.type === 'host') {
          if (!message.online) this.disconnect('Mac 已离线', true);
          else if (!this.state.online) { this.publish({ online: true, status: '已连接' }); sync(); }
        }
        // A late event cannot resurrect the last host's state after disconnect.
        if (!this.state.connected || !this.state.online || message.type !== 'event') return;
        const data = message.data;
        if (message.event === 'sidebar') { this.sidebarRevision++; this.publish({ sidebar: data }); }
        if (message.event === 'workspace') this.publish({ workspace: data });
        if (message.event === 'dispatchTasks') this.publish({ workspace: { ...this.state.workspace, dispatchTasks: data.rows } });
        if (message.event === 'quotas') this.publish({ quotas: data.rows || [] });
        if (message.event === 'snapshot') this.snapshot(data);
        if (message.event === 'sessions') this.patchList(data);
        if (message.event === 'chat' || message.event === 'chat.patch') {
          if (!data.key || data.key !== this.state.key || data.selection != null && data.selection !== this.selection) return;
          if (message.event === 'chat') this.showChat(data, data.conversation);
          else this.patchChat(data);
        }
      },
    });
  }
  private async loadWorkspace(connection: number) {
    const current = ++this.workspaceRevision;
    const workspace = await this.transport.request('workspace');
    if (current !== this.workspaceRevision || connection !== this.connectionRevision || !this.state.online) return;
    this.publish({ workspace });
    if (!workspace.features?.includes('sidebar')) {
      this.sidebarRevision++;
      this.publish({ sidebar: undefined });
      return;
    }
    // A delayed disk read is provisional. Only a live push or a newer
    // request can supersede the list returned by the paired Mac.
    const revision = ++this.sidebarRevision;
    const sidebar = await this.request('sidebar', { action: 'list' });
    if (connection === this.connectionRevision && revision === this.sidebarRevision) this.publish({ sidebar });
  }
  hydrate(snapshot: HubSnapshot, chats: [string, Conversation][], sidebar?: Sidebar) {
    const live = this.snapshotRevision || this.state.listReady;
    const allowed = new Set((live ? this.state.snapshot : snapshot).sessions.map(s => s.id));
    for (const [key, c] of chats) {
      if (!allowed.has(key) || this.recent.has(key)) continue;
      if (this.state.key !== key) this.recent.remember(key, c);
      else if (!this.state.capabilities && this.state.chatStatus !== '已连接' && !this.state.conversation.turns.length) {
        this.recent.remember(key, c);
        const conversation = this.recent.take(key);
        if (conversation) this.publish({ conversation });
      }
    }
    if (live) return;
    this.publish({ snapshot, ...(this.sidebarRevision === 0 && { sidebar }), listReady: true });
  }
  get current() { return this.state; }
  subscribe(listener: Listener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit() { this.changed(this.state); for (const l of this.listeners) l(); }
  private publish(values: Partial<MobileState>) { this.state = { ...this.state, ...values }; this.emit(); }
  private resync() {
    if (this.resyncing) return; this.resyncing = true;
    void this.transport.request('sync').then((patch: SnapshotPatch | null) => { if (patch && this.state.online) this.snapshot(applySnapshotPatch(this.state.snapshot, patch)); }, () => {}).finally(() => { this.resyncing = false; });
  }
  private patchList(patch: SnapshotPatch) {
    try { this.snapshot(applySnapshotPatch(this.state.snapshot, patch)); } catch { this.resync(); }
  }
  private showChat(data: { status: string; capabilities?: AgentCapabilities; preview?: boolean }, conversation: Conversation) {
    const loading = data.preview || (data.status !== '已连接' && !conversation.turns.length);
    // Prefer the phone's newer visible tail over a provisional disk read.
    const keep = loading && this.state.conversation.turns.length > 0;
    let next = keep ? this.state.conversation : conversation;
    if (keep && next.error !== conversation.error) next = { ...next, error: conversation.error };
    this.publish({
      conversation: data.status !== '已连接' && next.interactions.length ? { ...next, interactions: [] } : next,
      chatStatus: data.status, capabilities: data.preview ? null : data.capabilities ?? null, error: '',
    });
  }
  private patchChat(data: { generation: number; status: string; capabilities?: AgentCapabilities; patch: ChatPatch | null }) {
    if (data.generation < this.chatGeneration) return;
    if (data.patch && 'reset' in data.patch) this.chatGeneration = data.generation;
    if (data.generation !== this.chatGeneration) return;
    try {
      if (data.patch) this.base = applyChatPatch(this.base, data.patch);
    } catch { this.chatGeneration = -1; this.resync(); return; }
    const reuse = !data.capabilities && data.patch && !('reset' in data.patch);
    this.showChat(reuse ? { ...data, capabilities: this.state.capabilities ?? undefined } : data, this.base);
  }
  private disconnect(status: string, connected: boolean) {
    this.connectionRevision++; this.selection++; this.chatGeneration = -1;
    this.base = emptyConversation();
    const c = this.state.conversation;
    // A short outage is read-only. Never keep a live approval or permission
    // across connections. A revoked pairing goes through unauthorized instead.
    this.publish({ online: false, connected, capabilities: null, conversation: c.interactions.length ? { ...c, interactions: [] } : c,
      chatStatus: status, status, error: '', quotas: [] });
  }
  private snapshot(snapshot: HubSnapshot) {
    this.snapshotRevision++;
    const visible = new Set(snapshot.sessions.map(s => s.id));
    this.recent.prune(visible);
    if (this.state.key && !visible.has(this.state.key)) {
      this.selection++;
      this.base = emptyConversation();
      this.publish({ snapshot, listReady: true, key: '', capabilities: null, conversation: emptyConversation(), chatStatus: '', error: '' });
    } else this.publish({ snapshot, listReady: true });
  }
  start() {
    clearTimeout(this.backgroundTimer);
    // iOS may suspend JavaScript before the grace timer fires.
    if (this.pausedAt != null && (Date.now() - this.pausedAt >= 20000 || !this.state.connected)) this.closeSocket();
    this.pausedAt = undefined;
    this.transport.start();
  }
  pause() {
    clearTimeout(this.backgroundTimer);
    this.pausedAt = Date.now();
    this.backgroundTimer = setTimeout(() => this.closeSocket(), 20000);
  }
  private closeSocket() {
    clearTimeout(this.backgroundTimer); this.pausedAt = undefined;
    this.transport.stop(); this.disconnect('连接已断开', false);
  }
  stop() {
    this.closeSocket(); this.recent.clear(); this.state = initialMobileState(); this.emit();
  }
  async select(key: string, force = false) {
    const same = this.state.key === key;
    if (!force && same && !this.state.error && ['已连接', '正在连接', '正在同步'].includes(this.state.chatStatus)) return;
    const selection = ++this.selection;
    this.base = emptyConversation();
    if (!same) this.recent.remember(this.state.key, this.state.conversation);
    const previous = same ? this.state.conversation : this.recent.take(key);
    const conversation = previous ? { ...previous, interactions: [] } : emptyConversation();
    this.publish({ key, capabilities: null, conversation, error: '', chatStatus: key ? (this.state.online ? '正在连接' : '等待连接') : '' });
    if (!this.state.online || !this.state.connected) return;
    try { await this.request('select', { key, selection }); }
    catch (error) { if (selection === this.selection) this.publish({ error: error instanceof Error ? error.message : '无法打开对话', chatStatus: '暂未连接' }); throw error; }
  }
  reconnect() { this.closeSocket(); this.start(); }
  request(method: string, params: any = {}) {
    if (!this.state.connected || !this.state.online) return Promise.reject(new Error('中转已断开，请等待 Mac 恢复连接'));
    if (method === 'refresh') {
      return Promise.all([this.transport.request(method, params), this.loadWorkspace(this.connectionRevision)]).then(([result]) => result);
    }
    return this.transport.request(method, params);
  }
}

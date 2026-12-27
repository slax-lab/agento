import { codexPlaceholder } from './codex-index';
import { agentProfile, forwardingPeer } from './agent-profiles';
import { interrupted, type Device, type Frame, type ForwardedRead, type Item, type Session } from './kimi';
import { classifyFailure } from './request-governor';

export const cloudProviders = ['opencode-web', 'openclaw', 'hermes-web'] as const;
export const providers = [
  { id: 'codex', name: 'Codex', available: true },
  { id: 'kimi', name: 'Kimi', available: true },
  { id: 'codex-local', name: 'Codex', available: true },
  { id: 'kimi-local', name: 'Kimi Code', available: true },
  { id: 'opencode', name: 'OpenCode', available: true },
  { id: 'hermes-local', name: 'Hermes', available: true },
  { id: 'claude', name: 'Claude Code', available: true },
  { id: 'opencode-web', name: 'OpenCode', available: true },
  { id: 'openclaw', name: 'OpenClaw', available: true },
  { id: 'hermes-web', name: 'Hermes', available: true },
  { id: 'relay', name: 'Agento', available: true },
  { id: 'deepseek', name: 'DeepSeek Harness', available: true },
] as const;
export type ProviderID = typeof providers[number]['id'];
export type HubAdapter = {
  initialTitle?(device:string,session:string):Promise<string|null>;
  inspectPlaceholder?(device: string, id: string): Promise<{ absent?: boolean; title?: string } | undefined>;
  restore(): Promise<boolean>; readonly authorized?: boolean;
  /** Retry a saved identity after a transport error, never start a login. */
  readonly retryRestore?: boolean;
  /** Only the restored login can vouch for a cached remote device. */
  canReadOffline?(device: string): boolean;
  /** A currently subscribed socket, never a persisted or replayed transcript. */
  hasLiveConnection?(device: string): boolean;
  devices(): Promise<{ devices: Device[]; unavailable?: Device[] }>;
  sessions(device: string, cursor?: string): Promise<{ items: Session[]; total?: number; has_more: boolean; next_page_token?: string }>;
  /** Ids the host lists as archived; cached rows with these ids are dropped even when they are past the first page. */
  archived?(device: string): Promise<string[]>;
  archivePage?(device: string, cursor?: string): Promise<{ items: Session[]; has_more: boolean; next_page_token?: string }>;
  unarchive?(device: string, session: string): Promise<Session | void>;
  /** The listing reads files on this Mac, so it stays accurate while the agent itself is off. */
  readonly listsOffline?: boolean;
};
export type HubDevice = { nativeHost?:boolean; fileAccess?:boolean; browseOnly?: boolean; id: string; hostName?: string; provider: ProviderID; remoteId: string; name: string; status: string; access: 'ready' | 'pairing-required' | 'unknown'; offlineCache?: boolean; reconnecting?: boolean; loading: boolean; error?: string; syncedAt?: string };
type RemovedDevice = Pick<HubDevice, 'id' | 'name' | 'provider' | 'remoteId'>;
function remoteDevice(d: RemovedDevice) {
  return d && ['codex', 'kimi', 'deepseek', ...cloudProviders].includes(d.provider) && typeof d.name === 'string' &&
    typeof d.remoteId === 'string' && !!d.remoteId && d.remoteId !== 'localhost' && d.id === identity(d.provider, d.remoteId);
}
export type HubSession = { delegated?:boolean; layout?:Session["layout"]; forwardedRead?: ForwardedRead; sourceProvider?: string; id: string; remoteId: string; provider: ProviderID; deviceId: string; title: string; preview: string; cwd: string; updatedAt: string; userMessageAt?: string; isRunning: boolean; needsAttention: boolean; pendingKind?: 'question' | 'approval'; cached: boolean; unread?: boolean; manualUnread?: boolean; readVersion?: number; completionId?: string; lastCompletionId?: string; completionFailed?: boolean };
export type HubAccount = { id: ProviderID; connected: boolean; authorized: boolean; error?: string };
export type HubSnapshot = { accounts: HubAccount[]; devices: HubDevice[]; sessions: HubSession[]; hasMore: boolean; refreshing: boolean };
const errorText = (e: unknown) => e instanceof Error ? e.message.replace(/^initialize 超时.*$/, '连接超时，请确认主机在线并已完成配对') : '连接失败，请重试';
const identity = (...parts: string[]) => JSON.stringify(parts);

// Provider adapters own protocols; the hub owns cross-device identity, partial
// results and pagination. Adding an agent does not change the native screens.
/** Titles and previews omit routing context and attachment metadata, even when the provider truncates a tag's contents. */
export function visiblePrompt(text?: string) {
  if (!text) return '';
  // The handoff brief and the dispatch rules can stack, so the last closing tag ends the hidden part.
  let clean = text;
  for (const tag of ['agent_connect_dispatch_context', 'agent_connect_handoff', 'system-reminder', 'agent_connect_media']) {
    const open = clean.indexOf('<' + tag + '>');
    if (open < 0) continue;
    const close = clean.lastIndexOf('</' + tag + '>');
    clean = close > open ? clean.slice(0, open) + clean.slice(close + tag.length + 3) : clean.slice(0, open);
  }
  return clean.trim();
}
// Provider timestamps also advance for tools and replies. Keep those timestamps
// for reconciliation, and a separate, cached ordering key for the sidebar.
export const byUserMessage = (a: HubSession, b: HubSession) =>
  (b.userMessageAt || b.updatedAt).localeCompare(a.userMessageAt || a.updatedAt) || a.id.localeCompare(b.id);
// Only match the opener of a new generated conversation. Continued Kanban
// tasks include a suffix and must leave a user's existing thread visible.
export function delegatedPrompt(text?:string){
  return typeof text==='string' && /^(?:\/[\w.:-]+\s+)?\[(?:Agento [a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|Kanban K-\d+)\](?:\s|$)/i.test(text.trimStart());
}
// Archived metadata must use the same identity without joining the live/mobile pool.
export function sessionMetadata(device: HubDevice, session: Session): HubSession {
  const id = identity(device.provider, device.remoteId, session.id);
  const title = visiblePrompt(session.title), prompt = visiblePrompt(session.last_prompt);
  return { id, ...(session.metadata?.agento_shared || delegatedPrompt(prompt) || delegatedPrompt(title) ? {delegated:true}:{}), remoteId: session.id, deviceId: device.id, provider: device.provider, ...(device.provider === 'relay' && {sourceProvider:device.hostName,layout:session.layout}), title: title || prompt.slice(0, 80) || '新对话', preview: prompt, cwd: session.cwd || session.metadata?.cwd || '', updatedAt: session.updated_at, isRunning: session.activity === 'turn', needsAttention: !!session.pending_interaction && session.pending_interaction !== 'none',
    ...(session.pending_interaction === 'question' || session.pending_interaction === 'approval'
      ? { pendingKind: session.pending_interaction } : {}), cached: false };
}

// Keep the last real turn for deduplication. A reminder after a read may
// come from a list, an idle transition or a previous host version, with no
// new turn id. Do not require that old turn to be in the next history page.
function readingCompletion(row: HubSession | undefined, unread?: boolean, completion?: string) {
  const previous = row?.lastCompletionId ?? row?.completionId;
  if (completion && completion !== previous) return { completionId: completion, lastCompletionId: completion };
  return { completionId: unread && !row?.unread ? undefined : row?.completionId, lastCompletionId: previous };
}

// A repeated host snapshot must preserve any local acknowledgement, even
// on a browse-only pairing where the owner cannot be marked read.
function forwardedState(row: HubSession | undefined, receipt: ForwardedRead) {
  const prior = row?.forwardedRead;
  if (prior && receipt.version === prior.version && receipt.completion === prior.completion &&
      receipt.unread === prior.unread && receipt.manual === prior.manual && receipt.failed === prior.failed) {
    return { forwardedRead: prior, unread: row.unread, manualUnread: row.manualUnread,
      completionId: row.completionId, lastCompletionId: row.lastCompletionId, completionFailed: row.completionFailed };
  }
  return { forwardedRead: receipt, unread: receipt.unread, manualUnread: receipt.unread && receipt.manual || undefined,
    ...readingCompletion(row, receipt.unread, receipt.completion), completionFailed: receipt.unread && receipt.failed || undefined };
}

export class AgentHub {
  private accounts = new Map<ProviderID, HubAccount>();
  private devices = new Map<string, HubDevice>();
  private removed = new Map<string, RemovedDevice>();
  private sessions = new Map<string, HubSession>();
  private cursors = new Map<string, string>();
  private loadingDevices = new Set<string>();
  private catchUp = new Set<string>();
  private failures = new Map<string, { attempts: number; retryAt: number }>();
  private emptyListings = new Set<string>();
  private kimiChecks = new Map<string, { total?: number; next: number }>();
  private scanning = new Map<HubDevice, symbol>();
  // Accounts whose last discovery failed for an unrecoverable reason (expired
  // login, revoked access). Periodic refreshes skip them until a user action.
  private authBlocked = new Map<ProviderID, number>();
  private generations = new Map<ProviderID, number>();
  // A failed inventory request cannot invalidate an active, authorized chat.
  // Never use this fallback for explicit unpairing or an absent account.
  private live(d: HubDevice) {
    return d.status === 'online' && d.access === 'ready' &&
      (d.provider === 'kimi' || d.provider === 'codex') &&
      this.adapters[d.provider]?.hasLiveConnection?.(d.remoteId) === true;
  }
  private refreshing = false;
  private refreshTask?: Promise<void>;
  constructor(private adapters: Partial<Record<ProviderID, HubAdapter>>, private changed: (snapshot: HubSnapshot) => void,
    private enabled: (id: ProviderID) => boolean = () => true) {}
  // Keep exclusions separate from the rotating conversation index. A stale
  // cache or a discovery already in flight must not recreate a removed device.
  seedRemoved(value: unknown) {
    if (Array.isArray(value)) for (const d of value) if (remoteDevice(d)) this.removed.set(d.id, d);
  }
  removedDevices() { return [...this.removed.values()]; }
  removeDevice(id: string, persist: (devices: RemovedDevice[]) => void) {
    const d = this.device(id);
    if (!remoteDevice(d)) throw Error('只能从列表移除直连的远程设备');
    const record = { id, name: d.name, provider: d.provider, remoteId: d.remoteId };
    persist([...this.removedDevices(), record]);
    this.removed.set(id, record);
    this.dropDevice(id);
    this.emit();
  }
  private dropDevice(id: string) {
    this.kimiChecks.delete(id);
    this.devices.delete(id);
    this.cursors.delete(id);
    this.emptyListings.delete(id);
    this.failures.delete(id);
    this.catchUp.delete(id);
    for (const [key, row] of this.sessions) if (row.deviceId === id) this.sessions.delete(key);
  }
  forgetForwarding(peer: string) {
    this.forgetForwardedAgents([...this.devices.values()].filter(d =>
      d.provider === 'relay' && forwardingPeer(d.remoteId) === peer).map(d => d.remoteId));
  }
  forgetForwardedAgents(ids: string[]) {
    // Invalidate in-flight discovery, but leave other computers and watches intact.
    this.generations.set('relay', (this.generations.get('relay') || 0) + 1);
    for (const d of this.devices.values()) {
      if (d.provider === 'relay' && ids.includes(d.remoteId)) this.dropDevice(d.id);
    }
    this.emit();
  }
  restoreDevice(id: string, persist: (devices: RemovedDevice[]) => void) {
    if (!this.removed.has(id)) throw Error('设备已恢复，请刷新列表');
    persist(this.removedDevices().filter(d => d.id !== id));
    this.removed.delete(id);
  }
  accessibleSession(id: string) {
    const row = this.sessions.get(id), device = row && this.devices.get(row.deviceId);
    if (device && (device.access === 'ready' || device.offlineCache) &&
        (row.provider !== 'deepseek' || device.status === 'online' || device.offlineCache)) return row;
  }
  snapshot({ includeMirrors = false } = {}): HubSnapshot {
    const devices = [...this.devices.values()].filter(d => d.provider !== 'deepseek' || d.status === 'online' || d.offlineCache);
    const visible = [...this.sessions.values()].filter(s => this.accessibleSession(s.id));
    // A Codex thread id is a global UUID. When this Mac is also paired as a remote
    // host, the same thread arrives from the relay and from the local app-server;
    // keep the local row while the local Codex is online.
    const local = new Set(visible.filter(s => s.provider === 'codex-local' && this.devices.get(s.deviceId)?.status === 'online').map(s => s.remoteId));
    const sessions = includeMirrors ? visible : visible.filter(s => s.provider !== 'codex' || !local.has(s.remoteId));
    return { accounts: [...this.accounts.values()], devices, sessions: sessions.sort(byUserMessage), hasMore: [...this.cursors.keys()].some(id => this.devices.get(id)?.access === 'ready'), refreshing: this.refreshing || this.loadingDevices.size > 0 };
  }
  private emit() { this.changed(this.snapshot()); }
  // A failed account-store read cannot authorize a session, but must not
  // erase its on-disk index either. Keep this separate from UI/relay snapshots.
  cacheIndex(snapshot: HubSnapshot) {
    const { devices, sessions } = snapshot;
    if (!snapshot.accounts.some(a => a.id === 'codex' && !a.connected && a.error))
      return { devices, sessions: sessions.slice(0, 3000) };
    const pending = new Set(devices.filter(d => d.provider === 'codex' && d.access === 'unknown' && !d.offlineCache).map(d => d.id));
    const saved = [...this.sessions.values()].filter(s => s.cached && s.provider === 'codex' && pending.has(s.deviceId));
    return { devices, sessions: [...sessions, ...saved].sort(byUserMessage).slice(0, 3000) };
  }
  seed(value?: Partial<HubSnapshot>) {
    for (const device of Array.isArray(value?.devices) ? value.devices : []) {
      if (!device || typeof device.id !== 'string' || this.removed.has(device.id) || typeof device.remoteId !== 'string' ||
          !Object.hasOwn(this.adapters, device.provider) || !this.enabled(device.provider) || device.provider === 'deepseek' || (device.provider === 'relay' && (!this.adapters.relay?.canReadOffline?.(device.remoteId) || device.id!==identity('relay',device.remoteId))) || cloudProviders.some(id => id === device.provider)) continue;
      const { reconnecting: _, ...cached } = device;
      this.devices.set(device.id, { ...cached, offlineCache:false, status: 'unknown', access: device.provider === 'codex' ? 'unknown' : 'ready', loading: false, error: undefined });
    }
    for (const session of Array.isArray(value?.sessions) ? value.sessions : []) {
      if (!session || typeof session.id !== 'string' || typeof session.remoteId !== 'string' ||
          !this.enabled(session.provider) || !this.devices.has(session.deviceId) ||
          this.devices.get(session.deviceId)?.provider !== session.provider) continue;
      // A single partial record from an older build must not break sorting
      // or the wire format of the entire native DSH list.
      const updatedAt = typeof session.updatedAt === 'string' ? session.updatedAt : '';
      this.sessions.set(session.id, {
        ...session, updatedAt, cached: true, isRunning: false,
        userMessageAt: typeof session.userMessageAt === 'string' && session.userMessageAt || updatedAt,
        title: typeof session.title === 'string' ? visiblePrompt(session.title) : '',
        preview: typeof session.preview === 'string' ? visiblePrompt(session.preview) : '',
        cwd: typeof session.cwd === 'string' ? session.cwd : '',
      });
    }
    this.emit();
  }
  unblock(provider?: ProviderID) { if (provider) this.authBlocked.delete(provider); else this.authBlocked.clear(); }
  async restore(only?: ProviderID[]) {
    await Promise.all(Object.entries(this.adapters).filter(([key]) => !only || only.includes(key as ProviderID)).map(async ([key, adapter]) => {
      const id = key as ProviderID;
      if (!this.enabled(id)) return;
      const generation = this.generations.get(id);
      try {
        const connected = await adapter.restore();
        if (generation !== this.generations.get(id)) return;
        this.accounts.set(id, { id, connected, authorized: adapter.authorized !== false });
        if (id === 'codex') for (const d of this.devices.values()) {
          if (d.provider !== id || d.access !== 'unknown') continue;
          d.offlineCache = connected && d.id === identity(id, d.remoteId) && !!adapter.canReadOffline?.(d.remoteId);
        }
      }
      catch (e) { if (generation === this.generations.get(id)) this.accounts.set(id, { id, connected: false, authorized: false, error: errorText(e) }); }
      this.emit();
    }));
  }
  refresh(force = false): Promise<void> {
    if (this.refreshTask) return force ? this.refreshTask.then(() => this.refresh(true)) : this.refreshTask;
    this.refreshTask = this.refreshAll(force).finally(() => { this.refreshTask = undefined; });
    return this.refreshTask;
  }
  private async refreshAll(force: boolean) {
    this.refreshing = true; this.emit();
    try {
      // Each account publishes discovery independently. A slow/offline host
      // never holds back the other account's conversations.
      if (force) this.authBlocked.clear();
      await Promise.all([...this.accounts.values()].filter(a => this.enabled(a.id) && !this.authBlocked.has(a.id)).map(async account => {
        const generation = this.generations.get(account.id);
        const adapter = this.adapters[account.id];
        if (!account.connected && account.error && adapter?.retryRestore) {
          await this.restore([account.id]);
          const restored = this.accounts.get(account.id);
          if (!restored || generation !== this.generations.get(account.id)) return;
          account = restored;
        }
        // Local Codex restore probes executable availability, not account
        // credentials. Recheck a cached host even if it was absent at launch.
        const localCodex = account.id === 'codex-local' && this.devices.has(identity(account.id, 'localhost'));
        if (!account.connected && !adapter?.listsOffline && !localCodex) return;
        try {
          const { devices, unavailable } = await this.adapters[account.id]!.devices();
          if (generation !== this.generations.get(account.id)) return;
          account.error = undefined; account.authorized = this.adapters[account.id]!.authorized !== false;
          if (localCodex) account.connected = devices.some(d => d.status === 'online');
          const found = new Set<string>();
          for (const d of devices) {
            const id = identity(account.id, d.device_id);
            if (this.removed.has(id)) continue;
            found.add(id);
            const access = account.id !== 'codex' || d.pairing === 'paired' ? 'ready' : d.pairing === 'unknown' ? 'unknown' : 'pairing-required';
            const prior = this.devices.get(id);
            const hostName = typeof d.host_name === 'string' ? d.host_name.trim() || undefined : undefined;
            const offlineCache = (access === 'unknown' && !!d.checkFailed && (prior?.access === 'ready' || !!prior?.offlineCache))
              || (account.id === 'deepseek' && d.status === 'offline' && prior?.access === 'ready');
            const reconnected = prior?.status !== 'online' && d.status === 'online' && access === 'ready';
            if (reconnected || force) this.kimiChecks.delete(id);
            if (reconnected || (access === 'ready' && account.id === 'codex' && this.failures.get(id)?.retryAt === Infinity))
              this.failures.delete(id);
            if (access !== 'ready' || d.status !== 'online') this.emptyListings.delete(id);
            // A ready socket may have started a catch-up between discovery
            // ticks. Keep its identity valid until access or presence changes.
            if (prior?.access === 'ready' && access === 'ready' && prior.status === 'online' &&
                d.status === 'online' && (this.loadingDevices.has(id) || this.scanning.has(prior))) {
              prior.name = d.alias || '我的 Mac';
              prior.hostName = hostName;
              if (account.id === 'relay') Object.assign(prior,{browseOnly:d.browseOnly,nativeHost:d.nativeHost,fileAccess:d.fileAccess});
              continue;
            }
            this.devices.set(id, { ...prior, id, hostName, ...(account.id === 'relay' && {browseOnly:d.browseOnly,nativeHost:d.nativeHost,fileAccess:d.fileAccess}), remoteId:d.device_id, provider:account.id, name:d.alias || '我的 Mac',
              reconnecting: d.status === 'online' ? prior?.reconnecting : undefined,
              status:d.checkFailed && access === 'unknown' ? 'unknown' : d.status, access, offlineCache, loading:false,
              error:access === 'ready' ? (reconnected ? undefined : prior?.error) : d.pairingError });
            if (access !== 'ready') { this.cursors.delete(id); this.failures.delete(id); }
          }
          const missed = new Set(unavailable?.map(d => identity(account.id, d.device_id)));
          for (const d of this.devices.values()) if (d.provider === account.id && !found.has(d.id)) {
            const unavailable = missed.has(d.id);
            if (unavailable && this.live(d) && this.adapters.codex?.canReadOffline?.(d.remoteId)) continue;
            d.status = unavailable ? 'unknown' : 'offline';
            d.reconnecting = undefined;
            if (account.id === 'deepseek') d.offlineCache = false;
            this.emptyListings.delete(d.id);
            if (account.id === 'codex') {
              // A successful but partial /environments response can omit the
              // host entirely. Only a previously verified host stays readable.
              const verified = d.access === 'ready' || !!d.offlineCache;
              d.offlineCache = verified && (this.adapters.codex?.canReadOffline?.(d.remoteId) ?? true);
              d.access = 'unknown';
              d.loading = false;
              this.cursors.delete(d.id);
              if (d.offlineCache) d.error = missed.has(d.id) ? '设备列表刷新失败，正在重连' : '设备离线，正在等待重连';
            }
          }
          this.emit();
          await this.pool([...found].filter(id => this.devices.get(id)?.access === 'ready' && !this.devices.get(id)?.reconnecting && this.listable(id) && (force || (this.failures.get(id)?.retryAt || 0) < Date.now())), id => this.loadDevice(id));
        } catch (e) {
          if (generation !== this.generations.get(account.id)) return;
          account.error = errorText(e);
          const failure = classifyFailure(e).kind, fatal = failure === 'fatal';
          if (fatal) this.authBlocked.set(account.id, Date.now());
          if (account.id !== 'codex' && failure === 'retry')
            for (const d of this.devices.values()) if (d.provider === account.id && d.access === 'ready' && !this.live(d)) d.status = 'unknown';
          if (account.id === 'codex') for (const d of this.devices.values()) {
            if (d.provider !== account.id || (d.access !== 'ready' && !d.offlineCache)) continue;
            if (!fatal && this.live(d) && this.adapters.codex?.canReadOffline?.(d.remoteId)) continue;
            this.emptyListings.delete(d.id);
            this.cursors.delete(d.id);
            Object.assign(d, { status: 'unknown', access: 'unknown', offlineCache: !fatal, loading: false, error: account.error });
          }
          this.emit();
        }
      }));
    } finally { this.refreshing = false; this.emit(); }
  }
  private async pool(ids: string[], fn: (id: string) => Promise<void>) {
    let at = 0;
    await Promise.all(Array.from({ length: Math.min(3, ids.length) }, async () => { while (at < ids.length) await fn(ids[at++]); }));
  }
  private listable(id: string) { const device = this.devices.get(id); return !!device && (device.status === 'online' || !!this.adapters[device.provider]?.listsOffline); }
  // Discovery says a host is present, not that its RPC channel is ready.
  // A recovered socket must catch up even during a failed list's backoff.
  deviceLink(id: string, connected: boolean) {
    const device = this.devices.get(id);
    if (!device || device.access !== 'ready' || device.status !== 'online' ||
        (device.provider !== 'codex' && device.provider !== 'kimi') || device.reconnecting === !connected) return;
    device.reconnecting = !connected;
    if (connected) this.kimiChecks.delete(id);
    else this.scanning.delete(device);
    this.emit();
    if (connected && this.failures.get(id)?.retryAt !== Infinity) {
      this.failures.delete(id);
      if (this.loadingDevices.has(id)) this.catchUp.add(id);
      else void this.loadDevice(id);
    }
  }
  async loadDevice(id: string, next = false) {
    const device = this.devices.get(id); if (!device || device.access !== 'ready' || !this.listable(id) || this.loadingDevices.has(id)) return;
    const generation = this.generations.get(device.provider);
    const cursor = next ? this.cursors.get(id) : undefined; if (next && !cursor) return;
    if (!this.accounts.get(device.provider)?.authorized) { device.error = '需要完成设备验证与配对'; this.emit(); return; }
    this.loadingDevices.add(id); device.loading = true; device.error = undefined; this.emit();
    try {
      // A rename or read receipt can land while this list request is in flight.
      const versions = new Map([...this.sessions].filter(([,s]) => s.deviceId === id));
      const page = await this.adapters[device.provider]!.sessions(device.remoteId, cursor);
      if (generation !== this.generations.get(device.provider) || this.devices.get(id) !== device || device.access !== 'ready' || !this.listable(id)) return;
      for (const session of page.items) {
        const key = identity(device.provider, device.remoteId, session.id);
        const current = this.sessions.get(key);
        const before = versions.get(key);
        if(device.provider==='relay' && before!==current)continue;
        if(next && current && agentProfile(device).protocol==='codex' && current.updatedAt>=session.updated_at)continue;
        const newer = current && before?.readVersion !== current.readVersion;
        const renamed = current && before && before.title !== current.title;
        // A slow list response must not turn a newer live start into an idle
        // transition (and manufacture an unread completion), or vice versa.
        const live = (device.provider === 'relay' || agentProfile(device).partialActivity) && current && (before?.isRunning !== current.isRunning ||
          before?.needsAttention !== current.needsAttention || before?.pendingKind !== current.pendingKind);
        this.upsert(device, newer || renamed || live ? {
          ...session,
          ...(newer && { unread: current.unread, manualUnread: current.manualUnread, forwardedRead: current.forwardedRead }),
          ...(renamed && { title: current.title }),
          ...(live && { activity: undefined,
            pending_interaction: current.needsAttention ? current.pendingKind || 'pending' : 'none' }),
        } : session, false);
      }
      if (!cursor) {
        const codex = agentProfile(device).protocol === 'codex';
        // A restarting app-server can return one empty thread/list. Wait for
        // a second complete empty list, but always apply explicit archives.
        const empty = codex && !page.items.length && !page.has_more;
        if (device.provider === 'kimi' || device.provider === 'kimi-local') {
          this.checkKimiIndex(device, page, versions);
        } else {
          if (!codex || page.items.length || (empty && this.emptyListings.has(id))) {
            this.prune(device, page.items, !(page.has_more && page.next_page_token), codex && device.provider !== 'relay');
          }
          if (this.adapters[device.provider]?.inspectPlaceholder) this.repairPlaceholders(device, versions);
        }
        if (empty) this.emptyListings.add(id); else if (page.items.length || page.has_more) this.emptyListings.delete(id);
        // Do not hold fresh rows behind a second, potentially slow archive RPC.
        if (this.adapters[device.provider]!.archived) {
          device.syncedAt = new Date().toISOString();
          this.emit();
        }
        const archived = await this.adapters[device.provider]!.archived?.(device.remoteId).catch(() => [] as string[]) || [];
        if (generation !== this.generations.get(device.provider) || this.devices.get(id) !== device || device.access !== 'ready' || !this.listable(id)) return;
        for (const remoteId of archived) { const key = identity(device.provider, device.remoteId, remoteId); if (!this.sessions.get(key)?.isRunning) this.sessions.delete(key); }
      }
      if (page.has_more && page.next_page_token) this.cursors.set(id, page.next_page_token); else this.cursors.delete(id);
      device.syncedAt = new Date().toISOString();
      this.failures.delete(id);
    } catch (e) {
      if (generation === this.generations.get(device.provider) && this.devices.get(id) === device) {
        this.emptyListings.delete(id);
        device.error = errorText(e);
        const attempts = (this.failures.get(id)?.attempts || 0) + 1, fatal = classifyFailure(e).kind === 'fatal';
        this.failures.set(id, { attempts, retryAt: fatal ? Infinity : Date.now() + Math.min(300000, 60000 * 2 ** Math.min(attempts - 1, 3)) });
      }
    }
    finally {
      device.loading = false;
      this.loadingDevices.delete(id);
      const catchUp = this.catchUp.delete(id);
      this.emit();
      if (catchUp && !this.devices.get(id)?.reconnecting && this.failures.get(id)?.retryAt !== Infinity)
        void this.loadDevice(id);
    }
  }
  // A forwarding peer must never treat another device's cursor as its own,
  // or assume the cached subset is a complete inventory while we reconnect.
  listingIncomplete(id: string) {
    const device = this.devices.get(id);
    return !device?.syncedAt || !!device.error || device.loading || this.cursors.has(id);
  }
  async loadMore(deviceIDs?: string[]) { await this.pool([...this.cursors.keys()].filter(id => !deviceIDs || deviceIDs.includes(id)), id => this.loadDevice(id, true)); }
  online(id: string) { return this.devices.get(id)?.status === 'online'; }
  // Real, incoming chat traffic can overtake a stale device list. Do not
  // treat history, caches, or a message from another device as a heartbeat.
  observeLiveMessage(key: string, frame: Frame) {
    const session = this.sessions.get(key);
    if (!session || session.remoteId !== frame.session_id || frame.history_replay) return;
    if (frame.type === 'session.title' && typeof frame.title === 'string' && frame.title.trim()) {
      this.setTitle(key, frame.title.trim().slice(0,200));
      return;
    }
    const d = this.devices.get(session.deviceId);
    if (!d || d.status === 'online' || d.access !== 'ready' || (d.provider !== 'kimi' && d.provider !== 'codex')) return;
    const snapshot = d.provider === 'kimi' && d.status === 'unknown' && frame.type === 'turns';
    if (!snapshot && !['turn.started', 'item.started', 'item.delta', 'item.ended', 'turn.ended'].includes(frame.type)) return;
    if (!this.adapters[d.provider]?.hasLiveConnection?.(d.remoteId)) return;
    this.devices.set(d.id, { ...d, status: 'online', offlineCache: false, error: undefined });
    this.emit();
  }
  findDevice(id: string) { return this.devices.get(id); }
  findSession(id: string) { return this.sessions.get(id); }
  device(id: string) { const value = this.devices.get(id); if (!value) throw new Error('设备不存在，请刷新'); return value; }
  session(id: string) { const value = this.sessions.get(id); if (!value) throw new Error('会话不存在，请刷新'); return value; }
  upsert(device: HubDevice, session: Session, emit = true) {
    if (this.removed.has(device.id)) throw Error('设备已移除');
    const value = sessionMetadata(device, session);
    const id = value.id;
    const previous = this.sessions.get(id);
    if (previous?.delegated)value.delegated=true;
    if (previous && agentProfile(device).protocol === 'codex' && value.title === codexPlaceholder && !value.preview) {
      // An empty start or an old list can arrive after the title notification.
      value.title = previous.title || value.title;
      value.preview = previous.preview;
    }
    // Partial updates (for example, a rename) are not a terminal event.
    if (previous && (device.provider === 'relay' || agentProfile(device).partialActivity) && session.activity == null) {
      value.isRunning = previous.isRunning;
      if (session.pending_interaction == null) {
        value.needsAttention = previous.needsAttention;
        value.pendingKind = previous.pendingKind;
      }
    }
    // Providers without a receipt API can still signal a background completion.
    // A cold list or a replayed transcript alone is never a completion.
    const finished = previous?.isRunning && session.activity != null && !value.isRunning && !value.needsAttention
      && !['interrupted', 'cancelled', 'canceled', 'aborted', 'stopped'].includes(session.activity);
    value.unread = session.unread ?? (finished ? true : previous?.unread);
    value.manualUnread = value.unread ? session.manualUnread ?? previous?.manualUnread : undefined;
    Object.assign(value, readingCompletion(previous, value.unread));
    value.completionFailed = value.unread ? previous?.completionFailed : undefined;
    if (device.provider === 'relay') {
      if(!Object.hasOwn(session,'layout') || JSON.stringify(previous?.layout)===JSON.stringify(session.layout))value.layout=previous?.layout;
      value.forwardedRead = previous?.forwardedRead;
      if (session.forwardedRead) Object.assign(value, forwardedState(previous, session.forwardedRead));
    }
    const changed = previous?.forwardedRead !== value.forwardedRead || (finished && session.unread === undefined && !session.forwardedRead) || value.unread !== previous?.unread
      || value.manualUnread !== previous?.manualUnread;
    value.readVersion = changed ? (previous?.readVersion ?? 0) + 1 : previous?.readVersion;
    const prior = previous?.userMessageAt || previous?.updatedAt;
    // Kimi's unselected device socket sends session.updated, not turn items.
    // A new last_prompt identifies the send. The following idle event can
    // carry a newer updated_at with the same prompt and must not promote it.
    const changedPrompt = agentProfile(device).protocol === 'kimi' && previous && value.preview &&
      value.preview !== previous.preview && (previous.preview || session.activity === 'turn') &&
      Date.parse(value.updatedAt) >= Date.parse(previous.updatedAt);
    const sent = Date.parse(session.user_message_at ?? (changedPrompt ? value.updatedAt : ''));
    value.userMessageAt = Number.isFinite(sent) && (!prior || sent > Date.parse(prior))
      ? new Date(sent).toISOString() : prior || value.updatedAt;
    if (previous && (Object.keys(value) as (keyof HubSession)[]).every(key => value[key] === previous[key])) return previous;
    this.sessions.set(id, value); if (emit) this.emit(); return value;
  }
  // A device and multiple chat readers may receive the same event. Remember
  // identities only, never the text. A reconnect can recover a missed prompt
  // from a dated turn. Never use the receipt time of a reply or replay.
  private seenPrompts = new Set<string>();
  observePrompt(id: string, frame: Frame) {
    if (!this.sessions.has(id) || (frame.agent_id && frame.agent_id !== 'main')) return;
    if (frame.type === 'turns' || frame.type === 'turn.ended') {
      const turns = frame.type === 'turns' ? frame.turns : [frame.turn];
      for (let index = (turns?.length ?? 0) - 1; index >= 0; index--) {
        const t = turns[index];
        if (!t || t.kind === 'system') continue;
        const user = t.items?.findLast((i: Item) => i.type === 'user_message' &&
          (!i.origin || ['user', 'skill', 'plugin_command'].includes(i.origin.kind)));
        if (!user) continue;
        const raw = user.created_at ?? user.started_at ?? t.started_at;
        const at = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
        if (Number.isFinite(at) && at <= Date.now()) this.userSent(id, at);
        return;
      }
      return;
    }
    if (frame.history_replay) return;
    const turn = frame.type === 'turn.started' ? frame.turn : undefined;
    const item: Item | undefined = frame.type === 'item.started' ? frame.item
      : turn?.items?.find((i: Item) => i.type === 'user_message');
    if (item?.type !== 'user_message' || !item.item_id || turn?.kind === 'system' ||
        (item.origin && !['user', 'skill', 'plugin_command'].includes(item.origin.kind))) return;
    const identity = JSON.stringify([id, turn?.turn_id || frame.turn_id, item.item_id]);
    if (this.seenPrompts.has(identity)) return;
    if (this.seenPrompts.size >= 2048) this.seenPrompts.delete(this.seenPrompts.values().next().value!);
    this.seenPrompts.add(identity);
    const time = item.created_at ?? item.started_at ?? turn?.started_at;
    const at = typeof time === 'number' ? (time < 1e12 ? time * 1000 : time) : Date.parse(time);
    this.userSent(id, Number.isFinite(at) ? Math.min(at, Date.now()) : Date.now());
  }
  userSent(id: string, at = Date.now()) {
    const row = this.sessions.get(id);
    if (!row || !Number.isFinite(at) || at <= Date.parse(row.userMessageAt || row.updatedAt)) return;
    this.sessions.set(id, { ...row, userMessageAt: new Date(at).toISOString() });
    this.emit();
  }
  activity(id: string, running: boolean, attention?: boolean, kind?: 'question' | 'approval') {
    const value = this.sessions.get(id); if (!value) return;
    const pendingKind = attention === false ? undefined : kind ?? value.pendingKind;
    if (value.isRunning === running && (attention == null || value.needsAttention === attention) && value.pendingKind === pendingKind) return;
    this.sessions.set(id, { ...value, isRunning: running, needsAttention: attention ?? value.needsAttention, pendingKind });
    this.emit();
  }
  dropArchived(device: HubDevice, rows: HubSession[]) {
    if (this.devices.get(device.id) !== device || device.access !== 'ready') return;
    let changed = false;
    for (const row of rows) {
      const active = this.sessions.get(row.id);
      if (active?.deviceId === device.id && !active.isRunning &&
          (active.cached || active.updatedAt <= row.updatedAt)) {
        this.sessions.delete(row.id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }
  // Session lifecycle events can arrive on several sockets. The payload
  // identifies the affected session, even on a reader watching another fork.
  forwardedIndex(remoteId:string,items:Session[],removed:string[]) {
    const device=this.devices.get(identity('relay',remoteId));
    if(!device||device.status!=='online'||device.access!=='ready')return;
    for(const row of items)if(typeof row.id==='string'&&row.id)this.upsert(device,row,false);
    for(const id of removed)this.sessions.delete(identity('relay',remoteId,id));
    if(this.loadingDevices.has(device.id))this.catchUp.add(device.id);
    this.emit();
  }
  observeSession(deviceId: string, frame: Frame) {
    const device = this.devices.get(deviceId), session = frame.session;
    if (device?.access !== 'ready' || frame.type !== 'session' || typeof session?.id !== 'string' || !session.id) return;
    // Kimi sends updated(archived=true) and archived on each socket. A late
    // copy of the first event must not put the archived row back.
    if (frame.change === 'deleted' || frame.change === 'archived' || session.archived === true)
      this.remove(identity(device.provider, device.remoteId, session.id));
    else this.upsert(device, session);
  }
  remove(id: string) { this.untitled.delete(id); if (this.sessions.delete(id)) this.emit(); }
  // Only an explicit creation can arm a title request. Replaying history or
  // receiving another client's activity must never trigger model work.
  private untitled = new Map<string,string>();
  expectFirstMessage(row: HubSession) {
    if (!this.adapters[row.provider]?.initialTitle) return;
    this.untitled.set(row.id,row.title);
    if (this.untitled.size>256) this.untitled.delete(this.untitled.keys().next().value!);
  }
  acceptedMessage(id:string, text:string) {
    const expected=this.untitled.get(id);
    if(expected===undefined)return;
    this.untitled.delete(id);
    const row=this.sessions.get(id);
    if(!row || row.title!==expected || !visiblePrompt(text))return;
    const device=this.devices.get(row.deviceId);
    if(device?.access!=='ready')return;
    void this.adapters[row.provider]?.initialTitle?.(device.remoteId,row.remoteId).then(title=>{
      if(typeof title==='string' && title.trim() && this.sessions.get(id)?.title===expected)
        this.setTitle(id,title.trim().slice(0,200));
    }).catch(()=>console.warn('[Agento] Native title unavailable for '+row.provider));
  }
  setTitle(id: string, title: string) {
    this.untitled.delete(id);
    const row = this.session(id);
    if (row.title !== title) {
      this.sessions.set(id, { ...row, title });
      this.emit();
    }
  }
  // Pre-fix disk indexes did not record whether thread/started was ephemeral.
  // Use the placeholder only to select candidates, never as proof of deletion.
  private legacyPlaceholder(row: HubSession) {
    return row.cached && row.title === codexPlaceholder && !row.preview &&
      !!this.adapters[row.provider]?.inspectPlaceholder;
  }
  private repairPlaceholders(device: HubDevice, versions: Map<string, HubSession>) {
    if (device.reconnecting || this.scanning.has(device)) return;
    const adapter = this.adapters[device.provider]!;
    const candidates = [...versions.values()].filter(row => this.legacyPlaceholder(row) &&
      !row.needsAttention && !row.isRunning && this.sessions.get(row.id) === row);
    if (!candidates.length) return;
    const scanId = Symbol();
    this.scanning.set(device, scanId);
    const valid = () => this.scanning.get(device) === scanId && this.devices.get(device.id) === device &&
      device.status === 'online' && device.access === 'ready' && !device.reconnecting &&
      this.accounts.get(device.provider)?.authorized;
    const scan = async () => {
      for (const row of candidates) {
        if (!valid()) break;
        const { id } = row;
        if (this.sessions.get(id) !== row) continue;
        const result = await adapter.inspectPlaceholder!(device.remoteId, row.remoteId);
        if (!valid() || this.sessions.get(id) !== row) continue;
        if (result?.absent) this.remove(id);
        else if (result) {
          this.sessions.set(id, { ...row, cached: false, title: result.title || row.title });
          this.emit();
        }
      }
    };
    void scan().catch(() => { /* Retry after the next successful list. */ })
      .finally(() => { if (this.scanning.get(device) === scanId) this.scanning.delete(device); });
  }
  // Validate only rows that predate this request. Additional pages are for ID
  // membership, never for replaying activity, populating the sidebar or moving
  // the user's pagination cursor. First paint and other devices do not wait.
  private checkKimiIndex(device: HubDevice, first: Awaited<ReturnType<HubAdapter['sessions']>>,
      versions: Map<string, HubSession>) {
    const { id, provider, remoteId } = device;
    if (!versions.size || device.reconnecting || this.scanning.has(device)) return;
    const previous = this.kimiChecks.get(id);
    const total = first.total;
    if (first.has_more && previous && previous.total === total && previous.next > Date.now()) return;
    const scanId = Symbol();
    const valid = () => this.scanning.get(device) === scanId && this.devices.get(id) === device && device.access === 'ready' &&
      device.status === 'online' && !device.reconnecting && this.accounts.get(provider)?.authorized;
    const remaining = new Set([...versions.values()].map(row => row.remoteId));
    const scan = async () => {
      const seen = new Set<string>(), cursors = new Set<string>();
      let page = first;
      while (valid()) {
        if (typeof page.has_more !== 'boolean' || (page.total != null && page.total !== total)) return;
        for (const item of page.items) {
          if (!item.id || typeof item.id !== 'string' || seen.has(item.id)) return;
          seen.add(item.id);
          remaining.delete(item.id);
        }
        if (!page.has_more) {
          if (page.next_page_token || (total != null && seen.size !== total)) return;
          // An unexpected empty result can be a transient startup response.
          if (!seen.size && !this.emptyListings.has(id)) { this.emptyListings.add(id); return; }
          this.kimiChecks.set(id, { total, next: Date.now() + 10 * 60_000 });
          const count = this.sessions.size;
          this.prune(device, [], true, false, { remaining, versions });
          if (page !== first && this.sessions.size !== count) this.emit();
          return;
        }
        const token = page.next_page_token;
        if (!token || !page.items.length || cursors.has(token) || cursors.size >= 200) return;
        if (!remaining.size) {
          this.kimiChecks.set(id, { total, next: Date.now() + 10 * 60_000 });
          return;
        }
        cursors.add(token);
        page = await this.adapters[provider]!.sessions(remoteId, token);
      }
    };
    this.scanning.set(device, scanId);
    void scan().catch(() => { /* Keep the index intact and retry on the next refresh. */ })
      .finally(() => { if (this.scanning.get(device) === scanId) this.scanning.delete(device); });
  }

  // A row missing from a complete list has
  // been deleted or archived on the host. For providers whose list is sorted
  // newest-first (local and remote Codex `thread/list` with `sortKey: updated_at`), a row at
  // least as recent as the page's oldest item is gone as well. Running rows and
  // ones created locally in the last minute are kept until the host lists them.
  private prune(device: HubDevice, items: Session[], complete: boolean, newestFirst: boolean,
      check?: { remaining: Set<string>; versions: Map<string, HubSession> }) {
    const listed = new Set(items.map(item => identity(device.provider, device.remoteId, item.id)));
    const oldest = items.reduce((min, item) => { const at = Date.parse(item.updated_at); return Number.isFinite(at) && at < min ? at : min; }, Infinity);
    const fresh = Date.now() - 60000;
    for (const [id, row] of this.sessions) {
      if (row.deviceId !== device.id || listed.has(id) || row.isRunning || this.legacyPlaceholder(row)) continue;
      if (check && (!check.remaining.has(row.remoteId) || check.versions.get(id) !== row || row.needsAttention && !row.cached)) continue;
      const at = Date.parse(row.updatedAt);
      if (Number.isFinite(at) && at > fresh && !row.cached) continue;
      if (complete || (newestFirst && items.length > 0 && Number.isFinite(at) && at >= oldest)) this.sessions.delete(id);
    }
  }
  setRead(id: string, read: boolean, manual = false) {
    const row = this.sessions.get(id);
    if (!row || (row.unread === !read && (!manual || row.manualUnread || read))) return;
    this.sessions.set(id, { ...row, ...readingCompletion(row, !read), unread: !read, manualUnread: !read && manual ? true : undefined,
      completionFailed: read ? undefined : row.completionFailed, readVersion: (row.readVersion ?? 0) + 1 });
    this.emit();
  }
  // A single main turn can reach the device watcher, the desktop and multiple
  // phones. Replaying any of them must never re-light an acknowledged turn.
  observeReading(id: string, frame: Frame) {
    if (frame.history_replay || (frame.agent_id && frame.agent_id !== 'main')) return;
    if (frame.type === 'read_state' && typeof frame.unread === 'boolean') {
      const row = this.sessions.get(id);
      if (row?.provider === 'relay' && frame.forwardedRead) {
        const state = forwardedState(row, frame.forwardedRead);
        if (state.forwardedRead !== row.forwardedRead) {
          this.sessions.set(id, { ...row, ...state, readVersion: (row.readVersion ?? 0) + 1 });
          this.emit();
        }
        return;
      }
      this.setRead(id, !frame.unread);
      return;
    }
    const t = frame.turn;
    if (frame.type !== 'turn.ended' || !t?.turn_id || interrupted(t) || t.kind === 'system') return;
    // Claude uses a per-session synthetic ID for its terminal event.
    const turn = t.turn_id.startsWith('run:') ? t.turn_id + ':' + t.ordinal : t.turn_id;
    const failed = t.status === 'failed' || t.outcome === 'failed';
    const row = this.sessions.get(id);
    if (!row || turn === (row.lastCompletionId ?? row.completionId)) return;
    this.sessions.set(id, { ...row, unread: true, completionId: turn, lastCompletionId: turn,
      completionFailed: failed || undefined, readVersion: (row.readVersion ?? 0) + 1 });
    this.emit();
  }
  forget(provider: ProviderID) {
    this.generations.set(provider, (this.generations.get(provider) || 0) + 1);
    for (const d of this.devices.values()) if (d.provider === provider) { this.devices.delete(d.id); this.kimiChecks.delete(d.id); this.cursors.delete(d.id); this.failures.delete(d.id); this.emptyListings.delete(d.id); }
    for (const s of this.sessions.values()) if (s.provider === provider) this.sessions.delete(s.id);
    this.authBlocked.delete(provider);
    if (this.enabled(provider)) this.accounts.set(provider, { id: provider, connected: false, authorized: false });
    else this.accounts.delete(provider);
    this.emit();
  }
}

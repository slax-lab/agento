import { framing, SealedChannel, secureVersion, validSecret } from './sealed';
import { RelayTransport, errorMessage, pairingLink, relayServer, type RelayDevice, type RelayMessage, type RelaySocket } from './protocol';

// `server` is kept in saved credentials so an identity registered elsewhere is not reused.
// Existing installations stored a single deviceId per paired computer.
import { grantedDevices, type DesktopGrant as Grant } from './desktop-grant';
export { grantedDevices };
type HostCredentials = { pendingRevokes?: string[]; paired?: RelayDevice[]; grants?:Record<string,Grant>; server: string; hostId: string; token: string; enabled: boolean; push?: Record<string, string>; deviceKeys?: Record<string, string> };
export type IngressRequest = { method: string; path: string; query: string; headers: Record<string, string>; body: string };
export type IngressFrame = { type: 'http.head' | 'http.data' | 'http.end'; id: string; status?: number; headers?: Record<string, string>; chunk?: string };
export type Ingress = {
  enabled(): boolean;
  request(request: IngressRequest, write: (frame: Omit<IngressFrame, 'id'>) => void, signal: AbortSignal): Promise<void>;
};
// A relay data frame holds at most 1 MiB of UTF-8. Keep pairs of UTF-16
// surrogates together so JSON serialization cannot corrupt non-BMP text.
function* ingressChunks(text: string) {
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + 256 * 1024, text.length);
    if (end < text.length && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--;
    yield text.slice(i, end);
    i = end;
  }
}

export type RelayHostState = { desktop?: Grant; server: string; enabled: boolean; connected: boolean; status: string; qr: string; expiresAt: number; devices: RelayDevice[] };
export class RelayHost {
  private credentials?: HostCredentials;
  private transport?: RelayTransport;
  private ticketKey?: string;
  private grant?: Grant;
  private pairing?: {grant?:Grant};
  get hostId() { return this.credentials?.hostId; }
  desktopGrant(device: string) { return this.credentials?.grants?.[device]; }
  async unlinkDesktop(peer:string) {
    const device=this.sessions.get(peer)?.device;
    if (!device || !this.scope(peer)) throw Error('未获得电脑配对权限');
    await this.revoke(device);
  }
  scope(peer:string) {
    const device=this.sessions.get(peer)?.device;
    return device ? this.credentials?.grants?.[device] : undefined;
  }
  private sessions = new Map<string, { device: string; channel: SealedChannel; ready: boolean; multipart?: boolean }>();
  private saving: Promise<void> = Promise.resolve();
  private peers = new Set<string>();
  private inflight = new Map<string, Set<string>>();
  private state: RelayHostState = { server: relayServer(), enabled: false, connected: false, status: '未启用', qr: '', expiresAt: 0, devices: [] };
  constructor(private io: {
    random(): string;
    load(): Promise<HostCredentials | null>; save(value: HostCredentials): Promise<void>;
    request(url: string, options: any): Promise<{ status: number; text: string }>;
    socket(url: string): RelaySocket; changed(state: RelayHostState): void;
    join(peer: string): void; leave(peer: string): void;
    command(peer: string, method: string, params: any): Promise<any>;
    ingress?: Ingress;
  }) {}
  // Public requests for the shared Agent. They are not paired devices and are
  // not encrypted end to end; the plugin authenticates each caller itself.
  private exchanges = new Map<string, AbortController>();
  private abortExchanges() {
    for (const abort of this.exchanges.values()) abort.abort();
    this.exchanges.clear();
  }
  setIngress(enabled: boolean) {
    if (!enabled) this.abortExchanges();
    if (this.state.connected) try { this.transport?.send({ type: 'ingress', enabled }); } catch { /* resent on ready */ }
  }
  private async exchange(m: RelayMessage) {
    const transport = this.transport, id = m.id, ingress = this.io.ingress;
    if (!ingress || !transport || typeof id !== 'string' || id.length > 100 || this.exchanges.has(id)) return;
    const abort = new AbortController();
    let started = false, failed = false;
    const write = (frame: Omit<IngressFrame, 'id'>) => {
      if (abort.signal.aborted || this.exchanges.get(id) !== abort) return;
      try {
        if (frame.type === 'http.head') started = true;
        if (frame.type === 'http.data' && frame.chunk) {
          for (const chunk of ingressChunks(frame.chunk)) transport.send({ type: frame.type, id, chunk });
        } else transport.send({ ...frame, id });
      } catch { abort.abort(); }
    };
    this.exchanges.set(id, abort);
    try {
      const busy = this.exchanges.size > 16;
      if (busy || !ingress.enabled()) {
        write({ type: 'http.head', status: busy ? 429 : 404, headers: { 'Content-Type': 'application/json' } });
        write({ type: 'http.data', chunk: busy ? '{"error":"busy"}' : '{"error":"not_available"}' });
        return;
      }
      const p = m.params || {};
      await ingress.request({ method: String(m.method || ''), path: String(p.path || ''), query: String(p.query || ''),
        headers: p.headers && typeof p.headers === 'object' ? p.headers : {}, body: typeof p.body === 'string' ? p.body : '' }, write, abort.signal);
    } catch {
      if (started) failed = true;
      else {
        write({ type: 'http.head', status: 500, headers: { 'Content-Type': 'application/json' } });
        write({ type: 'http.data', chunk: '{"error":"agent_unavailable"}' });
      }
    } finally {
      write({ type: 'http.end', ...(failed && { error: 'stream_interrupted' }) });
      if (this.exchanges.get(id) === abort) this.exchanges.delete(id);
    }
  }
  private publish(values: Partial<RelayHostState>) { this.state = { ...this.state, ...values }; this.io.changed(this.state); }
  async restore(connect = true) {
    const saved = (await this.io.load()) || undefined, server = relayServer();
    // An identity registered on another server cannot authenticate here; registration starts over.
    this.credentials = saved?.server === server ? saved : undefined;
    this.publish({ server, enabled: connect && !!this.credentials?.enabled, status: saved && !this.credentials ? '请填写接入密钥，重新接入中转服务器' : this.state.status });
    this.publish({devices: this.credentials?.paired ?? []});
    if (connect && this.credentials?.enabled) this.connect();
  }
  get registered() { return !!this.credentials; }
  private setup?: Promise<void>;
  private rejected = false;
  autoConnect() {
    if (this.setup) return this.setup;
    if (!this.rejected && this.credentials?.enabled && this.transport) return Promise.resolve();
    this.setup = this.configure('', true).finally(() => { this.setup = undefined; });
    return this.setup;
  }
  async configure(registrationKey: string, automatic = false) {
    const server = relayServer();
    let credentials = this.rejected ? undefined : this.credentials;
    if (automatic && !credentials && !this.rejected) {
      const saved = await this.io.load();
      if (saved?.server === server) credentials = saved;
    }
    if (!credentials || credentials.server !== server || registrationKey.trim()) {
      if (!automatic && registrationKey.trim().length < 32) throw new Error('首次接入需要服务器接入密钥（至少 32 位）');
      const response = await this.io.request(server + (automatic ? '/v1/hosts/auto' : '/v1/hosts'), { method: 'POST', headers: { ...(!automatic && {Authorization:'Bearer ' + registrationKey.trim()}), 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Agent Connect Mac' }) });
      if (automatic && [404, 405].includes(response.status)) throw Error('中转服务尚未启用自动配对');
      const result = JSON.parse(response.text);
      if (response.status !== 201) throw new Error(result.error || '服务器接入失败');
      if (typeof result.hostId !== 'string' || typeof result.token !== 'string') throw new Error('服务器返回了无效凭据');
      credentials = { server, hostId: result.hostId, token: result.token, enabled: true };
    }
    credentials = { ...credentials, enabled: true };
    await this.save(credentials); this.credentials = credentials; this.rejected = false; this.connect();
  }
  private save(value: HostCredentials) {
    const saved = this.saving.then(() => this.io.save(value));
    this.saving = saved.catch(() => {});
    return saved;
  }
  private disconnect() { this.transport?.stop(); this.transport = undefined; this.clearPeers(); }
  private clearPeers() {
    this.abortExchanges();
    this.pairing = this.grant = undefined;
    this.ticketKey = undefined;
    for (const peer of this.peers) this.drop(peer);
  }
  private drop(peer: string) {
    const joined = this.sessions.get(peer)?.ready;
    this.peers.delete(peer); this.sessions.delete(peer); this.inflight.delete(peer);
    if (joined) this.io.leave(peer);
  }
  private send(peer: string, message: RelayMessage) {
    const session = this.sessions.get(peer);
    if (!session?.ready) return;
    try {
      for (const data of session.channel.boxes(message, !!session.multipart))
        this.transport?.send({ type: 'event', event: secureVersion, peer, data });
    } catch (e) {
      const error = errorMessage(e).slice(0, 300);
      const failure = message.type === 'response'
        ? { type: 'response', id: message.id, error }
        : { type: 'event', event: 'sync.failed', error };
      this.transport?.send({ type: 'event', event: secureVersion, peer, data: session.channel.seal(failure) });
      if (message.type !== 'response') this.drop(peer);
    }
  }
  private packet(peer: string, m: RelayMessage) {
    const credentials = this.credentials!;
    if (m.method !== secureVersion) return;
    if (m.id === 'hello') {
      const { device, nonce } = m.params || {};
      if (this.sessions.has(peer) || !validSecret(device) || !validSecret(nonce)) return;
      const secret = credentials.deviceKeys?.[device];
      if (!validSecret(secret)) return;
      const hostNonce = this.io.random();
      const channel = new SealedChannel({ hostId: credentials.hostId, deviceId: device, secret }, nonce, hostNonce, true);
      this.sessions.set(peer, { channel, device, ready: false });
      this.transport!.send({ type: 'event', event: secureVersion, peer, data: { nonce: hostNonce, box: channel.seal({ type: 'welcome', framing }) } });
      return;
    }
    const session = this.sessions.get(peer);
    if (!session || m.id !== 'data') return;
    const data = session.channel.receive(m.params, !!session.multipart);
    if (!data) return;
    if (!session.ready) {
      if (data.type !== 'confirm') throw Error('配对确认失败');
      session.multipart = data.framing === framing;
      session.ready = true;
      this.io.join(peer);
      return;
    }
    if (data.type === 'probe' && session.multipart) {
      this.send(peer, { type: 'event', event: 'heartbeat' });
      return;
    }
    if (data.type !== 'request' || typeof data.id !== 'string' || !data.id || data.id.length > 100 ||
        typeof data.method !== 'string' || data.method.length > 40) throw Error('无效的手机命令');
    return data;
  }
  private connect() {
    this.disconnect(); const credentials = this.credentials!;
    this.publish({ server: credentials.server, enabled: true, connected:false, devices:credentials.paired ?? [], qr: '', expiresAt: 0 });
    const transport = this.transport = new RelayTransport({ server: credentials.server, auth: { role: 'host', hostId: credentials.hostId, token: credentials.token }, socket: this.io.socket,
      status: (status, connected) => { if (!connected) this.clearPeers(); this.publish({ status, connected, ...(!connected ? { qr: '', expiresAt: 0 } : {}) }); },
      unauthorized: () => { this.rejected=true; this.publish({ enabled:false, connected: false, status: '中转身份已失效，请重新连接', devices:[], qr: '', expiresAt: 0 }); this.clearPeers(); },
      message: message => this.receive(message),
    }); transport.start();
  }
  private receive(m: RelayMessage) {
    if (m.type === 'ready' && this.io.ingress?.enabled()) this.setIngress(true);
    if (m.type === 'http') { void this.exchange(m); return; }
    if (m.type === 'http.cancel' && typeof m.id === 'string') {
      this.exchanges.get(m.id)?.abort();
      this.exchanges.delete(m.id);
      return;
    }
    if (m.type === 'ticket' && validSecret(m.ticket)) {
      if (!this.pairing) return;
      this.grant = this.pairing.grant;
      this.pairing = undefined;
      this.ticketKey = this.io.random();
      this.publish({ desktop:this.grant, qr: (this.grant ? 'agento-desktop:' : '') + pairingLink(m.ticket, this.ticketKey), expiresAt: m.expiresAt });
    }
    if (m.type === 'paired') {
      const key = this.ticketKey;
      this.ticketKey = undefined;
      if (key && validSecret(m.deviceId) && this.credentials && this.state.expiresAt >= Date.now()) {
        const next = { ...this.credentials,
          ...(this.grant && {grants:{...this.credentials.grants,[m.deviceId]:this.grant}}),
          deviceKeys: { ...this.credentials.deviceKeys, [m.deviceId]: key } };
        this.credentials = next;
        void this.save(next).catch(() => this.publish({ status: '无法保存手机配对，请重新扫码' }));
      }
      this.publish({ qr: '', expiresAt: 0 });
    }
    if (m.type === 'devices' && Array.isArray(m.devices) && this.credentials) {
      const saved = this.credentials;
      const pendingRevokes = (saved.pendingRevokes || []).filter(id => m.devices.some((d:RelayDevice)=>d.id===id));
      const devices:RelayDevice[] = m.devices.filter((d:RelayDevice)=>!pendingRevokes.includes(d.id))
        .map(({id,name,createdAt,online}:RelayDevice) => ({
          id, name, createdAt, online, needsPairing: !validSecret(saved.deviceKeys?.[id]),
        }));
      const paired = devices.map(d => ({...d,online:false}));
      if (pendingRevokes.length !== (saved.pendingRevokes?.length ?? 0) ||
          JSON.stringify(paired) !== JSON.stringify(saved.paired)) {
        this.credentials = {...saved, paired, pendingRevokes};
        void this.save(this.credentials).catch(()=>this.publish({status:'无法保存配对列表'}));
      }
      this.publish({devices});
      for (const deviceId of pendingRevokes) this.transport?.send({type:'revoke',deviceId});
    }
    if (m.type === 'error') this.pairing = undefined;
    if (m.type === 'error') this.publish({ status: m.error || '中转操作失败' });
    if (m.type === 'peer.join' && m.peer) this.peers.add(m.peer);
    if (m.type === 'peer.leave' && m.peer) this.drop(m.peer);
    if (m.type === 'request' && m.peer && this.peers.has(m.peer)) {
      const peer = m.peer;
      let request;
      try { request = this.packet(peer, m); } catch { this.drop(peer); return; }
      if (!request) return;
      const id = request.id!, session = this.sessions.get(peer);
      const pending = this.inflight.get(peer) || new Set<string>(); this.inflight.set(peer, pending);
      if (pending.has(id)) return;
      if (pending.size >= 16) {
        this.send(peer, { type: 'response', id, error: '操作过多，请稍后重试' });
        return;
      }
      pending.add(id);
      const respond = (result: any, error?: string, code?: string) => {
        pending.delete(id);
        if (session !== this.sessions.get(peer)) return;
        try { this.send(peer, { type: 'response', id, result: result ?? null, error, code }); }
        catch { /* Connection closed; writes are never replayed. */ }
      };
      void this.io.command(peer, request.method!, request.params || {}).then(result => respond(result), error => {
        // A definite steer rejection can stay queued. Never infer it from
        // free-form error text or forward arbitrary provider error objects.
        const inactive = request.method === 'steer' && error?.code === 'turn-inactive';
        respond(null, errorMessage(error), inactive ? 'turn-inactive' : undefined);
      });
    }
  }
  async registerNotifications(peer: string, token: unknown) {
    const session = this.sessions.get(peer), saved = this.credentials;
    if (!session?.ready || !saved?.deviceKeys?.[session.device]) throw Error('请先配对');
    if (typeof token !== 'string' || (token && !/^(?:Exponent|Expo)PushToken\[[A-Za-z0-9_-]{10,200}\]$/.test(token)))
      throw Error('无效的通知凭证');
    const push = { ...saved.push };
    if (token) push[session.device] = token;
    else delete push[session.device];
    const next = this.credentials = { ...saved, push };
    try { await this.save(next); }
    catch (e) { if (this.credentials === next) this.credentials = saved; throw e; }
  }
  notificationTargets() {
    const saved = this.credentials;
    if (!this.state.connected || !saved?.enabled) return [];
    const paired = new Set(this.state.devices.map(d => d.id));
    return [...new Set(Object.entries(saved.push || {}).filter(([id]) => paired.has(id) && saved.deviceKeys?.[id]).map(([, token]) => token))];
  }
  event(event: string, data: any, peer?: string) {
    if (!this.state.connected) return;
    for (const id of peer ? [peer] : this.sessions.keys()) {
      if (!peer && this.scope(id)) continue;
      try { this.send(id, { type: 'event', event, data }); } catch { this.drop(id); }
    }
  }
  pair(grant?:Grant) {
    if (!this.state.connected) throw new Error('请先连接中转服务器');
    if (this.pairing) throw Error('正在生成配对码');
    if (grant && (!grantedDevices(grant).length && grant.automation!==true)) throw Error('请选择要共享的 Agent');
    this.pairing = {grant};
    this.publish({ qr:'',expiresAt:0 });
    this.transport!.send({type:'pair'});
  }
  private readonly grantUpdates = new Set<string>();
  async changeDesktopGrant(deviceId: string, grant: Grant, reset: (peer: string) => void) {
    const old = this.desktopGrant(deviceId);
    if (!old || !this.credentials?.deviceKeys?.[deviceId] || (!grantedDevices(grant).length && grant.automation!==true))
      throw Error('此电脑配对已失效');
    if (this.grantUpdates.has(deviceId)) throw Error('正在保存这台电脑的共享设置');
    this.grantUpdates.add(deviceId);
    try {
      // Persist before upgrading access. Other device updates, pairing or revocation
      // may have queued a newer credentials snapshot while this write was in flight.
      while (this.desktopGrant(deviceId) === old) {
        const before: HostCredentials = this.credentials!;
        const next = { ...before, grants: { ...before.grants, [deviceId]: grant } };
        try {
          await this.save(next);
        } catch {
          throw Error('无法保存共享设置，请重试');
        }
        if (before !== this.credentials) continue;
        this.credentials = next;
        for (const [peer, session] of this.sessions) {
          if (session.device !== deviceId || !session.ready) continue;
          reset(peer);
          this.event('desktop.grant', {}, peer);
        }
        return;
      }
      throw Error('此电脑配对已失效');
    } finally {
      this.grantUpdates.delete(deviceId);
    }
  }
  async revoke(deviceId: string) {
    if (!this.credentials || !this.state.devices.some(d=>d.id===deviceId)) throw Error('配对不存在');
    // Remove the local key even if the relay is offline. Keep the revocation
    // until a fresh device list confirms the server no longer has this id.
    for (const [peer, session] of this.sessions) if (session.device === deviceId) this.drop(peer);
    const deviceKeys = { ...this.credentials!.deviceKeys }; delete deviceKeys[deviceId];
    const push = { ...this.credentials!.push }; delete push[deviceId];
    const grants = {...this.credentials!.grants}; delete grants[deviceId];
    const devices = this.state.devices.filter(d=>d.id!==deviceId);
    this.credentials = { ...this.credentials, deviceKeys, push, grants,
      paired: devices.map(d=>({...d,online:false})),
      pendingRevokes: [...(this.credentials.pendingRevokes || []),deviceId] };
    this.publish({devices});
    await this.save(this.credentials);
    if (this.state.connected) this.transport?.send({type:'revoke',deviceId});
  }
  async disable() {
    this.shutdown();
    if (this.credentials) {
      const value = { ...this.credentials, enabled: false }; this.credentials = value;
      try { await this.save(value); } catch { throw new Error('本次连接已关闭，但设置保存失败；下次启动请检查中转开关。'); }
    }
  }
  shutdown() { this.disconnect(); this.publish({ enabled: false, connected: false, status: '已关闭', qr: '', expiresAt: 0 }); }
}

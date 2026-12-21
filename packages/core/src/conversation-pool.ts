import { SessionControls } from './session-controls';
import { emptyConversation, reduceFrame, type Conversation, type Frame } from './kimi';
import { noCapabilities, type AgentCapabilities, type ChatAgent } from './agent';
export type CachedConversation = { conversation: Conversation; capabilities: AgentCapabilities };
export type PooledConversation = CachedConversation & { key: string; device: string; session: string; cwd: string; client: ChatAgent; status: string; touched: number; stop?: () => void; loaded: boolean };
export class ConversationPool {
  private entries = new Map<string, PooledConversation>();
  private retained = new Set<string>();
  private waiters = new Map<string, Set<() => void>>();
  private live = new WeakMap<PooledConversation, SessionControls>();
  private discovery = new WeakMap<PooledConversation, Promise<unknown>>();
  private catalogs = new WeakMap<PooledConversation, { until: number; value: Promise<AgentCapabilities> }>();
  async controls(entry: PooledConversation) {
    const current = this.catalogs.get(entry);
    if (current && current.until > Date.now()) {
      await current.value;
      if (this.entries.get(entry.key) !== entry) throw Error('会话已切换');
      return entry.capabilities;
    }
    if (!entry.client.controls) {
      await this.discovery.get(entry);
      return entry.capabilities;
    }
    const apply = this.live.get(entry)!.discovery();
    const value = entry.client.controls(entry.device, entry.session, entry.cwd).then(caps => {
      if (this.entries.get(entry.key) !== entry) throw Error('会话已切换');
      apply(caps);
      this.changed(entry); this.notify(entry.key);
      return entry.capabilities;
    });
    this.catalogs.set(entry,{value,until:Date.now()+30000});
    void value.catch(() => { if (this.catalogs.get(entry)?.value === value) this.catalogs.delete(entry); });
    return value;
  }
  private observers = new Map<string, Set<(frame?: Frame) => void>>();
  private notify(key: string, frame?: Frame) {
    const waiters = this.waiters.get(key), observers = this.observers.get(key);
    if (waiters) for (const wake of [...waiters]) wake();
    if (observers) for (const update of [...observers]) update(frame);
  }
  // Host views can follow a pooled conversation without opening another provider connection.
  observe(key: string, update: (frame?: Frame) => void) {
    const listeners = this.observers.get(key) || new Set<() => void>();
    this.observers.set(key, listeners); listeners.add(update);
    return () => {
      listeners.delete(update);
      if (!listeners.size) this.observers.delete(key);
    };
  }
  retain(keys: Set<string>) { this.retained = keys; }
  keys() { return this.entries.keys(); }
  connectedKeys() { return [...this.entries.values()].filter(e => e.loaded && e.status === '已连接').map(e => e.key); }
  hydrate(key: string, value: CachedConversation) {
    const entry = this.entries.get(key);
    if (!entry || entry.loaded || entry.conversation.turns.length) return;
    // The provider can publish controls and pending requests before history.
    // A disk snapshot supplies history only, never permissions or live state.
    const { turns, hasMore, plans, diffs } = value.conversation;
    entry.conversation = { plans, diffs, ...entry.conversation, turns, hasMore };
    this.changed(entry);
  }
  constructor(private changed: (entry: PooledConversation, frame?: Frame) => void, private limit = 6) {}
  get(key: string) { return this.entries.get(key); }
  observed(key: string) { return this.observers.has(key) || this.waiters.has(key); }
  open(key: string, client: ChatAgent, device: string, session: string, cwd: string, force = false) {
    if (force) this.close(key);
    let entry = this.entries.get(key);
    if (entry) { entry.touched = Date.now(); return entry; }
    const capabilities = { ...noCapabilities(), ...client.attachmentCapabilities };
    entry = { key, client, device, session, cwd, conversation: emptyConversation(), status: '正在连接', capabilities, touched: Date.now(), loaded: false };
    this.entries.set(key, entry); const current = entry;
    const controls = new SessionControls(current);
    this.live.set(current, controls);
    const apply = controls.discovery();
    current.stop = client.watch(device, session, frame => {
      if (this.entries.get(key) !== current) return;
      if (!controls.frame(frame)) current.conversation = reduceFrame(current.conversation, frame);
      if (frame.type === 'turns') current.loaded = true;
      this.changed(current, frame); this.notify(key, frame);
    }, status => { if (this.entries.get(key) === current) { current.status = status; this.changed(current); this.notify(key); } });
    const discovery = client.capabilities?.(device, session, cwd).then(caps => { if (this.entries.get(key) === current && !this.catalogs.has(current)) { apply(caps); this.changed(current); this.notify(key); } }).catch(() => {});
    if (discovery) this.discovery.set(current,discovery);
    this.trim(key); return current;
  }
  private trim(selected: string) {
    const idle = [...this.entries.values()].filter(e => e.key !== selected && !this.retained.has(e.key) && !this.observed(e.key) && !e.conversation.turns.some(t => t.status === 'running') && !e.conversation.interactions.length).sort((a, b) => a.touched - b.touched);
    while (this.entries.size > this.limit && idle.length) this.close(idle.shift()!.key);
  }
  close(key: string) { const entry = this.entries.get(key); this.entries.delete(key); entry?.stop?.(); this.notify(key); }
  closeAll() { for (const key of this.entries.keys()) this.close(key); }
  reconcile(allowed: Set<string>) { for (const key of this.entries.keys()) if (!allowed.has(key)) this.close(key); }
  // Resolves on the entry's own frame/status events instead of polling.
  ready(entry: PooledConversation, timeout = 45000): Promise<PooledConversation> {
    if (entry.loaded && entry.status === '已连接') return Promise.resolve(entry);
    if (this.entries.get(entry.key) !== entry) return Promise.reject(new Error('会话已断开'));
    return new Promise((resolve, reject) => {
      const set = this.waiters.get(entry.key) || new Set<() => void>(); this.waiters.set(entry.key, set);
      const done = () => { clearTimeout(timer); set.delete(check); if (!set.size) this.waiters.delete(entry.key); };
      const check = () => {
        if (this.entries.get(entry.key) !== entry) { done(); reject(new Error('会话已断开')); }
        else if (entry.loaded && entry.status === '已连接') { done(); resolve(entry); }
      };
      const timer = setTimeout(() => { done(); reject(new Error(entry.status || '会话同步超时')); }, timeout);
      set.add(check);
    });
  }
}

import { codexDeviceOwner, primary, prefix, uuid } from './codex-device';
import { classifyFailure } from './request-governor';
import { codexAttachments, CodexClient, type CodexCredentials, type CodexIO } from './codex';
import { codexAccountKey } from './codex-auth';
import type { Device } from './kimi';

type Account = { discovery?: Device[]; id: string; client: CodexClient; error?: string; denied?: boolean };
type Storage = {
  load(key: string): Promise<any>;
  save(key: string, value: unknown): Promise<void>;
};
const indexKey = 'codex-dsh-index';
// The original account keeps its credential entry and all existing DSH session
// IDs. Additional accounts get independent device keys, pairings and streams.
// Only the original environment ID is ever sent upstream.
export class CodexAccounts {
  readonly attachmentCapabilities = codexAttachments;
  // Re-read saved accounts after a startup storage error. A signed-out
  // account returns false (no error) and never enters this retry path.
  readonly retryRestore = true;
  private accounts = new Map<string, Account>();
  private initialized?: Promise<void>;
  private loginClient: CodexClient;
  private saving = false;
  onRemoteTool?: CodexClient['onRemoteTool'];
  onTitle?: CodexClient['onTitle'];
  onReading?: CodexClient['onReading'];
  onUsage?: CodexClient['onUsage'];

  constructor(private io: CodexIO, private store: Storage) {
    this.loginClient = new CodexClient(io);
  }
  private create(id: string): Account {
    const key = 'codex-dsh-' + id;
    const client = new CodexClient(id === primary ? this.io : {
      ...this.io, load: () => this.store.load(key), save: value => this.store.save(key, value),
    });
    client.useOnDemandThreads();
    client.onRemoteTool = (env, thread, args, name) => this.onRemoteTool?.(this.deviceId(id, env), thread, args,name) ?? Promise.reject(Error('协作工具未启用'));
    client.onTitle = (env, thread, title) => this.onTitle?.(this.deviceId(id, env), thread, title);
    client.onReading = (env, frame) => this.onReading?.(this.deviceId(id, env), frame);
    client.onUsage = (env, frame) => this.onUsage?.(this.deviceId(id, env), frame);
    return { id, client };
  }
  private async initialize() {
    const ids = await this.store.load(indexKey) ?? [];
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && uuid.test(id))) {
      throw Error('无法读取 Codex 账号列表，请检查本机的账号数据');
    }
    const entries = await Promise.all([primary, ...new Set<string>(ids)].map(async id => {
      const entry = this.create(id);
      return await entry.client.restore() ? entry : undefined;
    }));
    for (const entry of entries) if (entry) this.accounts.set(entry.id, entry);
  }
  async restore() {
    this.initialized ??= this.initialize().catch(error => { this.initialized = undefined; throw error; });
    await this.initialized;
    return this.accounts.size > 0;
  }
  get authorized() { return [...this.accounts.values()].some(a => a.client.authorized); }
  list() {
    return [...this.accounts.values()].map(({ id, client, error }, i) => ({
      id, label: '账号 ' + (i + 1), email: client.accountEmail, authorized: client.authorized, error,
    }));
  }
  private account(id?: string) {
    if (!id && this.accounts.size > 1) throw Error('请先选择 Codex 账号');
    const account = id ? this.accounts.get(id) : this.accounts.values().next().value;
    if (!account) throw Error('请先登录所选 Codex 账号');
    return account;
  }
  async beginLogin(accountId?: string) {
    await this.restore();
    if (accountId) this.account(accountId);
    return { ...await this.loginClient.beginLogin(), accountId };
  }
  pollLogin(flow: any, valid = () => true) {
    return this.loginClient.pollLogin(flow, credentials => this.accept(credentials, flow.accountId, valid));
  }
  async useDesktopLogin() {
    if (!this.io.readDesktopLogin) throw Error('请使用设备授权登录');
    await this.accept(await this.io.readDesktopLogin());
  }
  private async accept(next: CodexCredentials, target?: string, valid = () => true) {
    await this.restore();
    if (!valid()) throw Error('登录已取消');
    if (this.saving) throw Error('已有账号正在保存，请稍后重试');
    if (!codexAccountKey(next.accessToken)) throw Error('未能确认 Codex 账号身份，请重新授权');
    const existing = [...this.accounts.values()].find(a => a.client.matchesLogin(next));
    if (target && existing?.id !== target) throw Error('授权的账号或工作区不匹配。要登录其他账号，请选择「添加账号」。');
    if (existing && !target && next.source !== 'desktop') throw Error('该账号已添加。请在授权页切换账号，或选择「重新授权」。');
    this.saving = true;
    try {
      if (existing) {
        existing.discovery = undefined;
        await existing.client.replaceLogin(next);
        existing.denied = false;
        existing.error = undefined;
        return;
      }
      const id = this.accounts.has(primary) ? this.io.uuid() : primary;
      if (this.accounts.has(id) || (id !== primary && !uuid.test(id))) throw Error('无法创建独立的账号编号，请重试');
      const entry = this.create(id);
      // Persist the new credentials before publishing their ID. A failed or
      // cancelled login must never overwrite another account.
      if (id === primary) {
        await this.io.save(next);
      } else {
        await this.store.save('codex-dsh-' + id, next);
        const ids = [...this.accounts.keys(), id].filter(key => key !== primary);
        try { await this.store.save(indexKey, ids); }
        catch (error) { await this.store.save('codex-dsh-' + id, null).catch(() => {}); throw error; }
      }
      if (!await entry.client.restore()) throw Error('无法读取新保存的 Codex 账号');
      this.accounts.set(id, entry);
    } finally { this.saving = false; }
  }
  async authorizeDevice(id?: string) {
    const account = this.account(id);
    await account.client.authorizeDevice();
    account.error = undefined;
  }
  async pair(code: string, expected?: string, id?: string) {
    const account = this.account(id);
    if (expected && this.resolve(expected).client !== account.client) throw Error('该设备不属于所选账号');
    return account.client.pair(code, expected ? this.resolve(expected).env : undefined);
  }
  private deviceId(id: string, env: string) {
    if (id !== primary) return prefix + id + '/' + env;
    if (env.startsWith(prefix)) throw Error('无效的设备编号');
    return env;
  }
  private resolve(device: string) {
    const id = codexDeviceOwner(device);
    if (!id) throw Error('无效的设备编号');
    const env = id === primary ? device : device.slice(prefix.length + id.length + 1);
    return { client: this.account(id).client, env };
  }
  canReadOffline(device: string) {
    try {
      const { client, env } = this.resolve(device);
      return client.canReadOffline(env) && ![...this.accounts.values()].some(a => a.client === client && a.denied);
    } catch { return false; } // The account may have been removed since the cache was saved.
  }
  async devices() {
    const entries = [...this.accounts.values()];
    const unavailable: Device[] = [];
    const pages = await Promise.all(entries.map(async (account, index): Promise<Device[]> => {
      try {
        const { devices } = await account.client.devices();
        account.error = undefined;
        account.denied = false;
        const names = new Map<string, number>();
        const list = devices.map(device => {
          const count = (names.get(device.alias) ?? 0) + 1;
          names.set(device.alias, count);
          const name = device.alias + (count > 1 ? ' (' + count + ')' : '');
          return { ...device, device_id: this.deviceId(account.id, device.device_id),
            alias: entries.length > 1 ? '账号 ' + (index + 1) + ' · ' + name : name };
        });
        account.discovery = list;
        return list;
      } catch (error) {
        // Name the missing hosts for the offline list only. Never promote
        // cached hosts into this refresh's authenticated device list.
        if (classifyFailure(error).kind !== 'fatal') {
          account.error = '设备列表刷新失败，正在重试';
          unavailable.push(...account.discovery || []);
          return [];
        }
        account.denied = true;
        account.discovery = undefined;
        account.error = '无法获取设备，请刷新或重新授权';
        return [];
      }
    }));
    return { devices: pages.flat(), unavailable };
  }
  private route<A extends unknown[], R>(method: (c: CodexClient) => (device: string, ...args: A) => R) {
    return (device: string, ...args: A) => {
      const { client, env } = this.resolve(device);
      return method(client).call(client, env, ...args);
    };
  }
  sessions = this.route(c => c.sessions);
  inspectPlaceholder = this.route(c => c.inspectPlaceholder);
  archived = this.route(c => c.archived);
  archivePage = this.route(c => c.archivePage);
  unarchive = this.route(c => c.unarchive);
  watch = this.route(c => c.watch);
  followExternal = this.route(c => c.followExternal);
  initialTitle = this.route(c => c.initialTitle);
  predictPrompt = this.route(c => c.predictPrompt);
  terminals = this.route(c => c.terminals);
  terminateTerminal = this.route(c => c.terminateTerminal);
  childHistory = this.route(c => c.childHistory);
  parentHistory = this.route(c => c.parentHistory);
  older = this.route(c => c.older);
  canQueue = this.route(c => c.canQueue);
  watchFiles = this.route(c => c.watchFiles);
  native = this.route(c => c.native);
  controls = this.route(c => c.controls);
  capabilities = this.route(c => c.capabilities);
  setRead = this.route(c => c.setRead);
  deferRead = this.route(c => c.deferRead);
  goal = this.route(c => c.goal);
  review = this.route(c => c.review);
  rollback = this.route(c => c.rollback);
  canRevert = this.route(c => c.canRevert);
  revert = this.route(c => c.revert);
  compact = this.route(c => c.compact);
  lastCompletedTurn = this.route(c => c.lastCompletedTurn);
  sessionAction = this.route(c => c.sessionAction);
  checkWorktree = this.route(c => c.checkWorktree);
  releaseWorktree = this.route(c => c.releaseWorktree);
  checkExtraTree = this.route(c => c.checkExtraTree);
  newWorktree = this.route(c => c.newWorktree);
  workspaceSkills = this.route(c => c.workspaceSkills);
  createSession = this.route(c => c.createSession);
  createWorkspace = this.route(c => c.createWorkspace);
  workspacePermissions = this.route(c => c.workspacePermissions);
  deviceOptions = this.route(c => c.deviceOptions);
  send = this.route(c => c.send);
  steer = this.route(c => c.steer);
  abort = this.route(c => c.abort);
  answer = this.route(c => c.answer);
  readSessionImage = this.route(c => c.readSessionImage);
  readFile = this.route(c => c.readFile);
  namedWorkspaces = this.route(c => c.namedWorkspaces);
  projectFolders = this.route(c => c.projectFolders);
  directory = this.route(c => c.directory);
  workspaceDiff = this.route(c => c.workspaceDiff);
  mcpStatus = this.route(c => c.mcpStatus);
  quota = this.route(c => c.quota);
  usageSummary = this.route(c => c.usageSummary);
  usageBreakdown = this.route(c => c.usageBreakdown);
  usageProtocolProbe = this.route(c => c.usageProtocolProbe);
  async pairedWriter(home: string, path: string, thread: string, turn: string) {
    const candidates = [...this.accounts.values()].flatMap(account =>
      (account.discovery || []).filter(d => !account.denied && d.status === 'online' && d.pairing === 'paired' &&
        d.host_name && this.io.hostActivity?.matches(d.host_name)).map(d => ({account, device:d.device_id})));
    for (const {account,device} of candidates) {
      const {client,env} = this.resolve(device);
      if (client !== account.client) continue;
      const stream = await client.runningWriter(env,home,path,thread,turn).catch(()=>undefined);
      if (stream && this.accounts.get(account.id) === account && !account.denied) return stream;
    }
  }
  holdsThread(device: string, thread: string) {
    const { client, env } = this.resolve(device);
    return client.holdsThread(thread, env);
  }
  resetConnections(device?: string) {
    if (device) {
      const { client, env } = this.resolve(device);
      client.resetConnections(env);
    } else for (const a of this.accounts.values()) a.client.resetConnections();
  }
  nudgeConnections() { for (const a of this.accounts.values()) a.client.nudgeConnections(); }
  wake() { for (const a of this.accounts.values()) a.client.wake(); }
  async releaseIdleThreads() {
    await Promise.all([...this.accounts.values()].map(a => a.client.releaseIdleThreads()));
  }
  suspend() { for (const a of this.accounts.values()) { a.discovery = undefined; a.client.suspend(); } }
}

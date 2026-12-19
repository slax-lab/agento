import { randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import {
  noCapabilities,
  type ChatAgent,
  type SessionAction,
  type SendOptions,
  type CreateOptions,
} from '@agento/core/agent';
import type { AgentHub, HubSession, ProviderID } from '@agento/core/hub';
import type { Frame, Session } from '@agento/core/kimi';
import { projectFolders, projectPath } from '@agento/core/project-folders';
import {
  parsePairingLink,
  RelayTransport,
  relayServer,
  type MobileCredentials,
  type RelaySocket,
} from '@agento/transport/protocol';
import type { RelayHost } from '@agento/transport/host';

const secret = () => randomBytes(32).toString('base64url');
const session = (row: HubSession): Session => ({
  id: row.remoteId,
  title: row.title,
  cwd: row.cwd,
  updated_at: row.updatedAt,
  last_prompt: row.preview,
  activity: row.isRunning ? 'turn' : 'idle',
  user_message_at: row.userMessageAt,
  pending_interaction: row.pendingKind,
  unread: row.unread,
});
type Call = (op: string, p: any) => Promise<any>;
type Watch = { device: string; id: string; frame: (f: Frame) => void; status: (s: string) => void };
type Link = {
  pair: MobileCredentials;
  transport: RelayTransport;
  online: boolean;
  label: string;
  provider?: string;
  write?: boolean;
  error?: string;
};

// Each pairing is a grant to one local provider on one host. Never pass
// through a client-supplied device, hub key, arbitrary method or MCP config.
export class DesktopHost {
  private readers = new Map<string, Map<string, () => void>>();
  sharing?: Call;
  constructor(
    private relay: RelayHost,
    private hub: AgentHub,
    private clients: Record<ProviderID, ChatAgent>,
    private command: Call,
  ) {}
  local(deviceId: string) {
    const d = this.hub.device(deviceId);
    if (d.remoteId !== 'localhost' || d.provider === 'relay' || d.access !== 'ready' || d.status !== 'online')
      throw Error('请选择在线的本机 Agent');
    return d;
  }
  leave(peer: string) {
    const readers = this.readers.get(peer);
    this.readers.delete(peer);
    for (const stop of readers?.values() || []) stop();
  }
  async request(peer: string, op: string, p: any) {
    const scope = this.relay.scope(peer);
    if (!scope) throw Error('未获得电脑配对权限');
    if (op === 'unwatch') {
      const readers = this.readers.get(peer);
      readers?.get(p.reader)?.();
      readers?.delete(p.reader);
      return;
    }
    const d = this.local(scope.deviceId);
    const api = this.clients[d.provider];
    if (op === 'info') return { name: hostname(), provider: d.provider, write: scope.write };
    if (op === 'sessions')
      return {
        items: this.hub
          .snapshot()
          .sessions.filter((row) => row.deviceId === d.id)
          .map(session),
        has_more: false,
      };
    if (op === 'options') {
      const options = await this.command('deviceOptions', { id: d.id, refresh: p.refresh });
      return { ...options, dispatch: false, ...(!scope.write && { actions: [], note: '此配对仅可浏览会话' }) };
    }
    if (scope.write) {
      if (op === 'folders') {
        const path = projectPath(p.path ?? homedir());
        return projectFolders(
          path,
          (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name),
        );
      }
      if (op === 'permissions')
        return (
          api.workspacePermissions?.('localhost', projectPath(p.cwd)) ??
          (await this.command('deviceOptions', { id: d.id })).permissions ??
          []
        );
      if (op === 'create')
        return session(
          await this.command('create', {
            deviceId: d.id,
            cwd: projectPath(p.cwd),
            permission: p.permission,
            additionalDirs: p.additionalDirs,
            model: p.model,
          }),
        );
      if ((op === 'sharingOptions' || op === 'newWorktree') && this.sharing) {
        const result = await this.sharing(op, {
          deviceId: d.id,
          cwd: projectPath(p.cwd),
          model: p.model,
          additionalDirs: p.additionalDirs,
          includeSkills: p.includeSkills === true,
        });
        return result.row ? { ...result, row: session(result.row) } : result;
      }
    }
    const row = this.hub.session(JSON.stringify([d.provider, d.remoteId, p.id]));
    const id = row.remoteId;
    if (op === 'watch') {
      const reader = p.reader;
      const readers = this.readers.get(peer) ?? new Map<string, () => void>();
      if (typeof reader !== 'string' || reader.length > 64 || readers.size >= 64 || readers.has(reader))
        throw Error('会话订阅无效');
      this.readers.set(peer, readers);
      const push = (value: object) => this.relay.event('desktop', { reader, ...value }, peer);
      const stop = api.watch(
        'localhost',
        id,
        (f) => {
          if (f.session_id === id) push({ frame: f });
        },
        (status) => push({ status }),
      );
      if (this.readers.get(peer) !== readers) stop();
      else readers.set(reader, stop);
      return;
    }
    if (op === 'older') return api.older('localhost', id, p.agent, p.ordinal);
    if (op === 'caps' || op === 'controls') {
      if (!scope.write) return { ...noCapabilities(), readOnly: '此配对仅可浏览会话' };
      const caps = await ((op === 'controls' && api.controls) || api.capabilities)?.call(
        api,
        'localhost',
        id,
        row.cwd,
      );
      return {
        ...(caps || noCapabilities()),
        workspaceFiles: false,
        nativeActions: [],
        nativeQueue: false,
        review: false,
        steer: false,
        rollback: false,
        compact: false,
        goalControl: false,
      };
    }
    if (!scope.write) throw Error('此配对仅可浏览会话');
    if (op === 'git' && api.workspaceDiff) return api.workspaceDiff('localhost', row.cwd, id, !!p.forge);
    if (op === 'read') return this.command('artifact', { key: row.id, path: p.path });
    if (op === 'send') {
      const { model, effort, permission, attachments, skill, plan, mode, goal, swarm, tower, mediaId } =
        p.options || {};
      await this.command('send', {
        key: row.id,
        text: p.text,
        messageId: p.messageId,
        delegated: true,
        options: { model, effort, permission, attachments, skill, plan, mode, goal, swarm, tower, mediaId },
      });
      return;
    }
    if (op === 'answer') return api.answer('localhost', id, p.interaction, p.body);
    if (op === 'abort') return api.abort('localhost', id);
    if (op === 'action' && ['fork', 'rename', 'archive', 'delete'].includes(p.action)) {
      const result = await this.command('sessionAction', { key: row.id, action: p.action, value: p.value });
      return result ? session(result) : undefined;
    }
    throw Error('未开放该转发操作');
  }
}

export class DesktopAgent implements ChatAgent {
  private links = new Map<string, Link>();
  private readers = new Map<string, Watch>();
  private initialized = false;
  constructor(
    private io: {
      socket: (url: string) => RelaySocket;
      load: () => Promise<MobileCredentials[] | null>;
      save: (pairs: MobileCredentials[]) => Promise<void>;
      pair: (ticket: string, name: string) => Promise<any>;
      changed: () => void;
      self: () => string | undefined;
    },
  ) {}
  async restore() {
    if (!this.initialized) {
      const pairs = await this.io.load();
      for (const pair of pairs || []) if (pair.server === relayServer()) this.connect(pair);
      this.initialized = true;
    }
    return this.links.size > 0;
  }
  list() {
    return [...this.links].map(([id, { label, online, error, provider, write }]) => ({
      id,
      label,
      online,
      error,
      provider,
      write,
    }));
  }
  async add(link: string) {
    const prefix = 'agento-desktop:';
    if (!link.trim().startsWith(prefix)) throw Error('请使用电脑专用配对码');
    const { ticket, secret } = parsePairingLink(link.trim().slice(prefix.length));
    const data = await this.io.pair(ticket, 'agento · ' + hostname().slice(0, 90));
    const { hostId, deviceId, token } = data;
    if (![hostId, deviceId, token].every((s) => typeof s === 'string' && /^[\w-]{43}$/.test(s)))
      throw Error('配对失败，请重新生成配对码');
    if (this.io.self() === hostId) throw Error('请选择另一台电脑');
    const pair = {
      hostId,
      deviceId,
      token,
      secret,
      server: relayServer(),
      hostName: String(data.hostName || '远程电脑'),
    };
    await this.io.save([...this.links.values()].map((v) => v.pair).concat(pair));
    this.connect(pair);
  }
  async remove(id: string) {
    await this.io.save([...this.links.values()].filter((l) => l.pair.deviceId !== id).map((l) => l.pair));
    const link = this.links.get(id);
    this.links.delete(id);
    link?.transport.stop();
    for (const [key, w] of this.readers) if (w.device === id) this.readers.delete(key);
  }
  suspend() {
    for (const link of this.links.values()) link.transport.stop();
    this.links.clear();
    this.readers.clear();
    this.initialized = false;
  }
  private connect(pair: MobileCredentials) {
    const { deviceId, token, hostId } = pair;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    const offline = () => {
      generation++;
      clearTimeout(retry);
      const l = this.links.get(deviceId);
      if (!l?.online) return;
      l.online = false;
      for (const w of this.readers.values()) if (w.device === deviceId) w.status('正在重连');
      this.io.changed();
    };
    const transport = new RelayTransport({
      server: pair.server,
      auth: { role: 'mobile', deviceId, token, hostId },
      phone: { pair, random: secret },
      socket: this.io.socket,
      status: (_, ready) => {
        if (!ready) offline();
      },
      unauthorized: () => {
        offline();
        const l = this.links.get(deviceId);
        if (l) l.error = '配对已撤销';
      },
      message: (m) => {
        const link = this.links.get(deviceId);
        if (!link || link.transport !== transport) return;
        if (m.type === 'host') {
          if (!m.online) return offline();
          clearTimeout(retry);
          const current = ++generation;
          const valid = () => current === generation && this.links.get(deviceId) === link;
          const discover = () => {
            if (valid())
              void transport
                .request('info')
                .then((data) => {
                  if (!valid()) return;
                  if (!data?.provider) throw Error('请使用电脑专用配对码');
                  link.provider = data.provider;
                  link.label = data.name;
                  link.write = data.write === true;
                  link.online = true;
                  link.error = undefined;
                  this.io.changed();
                  for (const [reader, w] of this.readers) if (w.device === deviceId) this.subscribe(reader, w);
                })
                .catch((e) => {
                  if (!valid()) return;
                  link.error = e.message;
                  retry = setTimeout(discover, 10000);
                  retry.unref();
                });
          };
          discover();
        }
        if (m.type === 'event' && m.event === 'desktop') {
          const w = this.readers.get(m.data.reader);
          if (w?.device !== deviceId) return;
          if (m.data.frame?.session_id === w.id) w.frame(m.data.frame);
          if (typeof m.data.status === 'string') w.status(m.data.status);
        }
      },
    });
    this.links.set(deviceId, { transport, pair, online: false, label: pair.hostName });
    transport.start();
  }
  async devices() {
    return {
      devices: this.list()
        .filter((l) => l.provider)
        .map((l) => ({
          device_id: l.id,
          browseOnly: !l.write,
          alias: l.label,
          host_name: l.provider,
          status: l.online ? 'online' : 'offline',
        })),
    };
  }
  async call(device: string, method: string, params: object = {}) {
    const link = this.links.get(device);
    if (!link?.online) throw Error('远程电脑未连接');
    return link.transport.request(method, params);
  }
  sessions(device: string) {
    return this.call(device, 'sessions');
  }
  deviceOptions(device: string, refresh = false) {
    return this.call(device, 'options', { refresh });
  }
  workspacePermissions(device: string, cwd: string) {
    return this.call(device, 'permissions', { cwd });
  }
  projectFolders(device: string, path?: string) {
    return this.call(device, 'folders', { path });
  }
  createSession(device: string, cwd: string, options: CreateOptions = {}) {
    return this.call(device, 'create', {
      cwd,
      model: options.model,
      permission: options.permission,
      additionalDirs: options.workspaceRoots?.slice(1),
    });
  }
  capabilities(device: string, id: string) {
    return this.call(device, 'caps', { id });
  }
  controls(device: string, id: string) {
    return this.call(device, 'controls', { id });
  }
  older(device: string, id: string, agent: string, ordinal: number) {
    return this.call(device, 'older', { id, agent, ordinal });
  }
  answer(device: string, id: string, interaction: string, body: any) {
    return this.call(device, 'answer', { id, interaction, body });
  }
  abort(device: string, id: string) {
    return this.call(device, 'abort', { id });
  }
  send(device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    return this.call(device, 'send', { id, text, messageId, options });
  }
  readFile(device: string, id: string, path: string) {
    return this.call(device, 'read', { id, path });
  }
  workspaceDiff(device: string, _cwd: string, id?: string, forge?: boolean) {
    return this.call(device, 'git', { id, forge });
  }
  sessionAction(device: string, id: string, action: SessionAction, value?: string) {
    return this.call(device, 'action', { id, action, value });
  }
  private subscribe(reader: string, w: Watch) {
    void this.call(w.device, 'watch', { id: w.id, reader }).catch((e) => {
      if (this.readers.has(reader)) w.frame({ type: 'turns.failed', session_id: w.id, msg: e.message });
    });
  }
  watch(device: string, id: string | undefined, frame: Watch['frame'], status: Watch['status']) {
    if (!id) return () => {};
    const reader = randomUUID(),
      w = { device, id, frame, status };
    this.readers.set(reader, w);
    this.subscribe(reader, w);
    return () => {
      this.readers.delete(reader);
      void this.call(device, 'unwatch', { reader }).catch(() => {});
    };
  }
}

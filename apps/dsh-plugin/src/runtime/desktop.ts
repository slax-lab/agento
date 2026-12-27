import { permittedNative } from '@agento/core/operations';
import { DesktopIndex } from './desktop-index';
import { artifactPath, codexDeliveryPath } from '@agento/core/artifacts';
import { approvalIdentity } from '@agento/core/approvals';
import { DesktopTurns } from './desktop-turns';
import { nativeDevice, type NativeDesktop } from './desktop-dsh';
import { activityRequest } from './desktop-activity';
import { localAgentIDs, type LocalAgentID } from '@agento/core/local-launch';
import { DesktopSuggestions } from './desktop-suggestions';
import { DesktopMedia } from './desktop-media';
import type { CodexClient } from '@agento/core/codex';
import {
  desktopAction,
  desktopCapabilities,
  hostWrite,
  isSessionWrite,
  promptOptions,
  type SessionWrite,
} from './desktop-actions';
import { agentProfile, forwardingPeer } from '@agento/core/agent-profiles';
import type { NativeRequest } from '@agento/core/session-native';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import {
  noCapabilities,
  type ChatAgent,
  type ReviewTarget,
  type SessionAction,
  type SendOptions,
  type CreateOptions,
} from '@agento/core/agent';
import {
  providers,
  type AgentHub,
  type HubSession,
  type ProviderID,
  type HubAdapter,
} from '@agento/core/hub';
import type { Frame, Session, KimiClient, ForwardedRead } from '@agento/core/kimi';
import { projectFolders, projectPath } from '@agento/core/project-folders';
import {
  parsePairingLink,
  RelayTransport,
  relayServer,
  type MobileCredentials,
  type RelaySocket,
} from '@agento/transport/protocol';
import type { RelayHost } from '@agento/transport/host';
import {
  grantedDevices,
  desktopGrant,
  canExecute,
  type ExtraRights,
  type DesktopGrant,
} from '@agento/transport/desktop-grant';

const secret = () => randomBytes(32).toString('base64url');
function receipt(row: HubSession): ForwardedRead {
  return {
    version: row.readVersion ?? 0,
    unread: !!row.unread,
    manual: row.manualUnread,
    completion: row.completionId,
    failed: row.completionFailed,
  };
}
const session = (row: HubSession): Session => ({
  id: row.remoteId,
  title: row.title,
  cwd: row.cwd,
  updated_at: row.updatedAt,
  last_prompt: row.preview,
  ...(row.delegated && {metadata:{agento_shared:true}}),
  activity: row.isRunning ? 'turn' : 'idle',
  user_message_at: row.userMessageAt,
  pending_interaction: row.pendingKind,
  unread: row.unread,
  manualUnread: row.manualUnread,
  forwardedRead: receipt(row),
});
type Call = (op: string, p: any) => Promise<any>;
type Reader = {
  interactions?: () => void;
  readVersion?: number;
  key: string;
  title: string;
  stop: () => void;
  media: DesktopMedia;
  device: string;
  suggestions?: DesktopSuggestions;
};
type Watch = {
  turns?: DesktopTurns;
  attempt?: number;
  suggestions?: boolean;
  device: string;
  id: string;
  frame: (f: Frame) => void;
  status: (s: string) => void;
};
type Target = {
  nativeHost?: boolean;
  files?: boolean;
  manage?: boolean;
  dispatch?: boolean;
  provider: ProviderID;
  targetId?: string;
  name?: string;
  online: boolean;
  write?: boolean;
  primary?: boolean;
};
// One transport per computer. Single-agent pairs keep their existing hub IDs.
const remoteKey = (pair: string, agent: Target, multi: boolean) =>
  agent.targetId
    ? pair + ':' + agent.targetId
    : (agent.primary ?? !multi)
      ? pair
      : pair + ':' + agent.provider;
function primary(scope: DesktopGrant) {
  const ids = grantedDevices(scope);
  return scope.primaryId !== undefined ? scope.primaryId : ids.length === 1 ? ids[0] : null;
}
const isLocal = (value: string): value is LocalAgentID => localAgentIDs.includes(value as LocalAgentID);
const allowed = (provider: string) => provider !== 'relay' && providers.some((d) => d.id === provider);
const targetId = (id: string) => createHash('sha256').update(id).digest('hex');
// Old grants can mix retired providers and active ones. Keep the original
// primary identity and index only the supported subset for dispatch.
function activeDevices(scope: DesktopGrant) {
  return grantedDevices(scope).filter((id) => allowed(JSON.parse(id)[0]));
}
type Link = {
  sessionWrites?: boolean;
  automation?: boolean;
  board?: boolean;
  remoteSchedules?: boolean;
  pair: MobileCredentials;
  transport: RelayTransport;
  online: boolean;
  label: string;
  agents?: Target[];
  refreshedAt?: number;
  refresh?: () => void;
  write?: boolean;
  error?: string;
};

// Authorize every route against the saved provider set on this host. Never pass
// through a client-supplied device, hub key, arbitrary method or MCP config.
export class DesktopHost {
  private readers = new Map<string, Map<string, Reader>>();
  // A paired computer opened this exact file link in the session it watches.
  delivered(key: string, path: string) {
    for (const readers of this.readers.values())
      for (const r of readers.values()) if (r.key === key && r.media.delivered.has(path)) return true;
    return false;
  }
  private watches = new Map<string, Map<string, () => void>>();
  private flows = new Map<string, Map<string, string>>();
  layout?: (keys: string[], native: boolean) => Promise<Session['layout'][]>;
  lead?: (key?: string, device?: string) => Promise<boolean>;
  pending?: (key: string) => Frame[];
  // Layout can await the desktop while syncTitles already sends a live
  // receipt. Refresh from the owning hub at delivery, never by comparing
  // version numbers across host restarts. Native DSH owns its own receipts.
  private currentSessions(device: string, items: Session[]) {
    if (device === nativeDevice.id) return items.map(item => {
      const state = this.native?.api.reading(item.id);
      return state ? { ...item, unread: state.unread, manualUnread: state.manual, forwardedRead: state } : item;
    });
    const d = this.target(device);
    const current: Session[] = [];
    for (const item of items) {
      const row = this.hub.findSession(JSON.stringify([d.provider, d.remoteId, item.id]));
      if (row?.deviceId === device) current.push({ ...session(row), layout: item.layout });
    }
    return current;
  }
  readonly index = new DesktopIndex((peer, device, items, removed) => {
    const scope = this.relay.scope(peer);
    if (!scope) return;
    const target = this.targets(scope)[activeDevices(scope).indexOf(device)];
    if (target?.online)
      this.relay.event(
        'desktop.index',
        { provider: target.provider, targetId: target.targetId, items: this.currentSessions(device, items), removed },
        peer,
      );
  });
  syncInteractions(key: string) {
    for (const [peer, readers] of this.readers) {
      if (!this.relay.scope(peer)?.dispatch) continue;
      for (const watch of readers.values()) if (watch.key === key) watch.interactions?.();
    }
  }
  private clearResources(peer: string) {
    this.flows.delete(peer);
    this.index.remove(peer);
    for (const stop of this.watches.get(peer)?.values() || []) stop();
    this.watches.delete(peer);
  }
  recordedUsage?: (row: HubSession) => unknown[];
  native?: NativeDesktop;
  automation?: (p: any) => Promise<unknown>;
  sharing?: Call;
  writeSession?: (op: SessionWrite, params: any, recheck: () => void) => Promise<any>;
  activity?: (request: object) => Promise<unknown>;
  constructor(
    private relay: RelayHost,
    private hub: AgentHub,
    private clients: Record<ProviderID, ChatAgent & Pick<HubAdapter, 'archivePage' | 'unarchive'>>,
    private command: Call,
    private prepare?: (key: string) => void,
  ) {}
  shareable() {
    const devices = this.hub.snapshot().devices;
    return (this.native ? [nativeDevice, ...devices] : devices).flatMap((d) => {
      try {
        this.target(d.id);
      } catch {
        return [];
      }
      return [
        {
          id: d.id,
          provider: d.provider,
          name: d.name,
          remote: d.id !== nativeDevice.id && !isLocal(d.provider),
        },
      ];
    });
  }
  target(deviceId: string) {
    if (deviceId === nativeDevice.id && this.native) return nativeDevice;
    const d = this.hub.device(deviceId);
    if (
      d.id !== deviceId ||
      !allowed(d.provider) ||
      d.browseOnly ||
      d.reconnecting ||
      d.offlineCache ||
      isLocal(d.provider) !== (d.remoteId === 'localhost') ||
      d.access !== 'ready' ||
      d.status !== 'online'
    )
      throw Error('请选择在线且直接接入的 Agent');
    return d;
  }
  pair(ids: unknown, write: boolean, writers?: unknown, automation = false, rights: ExtraRights = {}) {
    if (!Array.isArray(ids)) throw Error('请选择要共享的 Agent');
    const grant = desktopGrant(
      ids.map((id) => this.target(id).id),
      write,
      writers,
      automation === true,
      rights,
    );
    this.relay.pair(grant);
  }
  async update(device: string, ids: unknown, writers: unknown, automation = false, rights: ExtraRights = {}) {
    const scope = this.relay.desktopGrant(device);
    if (!scope || !Array.isArray(ids) || !Array.isArray(writers)) throw Error('请重新选择共享的 Agent');
    // Keep existing offline selections. Only a directly connected adapter may be added.
    const prior = new Set(activeDevices(scope));
    const next = desktopGrant(
      ids.map((id) => (prior.has(id) ? id : this.target(id).id)),
      false,
      writers,
      automation === true,
      rights,
    );
    next.primaryId = primary(scope);
    this.targets(next);
    await this.relay.changeDesktopGrant(device, next, (peer) => {
      this.clearResources(peer);
      const readers = this.readers.get(peer);
      for (const [reader, active] of readers || []) {
        if (
          grantedDevices(next).includes(active.device) &&
          canExecute(scope, active.device) === canExecute(next, active.device) &&
          !!scope.fileIds?.includes(active.device) === !!next.fileIds?.includes(active.device) &&
          scope.manage === next.manage &&
          scope.dispatch === next.dispatch
        )
          continue;
        readers?.delete(reader);
        active.stop();
      }
    });
  }
  private targets(scope: DesktopGrant): Target[] {
    // The hub can temporarily drop a device while restarting its local adapter.
    // Keep the original grant and the remote identity stable while it is offline.
    return activeDevices(scope).map((id) => {
      const [provider, device] = JSON.parse(id);
      const rights = {
        files: canExecute(scope, id) || !!scope.fileIds?.includes(id),
        manage: scope.manage === true,
        dispatch: scope.dispatch === true,
      };
      if (id === nativeDevice.id)
        return {
          ...rights,
          nativeHost: true,
          provider,
          targetId: targetId(id),
          primary: false,
          write: canExecute(scope, id),
          online: !!this.native,
        };
      if (isLocal(provider) !== (device === 'localhost')) throw Error('配对信息无效');
      const d = this.hub.findDevice(id);
      return {
        ...rights,
        provider,
        ...(isLocal(provider) ? {} : { targetId: targetId(id), name: d?.name }),
        primary: isLocal(provider) && primary(scope) === id,
        write: canExecute(scope, id),
        online:
          d?.access === 'ready' &&
          d.status === 'online' &&
          !d.browseOnly &&
          !d.reconnecting &&
          !d.offlineCache,
      };
    });
  }
  grants(device: string) {
    const grant = this.relay.desktopGrant(device);
    if (grant) return { agents: this.targets(grant), grant, write: grant.write };
  }
  syncTitles() {
    this.index.notify(undefined, nativeDevice.id);
    for (const [peer, readers] of this.readers) {
      for (const [reader, watch] of readers) {
        const row = this.hub.findSession(watch.key);
        if (!row || row.deviceId !== watch.device) continue;
        if (watch.readVersion !== row.readVersion) {
          watch.readVersion = row.readVersion;
          this.relay.event(
            'desktop',
            {
              reader,
              frame: {
                type: 'read_state',
                session_id: row.remoteId,
                unread: !!row.unread,
                forwardedRead: receipt(row),
              },
            },
            peer,
          );
        }
        if (row.title === watch.title) continue;
        watch.title = row.title;
        this.relay.event(
          'desktop',
          { reader, frame: { type: 'session.title', session_id: row.remoteId, title: row.title } },
          peer,
        );
      }
    }
  }
  leave(peer: string) {
    this.clearResources(peer);
    const readers = this.readers.get(peer);
    this.readers.delete(peer);
    for (const reader of readers?.values() || []) reader.stop();
  }
  async request(peer: string, op: string, p: any) {
    const scope = this.relay.scope(peer);
    if (!scope) throw Error('未获得电脑配对权限');
    if (op === 'unlink') return this.relay.unlinkDesktop(peer);
    if (op === 'unwatchFile') {
      this.watches.get(peer)?.get(p.watch)?.();
      return;
    }
    if (op === 'unwatch') {
      const readers = this.readers.get(peer);
      readers?.get(p.reader)?.stop();
      readers?.delete(p.reader);
      return;
    }
    const ids = activeDevices(scope);
    const agents = this.targets(scope);
    if (op === 'info')
      return {
        name: hostname(),
        protocol: 2,
        sessionWrites: this.writeSession ? 1 : 0,
        board: scope.board === true,
        remoteSchedules: scope.remoteSchedules === true,
        ...(scope.automation && { automation: true }),
        agents,
        write: scope.write,
        ...(agents.length === 1 && { provider: agents[0].provider }),
      };
    if (op === 'automation') {
      if (scope.automation !== true || !this.automation) throw Error('此电脑未获自动化管理权限');
      if (typeof p.action !== 'string' || (p.action.startsWith('board.') && !scope.board))
        throw Error('此电脑未获看板管理权限');
      return this.automation(p);
    }
    const target = p.provider ?? (agents.length === 1 ? agents[0].provider : undefined);
    const index = agents.findIndex((a) => a.provider === target && a.targetId === p.targetId);
    if (index < 0) throw Error('此配对未共享所选 Agent');
    const d = this.target(ids[index]);
    const write = agents[index].write === true;
    const files = agents[index].files === true;
    const rights = { write, files, manage: scope.manage === true };
    const dispatch = write && scope.dispatch === true;
    const native = d.id === nativeDevice.id ? this.native : undefined;
    const api: (typeof this.clients)[ProviderID] = native?.api ?? this.clients[d.provider];
    if (op === 'schedule') {
      if (native || d.provider !== 'deepseek' || !scope.automation || !scope.remoteSchedules || !write)
        throw Error('请为此 DSH 开启执行及 DSH Web 定时任务管理权限');
      return (api as import('@agento/core/dsh-remote').DSHRemoteClient).schedule(
        d.remoteId,
        p.method,
        p.request,
      );
    }
    if (native && op === 'archives') return native.list(op === 'archives');
    if (native && write && op === 'restoreArchive') {
      if (!(await native.list(true)).items.some((r) => r.id === p.id)) throw Error('找不到这条归档');
      await native.api.unarchive(d.remoteId, p.id);
      return null;
    }
    if (op === 'archives') {
      if (!api.archivePage) throw Error('该 Agent 未提供归档列表');
      return api.archivePage(d.remoteId, p.cursor);
    }
    if (op === 'restoreArchive' && write) {
      if (!api.unarchive || typeof p.id !== 'string' || !p.id.trim()) throw Error('该 Agent 无法恢复此归档');
      const result = await api.unarchive(d.remoteId, p.id);
      if (result && result.id !== p.id) throw Error('恢复的会话与原会话不匹配');
      if (result) this.hub.upsert(d, result);
      else await this.hub.loadDevice(d.id);
      return result ?? null;
    }
    if (op === 'sessions') {
      // Keep provider cursors private to the host. Each response is the
      // merged view, so another viewer advancing a page cannot skip rows.
      if (p.cursor === 'more') await this.hub.loadMore([d.id]);
      const read = async () => {
        this.target(d.id);
        const items: Session[] = native
          ? (await native.list(false)).items
          : this.hub
              .snapshot({ includeMirrors: true })
              .sessions.filter((row) => row.deviceId === d.id)
              .map(session);
        if (this.layout && p.index === 1) {
          const layout = await this.layout(
            items.map((item) => (native ? item.id : JSON.stringify([d.provider, d.remoteId, item.id]))),
            !!native,
          );
          items.forEach((item, i) => {
            item.layout = layout[i];
          });
        }
        return items;
      };
      const rows = await read();
      if (!activeDevices(this.relay.scope(peer) ?? { deviceIds: [], write: false }).includes(d.id))
        throw Error('共享已撤销');
      const items = p.index === 1 ? this.currentSessions(d.id, rows) : rows;
      if (p.index === 1) this.index.subscribe(peer, d.id, read, items);
      const more = !native && this.hub.listingIncomplete(d.id);
      return { items, has_more: more, ...(more && { next_page_token: 'more' }) };
    }
    if (op === 'models' && agentProfile(d).protocol === 'kimi')
      return this.command('deviceModels', { id: d.id });
    if (op === 'cloudProjects' && write && d.provider === 'opencode-web')
      return this.command('cloudProjects', { deviceId: d.id });
    if (op === 'quota' && write && api.quota) {
      const { windows, balances, source, plan, note } = await api.quota(d.remoteId);
      return { windows, balances, source, plan, note };
    }
    if (op === 'createWorkspace' && write && native) {
      const path = projectPath(p.path);
      return this.command('createLocalWorkspace', { path });
    }
    if (op === 'createWorkspace' && write && !native)
      return this.command('createWorkspace', { deviceId: d.id, path: projectPath(p.path) }).then(() => null);
    if (op === 'canLead' && !p.id) return dispatch && !native && !!(await this.lead?.(undefined, d.id));
    if (op === 'options') {
      const options = native
        ? { ...(await native.api.deviceOptions()), workspace: true }
        : await this.command('deviceOptions', { id: d.id, refresh: p.refresh });
      return {
        ...options,
        goal: write && (options.goal ?? agentProfile(d).goal),
        ...(native && { multiProject: write && (await native.multi()) }),
        dispatch: dispatch && !native && !!(await this.lead?.(undefined, d.id)),
        ...(!write && { actions: [], note: '此配对仅可浏览会话' }),
      };
    }
    if (write) {
      if(op==='setupTaskTools' && !native){
        return this.command('setupTaskTools',{deviceId:d.id,verifyOnly:!rights.manage});
      }
      if (op === 'workspaces' && api.namedWorkspaces) return api.namedWorkspaces(d.remoteId);
      if (op === 'folders') {
        if (!native && !isLocal(d.provider)) {
          if (!api.projectFolders) throw Error('远程设备未提供项目目录');
          return api.projectFolders(d.remoteId, p.path);
        }
        const path = projectPath(p.path ?? homedir());
        return projectFolders(
          path,
          (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name),
        );
      }
      if (native && op === 'permissions') return (await native.api.deviceOptions()).permissions ?? [];
      if (
        op === 'create' &&
        p.dispatch === true &&
        (!dispatch || native || !(await this.lead?.(undefined, d.id)))
      )
        throw Error('当前设备未授权调度或未连接 MCP');
      if (native && op === 'create') {
        return native.create(projectPath(p.cwd), p.additionalDirs, p.model, p.permission);
      }
      if (op === 'permissions')
        return (
          api.workspacePermissions?.(d.remoteId, projectPath(p.cwd)) ??
          (await this.command('deviceOptions', { id: d.id })).permissions ??
          []
        );
      if (op === 'create')
        return session(
          await this.command('create', {
            forwarded: true,
            sharedTool: p.sharedTool===true,delegated:p.delegated===true,
            dispatch: p.dispatch === true,
            deviceId: d.id,
            cwd: !p.cwd && agentProfile(d).projectOptional ? '' : projectPath(p.cwd),
            permission: p.permission,
            workspaceName: p.workspaceName,
            workspaceId: p.workspaceId,
            additionalDirs: p.additionalDirs,
            model: p.model,
          }),
        );
      if (op==='releaseWorktree' && this.sharing && !native)return this.sharing(op,{peer,deviceId:d.id,lease:p.lease});
      if ((op === 'sharingOptions' || op === 'newWorktree') && this.sharing && !native) {
        const resume = p.resume && this.hub.session(JSON.stringify([d.provider, d.remoteId, p.resume.id]));
        if (p.resume && (!resume || resume.deviceId !== d.id || resume.cwd !== p.resume.cwd))
          throw Error('共享会话或工作区已变化');
        const result = await this.sharing(op, {
          ...(resume && {
            resume: { key: resume.id, cwd: resume.cwd, additionalDirs: p.resume.additionalDirs },
          }),
          deviceId: d.id,
          cwd: projectPath(p.cwd),
          model: p.model,
          permission: p.permission,
          additionalDirs: p.additionalDirs,
          includeSkills: p.includeSkills === true,
          temporary:p.temporary===true,peer,
        });
        return result.row ? { ...result, row: session(result.row) } : result;
      }
    }
    const fileRead =
      files &&
      ['read', 'directory', 'sessionImage', 'attachment', 'git', 'delivery', 'watchFile'].includes(op);
    const detail = op === 'activity' && ['activity', 'child', 'parent'].includes(p.request?.action);
    const nativeRead = op === 'native' && permittedNative(p.request?.op, false, files, false);
    if (
      !write &&
      !fileRead &&
      !detail &&
      !nativeRead &&
      !['watch', 'older', 'caps', 'controls', 'recordedUsage'].includes(op)
    )
      throw Error('此配对仅可浏览会话');
    const row = native
      ? await native.row(p.id)
      : this.hub.session(JSON.stringify([d.provider, d.remoteId, p.id]));
    if (native && JSON.stringify(this.relay.scope(peer)) !== JSON.stringify(scope))
      throw Error('共享权限已变更');
    if (row.deviceId !== d.id || row.remoteId !== p.id) throw Error('会话与配对设备不匹配');
    const id = row.remoteId;
    if(write && !native && (op==='finishTaskTool'||op==='resumeTaskTools'))
      return this.command(op,{key:row.id,messageId:p.messageId,sharedPeer:peer});
    if (p.sessionWrite === 1) {
      if (!write || native || !this.writeSession || !isSessionWrite(op)) throw Error('未开放该会话操作');
      const args = hostWrite(op, row.id, p.input, p.lead === true, dispatch);
      if(op==='send' && p.input?.sharedRights)Object.assign(args,{sharedRights:p.input.sharedRights,sharedPeer:peer});
      const result = await this.writeSession(op, args, () => {
        if (JSON.stringify(this.relay.scope(peer)) !== JSON.stringify(scope)) throw Error('共享权限已变更');
        this.target(d.id);
      });
      return result?.origin ? { origin: result.origin } : null;
    }
    if (op === 'recordedUsage') return native ? [] : (this.recordedUsage?.(row) ?? []);
    if (op === 'canLead') return dispatch && !native && !!(await this.lead?.(row.id, d.id));
    if (op === 'mcpStatus') {
      if (native) return { supported: false, servers: [], dispatch: false };
      const status = await this.command('mcpStatus', { key: row.id });
      return { ...status, dispatch: dispatch && status.dispatch };
    }
    if (op === 'watchFile' && api.watchFiles) {
      const { watch } = p;
      const watches = this.watches.get(peer) ?? new Map<string, () => void>();
      if (typeof watch !== 'string' || watch.length > 100 || watches.has(watch) || watches.size >= 128)
        throw Error('文件订阅无效');
      this.watches.set(peer, watches);
      const signal = (closed: boolean) => {
        if (this.watches.get(peer) === watches && watches.has(watch))
          this.relay.event('desktop.file', { watch, closed }, peer);
      };
      const path = artifactPath(row.cwd, p.path);
      let stop: (() => Promise<void>) | undefined;
      const release = () => {
        signal(true);
        watches.delete(watch);
        void stop?.().catch(() => {});
      };
      watches.set(watch, release);
      try {
        stop = await api.watchFiles(
          d.remoteId,
          row.cwd,
          path,
          randomUUID(),
          () => signal(false),
          release,
          id,
        );
        if (watches.get(watch) !== release) await stop();
      } catch (e) {
        watches.delete(watch);
        throw e;
      }
      return;
    }
    if (op === 'delivery' && d.provider === 'codex' && api.readFile && codexDeliveryPath(p.path)) {
      const delivered = [...(this.readers.get(peer)?.values() || [])].some(
        (r) => r.key === row.id && r.media.delivered.has(p.path),
      );
      if (!delivered) throw Error('此文件不属于当前对话');
      const file = await api.readFile(d.remoteId, id, p.path, '/' + p.path.split('/')[1]);
      return { ...file, path: p.path };
    }
    if (op === 'readState') {
      if (typeof p.read !== 'boolean' || !Number.isSafeInteger(p.version) || p.version < 0)
        throw Error('无效的已读回执');
      const acknowledge = p.read && p.acknowledge === true;
      if (native) return native.mark(id, p.version, p.read, acknowledge);
      if (p.read && ((row.readVersion ?? 0) !== p.version || row.completionId !== p.completion ||
          (acknowledge && row.manualUnread))) return { stale: true };
      const result = await this.command('readState', { key: row.id, read: p.read, readVersion: p.version, acknowledge });
      // Kimi and other providers without native receipts still persist the
      // acknowledgement in the host hub. Never reuse a receiver-side version.
      const current = this.hub.findSession(row.id);
      return { synced: !result?.stale && current?.unread === !p.read, stale: result?.stale };
    }
    if (op === 'terminals' && agentProfile(d).protocol === 'codex') {
      if (p.cursor != null && (typeof p.cursor !== 'string' || p.cursor.length > 4096))
        throw Error('终端分页无效');
      return (api as CodexClient).terminals(d.remoteId, id, p.cursor);
    }
    if (!native && op === 'activity' && this.activity)
      return this.activity({ ...activityRequest(p.request), key: row.id });
    if (op === 'suggestions') {
      const reader = this.readers.get(peer)?.get(p.reader);
      if (!reader || reader.device !== d.id || reader.media.session !== id)
        throw Error('输入建议与会话不匹配');
      reader.suggestions?.enable(p.enabled === true);
      return;
    }
    if (op === 'watch') {
      if (!native) this.prepare?.(row.id);
      const reader = p.reader;
      const readers = this.readers.get(peer) ?? new Map<string, Reader>();
      const media = new DesktopMedia(id, d.provider === 'deepseek');
      if (typeof reader !== 'string' || reader.length > 64 || readers.size >= 64 || readers.has(reader))
        throw Error('会话订阅无效');
      this.readers.set(peer, readers);
      let retired = false;
      const push = (value: object) => {
        if (!retired && this.readers.get(peer) === readers)
          this.relay.event('desktop', { reader, ...value }, peer);
      };
      const suggestions =
        write && (api.setSuggestions || api.predictPrompt)
          ? new DesktopSuggestions(
              api,
              id,
              agentProfile(d).settleMs ?? 0,
              (frame) => push({ frame }),
              d.remoteId,
            )
          : undefined;
      const sync = p.turnDelta === 1 && agentProfile(d).protocol === 'codex' ? new DesktopTurns() : undefined;
      const progressive = !!sync && p.detailDelta === 1;
      const releaseApproval = native ? native.listen(id, write) : undefined;
      let unsubscribe: () => void;
      try {
        unsubscribe = api.watch(
          d.remoteId,
          id,
          (f) => {
            if (retired || f.session_id !== id || (!write && f.type === 'interaction')) return;
            // A peer may be the only viewer. No local pool listener will
            // update the host's index when an external writer advances.
            if (!native && (!f.agent_id || f.agent_id === 'main')) {
              if (f.type === 'turn.ended' || f.type === 'read_state') this.hub.observeReading(row.id, f);
              if (f.type === 'read_state') return; // syncTitles sends the versioned receipt once.
              if (f.type === 'turns' && f.turns?.length && (f.history_replay !== false || f.latest_page))
                this.hub.activity(row.id, f.turns.at(-1).status === 'running');
              if (!f.history_replay && (f.type === 'turn.started' || f.type === 'turn.ended'))
                this.hub.activity(row.id, f.type === 'turn.started');
            }
            if (f.type === 'capabilities') {
              const view = desktopCapabilities(api, row, f.capabilities, rights);
              const capabilities = write
                ? { ...view, canAuthorize: rights.manage }
                : {
                    ...noCapabilities(),
                    readOnly: '此配对仅可浏览会话',
                    ...(files && {
                      workspaceFiles: view.workspaceFiles,
                      workspaceDiff: view.workspaceDiff,
                      nativeActions: view.nativeActions,
                    }),
                  };
              return push({ frame: { type: 'capabilities', session_id: id, capabilities } });
            }
            if (!write && f.type === 'read_only') return;
            if (files) media.frame(f);
            suggestions?.frame(f);
            if (f.type === 'prompt_suggestion') return;
            const event = sync ? sync.encode(f, progressive) : { frame: f };
            if (event) push(event);
          },
          (status) => {
            if (status !== '已连接') suggestions?.clear();
            push({ status });
          },
          progressive,
        );
      } catch (error) {
        releaseApproval?.();
        throw error;
      }
      const stopFollowing = api.followExternal?.(d.remoteId, id);
      const stop = () => {
        retired = true;
        stopFollowing?.();
        releaseApproval?.();
        suggestions?.enable(false);
        unsubscribe();
      };
      if (this.readers.get(peer) !== readers) return stop();
      let pending = new Set<string>();
      const interactions = () => {
        if (!dispatch || native) return;
        const frames = this.pending?.(row.id) ?? [];
        for (const frame of frames)
          if (!pending.delete(frame.interaction_id)) push({ frame: { ...frame, session_id: id } });
        for (const interaction_id of pending)
          push({ frame: { type: 'interaction', status: 'answered', interaction_id, session_id: id } });
        pending = new Set(frames.map((f) => f.interaction_id));
      };
      interactions();
      readers.set(reader, {
        interactions,
        key: row.id,
        title: row.title,
        readVersion: row.readVersion,
        stop,
        media,
        device: d.id,
        suggestions,
      });
      suggestions?.enable(p.suggestions === true);
      return;
    }
    if (op === 'older') {
      const page = await api.older(d.remoteId, id, p.agent, p.ordinal);
      if (files)
        for (const { media, device } of this.readers.get(peer)?.values() || [])
          if (device === d.id && media.session === id) media.page(page.turns);
      return page;
    }
    if (native && op === 'activity' && p.request?.action === 'child')
      return native.api.childHistory(d.remoteId, id, p.request.child, p.request.cursor);
    if (op === 'caps' || op === 'controls') {
      if (!write && !files) return { ...noCapabilities(), readOnly: '此配对仅可浏览会话' };
      const caps = await ((op === 'controls' && api.controls) || api.capabilities)?.call(
        api,
        d.remoteId,
        id,
        row.cwd,
      );
      const available = desktopCapabilities(api, row, caps || noCapabilities(), rights);
      if (!write)
        return {
          ...noCapabilities(),
          readOnly: '此配对仅允许查看对话和文件',
          workspaceFiles: available.workspaceFiles,
          workspaceDiff: available.workspaceDiff,
          nativeActions: available.nativeActions,
        };
      return {
        ...available,
        ...(native && { workspaceFiles: !!caps?.workspaceFiles }),
        canLead: dispatch && !native && !!(await this.lead?.(row.id, d.id)),
        canAuthorize: scope.manage === true,
      };
    }
    if (!write && !fileRead && op !== 'native') throw Error('此配对仅可浏览会话');
    if (op === 'sessionImage' && agentProfile(d).protocol === 'codex')
      return (api as CodexClient).readSessionImage(d.remoteId, id, p.path);
    if (op === 'attachment' && ['kimi', 'dsh'].includes(agentProfile(d).protocol)) {
      for (const { media, device } of this.readers.get(peer)?.values() || []) {
        if (device !== d.id || media.session !== id) continue;
        const image = media.image(p.turn, p.item, p.fileId);
        if (image !== undefined && d.provider === 'deepseek')
          return (api as import('@agento/core/dsh-remote').DSHRemoteClient).readAttachment(id, p.fileId);
        if (image !== undefined)
          return (api as KimiClient).readAttachment(d.remoteId, p.fileId, image ? id : undefined);
      }
      throw Error('当前对话没有此附件');
    }
    if (native) {
      if (op === 'activity' && p.request?.action === 'job') return native.job(id, p.request);
      if (op === 'directory') return native.directory(id, row.cwd, p.path);
      if (op === 'read') return native.read(id, p.path, row.cwd);
      if (op === 'action' && ['fork', 'rename', 'archive'].includes(p.action)) {
        const result = await native.api.sessionAction(d.remoteId, id, p.action, p.value);
        return result && native.remember(result);
      }
      if (op === 'send' || op === 'steer') {
        const { model, permission, effort, attachments, skill, goal, plan } = p.options || {};
        return native.api[op](d.remoteId, id, p.text, p.messageId, {
          model,
          permission,
          effort,
          skill,
          goal,
          plan,
          attachments: op === 'send' ? attachments : (p.attachments ?? attachments),
        });
      }
      if (op === 'abort') return native.api.abort(d.remoteId, id);
      if (op === 'answer') return native.api.answer(d.remoteId, id, p.interaction, p.body);
      if (op === 'compact') return native.api.compact(d.remoteId, id, p.instruction);
      if (!['native', 'goal'].includes(op)) throw Error('未开放此 DSH 转发操作');
    }
    if (op === 'steer' && p.lead === true && !dispatch) throw Error('调度权限已撤销');
    const action = desktopAction(op);
    if (action) {
      const req = p.request;
      if (op === 'native' && ['oauth', 'authComplete', 'authCancel'].includes(req?.op)) {
        if (!write || !rights.manage) throw Error('请在主机允许管理 Agent 授权');
        const flows = this.flows.get(peer) ?? new Map<string, string>();
        this.flows.set(peer, flows);
        if (req.op === 'oauth') {
          if (!(await api.mcpStatus?.(d.remoteId, id))?.some((s) => s.name === req.id))
            throw Error('无效的 MCP 服务');
        } else if (!req.id || flows.get(row.id) !== req.id) throw Error('授权已失效');
        const value: any = await action({ api, row, command: this.command, rights }, p);
        if (req.op === 'oauth' && value?.flow_id) flows.set(row.id, value.flow_id);
        else flows.delete(row.id);
        return value;
      }
      return action({ api, row, command: this.command, rights }, p);
    }
    if (op === 'git' && api.workspaceDiff) return api.workspaceDiff(d.remoteId, row.cwd, id, !!p.forge);
    if (op === 'read') return this.command('artifact', { key: row.id, path: p.path });
    if (op === 'send') {
      if (p.lead === true && !dispatch) throw Error('调度权限已撤销');
      const sent = await this.command('send', {
        key: row.id,
        text: p.text,
        messageId: p.messageId,
        delegated: !dispatch || p.lead !== true,
        trackOrigin: true,
        options: {
          ...promptOptions(p.options),
          skill: p.options?.skill,
          replyTurnId: p.options?.replyTurnId,
        },
      });
      if (sent?.origin)
        return agentProfile(row).protocol === 'kimi'
          ? { prompt_id: sent.origin }
          : { turn: { id: sent.origin } };
      return;
    }
    if (op === 'answer' && dispatch && p.interaction?.startsWith('remote-task:')) {
      const frame = this.pending?.(row.id).find((f) => f.interaction_id === p.interaction);
      if (!frame || approvalIdentity(frame.request) !== p.expected) throw Error('调度请求已变化');
      return this.command('answer', { key: row.id, interaction: p.interaction, body: p.body });
    }
    if (op === 'answer')
      return this.command('answer', {
        key: row.id,
        interaction: p.interaction,
        body: p.body,
        expected: p.expected,
        delegated: true,
      });
    if (op === 'abort') return api.abort(d.remoteId, id);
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
  private files = new Map<string, { peer: string; changed: () => void; closed: () => void }>();
  private closeFiles(peer: string) {
    for (const [id, file] of this.files)
      if (file.peer === peer) {
        this.files.delete(id);
        file.closed();
      }
  }
  canReadOffline(device: string) {
    const link = this.links.get(forwardingPeer(device));
    return !!link?.agents?.some((a) => remoteKey(link.pair.deviceId, a, link.agents!.length > 1) === device);
  }
  seed(devices: import('@agento/core/hub').HubDevice[]) {
    for (const d of devices) {
      if (d?.provider !== 'relay' || !d.hostName || !allowed(d.hostName) || typeof d.remoteId !== 'string')
        continue;
      const peer = forwardingPeer(d.remoteId),
        link = this.links.get(peer);
      if (!link || link.online || link.error) continue;
      const suffix = d.remoteId.slice(peer.length + 1);
      const a: Target = {
        provider: d.hostName as ProviderID,
        primary: !suffix,
        online: false,
        write: false,
        ...(!isLocal(d.hostName) && { targetId: suffix }),
      };
      if (!isLocal(d.hostName) && !/^[a-f0-9]{64}$/.test(suffix)) continue;
      if (remoteKey(peer, a, true) !== d.remoteId || this.canReadOffline(d.remoteId)) continue;
      (link.agents ??= []).push(a);
    }
  }
  constructor(
    private io: {
      socket: (url: string) => RelaySocket;
      load: () => Promise<MobileCredentials[] | null>;
      save: (pairs: MobileCredentials[]) => Promise<void>;
      pair: (ticket: string, name: string) => Promise<any>;
      changed: (removed?: string[]) => void;
      self: () => string | undefined;
      index?: (device: string, items: Session[], removed: string[]) => void;
    },
  ) {}
  async restore() {
    if (!this.initialized) {
      const pairs = await this.io.load();
      for (const pair of pairs || [])
        if (pair.server === relayServer() && !this.links.has(pair.deviceId)) this.connect(pair);
      this.initialized = true;
    }
    return this.links.size > 0;
  }
  list() {
    return [...this.links].map(
      ([id, { label, online, error, agents, write, automation, board, remoteSchedules }]) => ({
        board,
        remoteSchedules,
        automation,
        id,
        label,
        online,
        error,
        agents,
        provider: agents?.length === 1 ? agents[0].provider : undefined,
        write,
      }),
    );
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
    const link = this.links.get(id);
    if (!link) throw Error('配对不存在');
    await this.io.save([...this.links.values()].filter((l) => l.pair.deviceId !== id).map((l) => l.pair));
    this.links.delete(id);
    this.closeFiles(id);
    // Best effort for peers that support unlink. Older or offline hosts
    // cannot acknowledge it. The local credential is already gone.
    if (link.online) {
      const timer = setTimeout(() => link.transport.stop(), 1200);
      void link.transport
        .request('unlink')
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer);
          link.transport.stop();
        });
    } else link.transport.stop();
    for (const [key, w] of this.readers) if (forwardingPeer(w.device) === id) this.readers.delete(key);
  }
  suspend() {
    for (const link of this.links.values()) link.transport.stop();
    for (const id of this.links.keys()) this.closeFiles(id);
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
      if (!l?.online || l.transport !== transport) return;
      l.online = false;
      this.closeFiles(deviceId);
      for (const w of this.readers.values()) if (forwardingPeer(w.device) === deviceId) w.status('正在重连');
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
        if (l?.transport === transport) {
          l.error = '配对已撤销';
          const removed = (l.agents || []).map((a) => remoteKey(deviceId, a, l.agents!.length > 1));
          l.agents = [];
          l.automation = l.write = false;
          this.io.changed(removed);
        }
      },
      message: (m) => {
        const link = this.links.get(deviceId);
        if (!link || link.transport !== transport) return;
        if (m.type === 'host' || (m.type === 'event' && m.event === 'desktop.grant')) {
          if (m.type === 'host' && !m.online) return offline();
          clearTimeout(retry);
          const current = ++generation;
          const valid = () => current === generation && this.links.get(deviceId) === link;
          let pending = false;
          const discover = () => {
            if (!valid() || pending) return;
            pending = true;
            clearTimeout(retry);
            void transport
              .request('info')
              .then((data) => {
                if (!valid()) return;
                const advertised = data?.agents ?? [{ provider: data?.provider, online: true }];
                const agents: Target[] = Array.isArray(advertised)
                  ? advertised
                      .filter((a) => allowed(a?.provider))
                      .map((a) => ({ ...a, primary: a.primary ?? advertised.length === 1 }))
                  : [];
                if (
                  !Array.isArray(agents) ||
                  (!agents.length && data.automation !== true) ||
                  agents.some(
                    (a) =>
                      !allowed(a?.provider) ||
                      (isLocal(a.provider)
                        ? a.targetId !== undefined
                        : typeof a.targetId !== 'string' || !/^[a-f0-9]{64}$/.test(a.targetId)) ||
                      (a.name !== undefined && typeof a.name !== 'string') ||
                      typeof a.online !== 'boolean' ||
                      (a.write !== undefined && typeof a.write !== 'boolean') ||
                      (a.primary !== undefined && typeof a.primary !== 'boolean'),
                  ) ||
                  agents.filter((a) => a.primary).length > 1 ||
                  new Set(agents.map((a) => a.targetId || a.provider)).size !== agents.length
                )
                  throw Error('请使用电脑专用配对码');
                link.refreshedAt = Date.now();
                const prior = link.agents ?? [];
                const previous = link.online ? prior : undefined;
                const previousWrite = link.write;
                const changed =
                  !previous ||
                  link.error ||
                  link.label !== data.name ||
                  link.write !== (data.write === true) ||
                  link.automation !== (data.automation === true) ||
                  link.remoteSchedules !== (data.remoteSchedules === true) ||
                  link.board !== (data.board === true) ||
                  JSON.stringify(agents) !== JSON.stringify(previous);
                link.sessionWrites = data.sessionWrites === 1;
                link.agents = agents;
                link.label = data.name;
                link.write = data.write === true;
                link.automation = data.automation === true;
                link.remoteSchedules = data.remoteSchedules === true;
                link.board = data.board === true;
                link.online = true;
                link.error = undefined;
                if (!changed && m.event !== 'desktop.grant') return;
                const retained = new Set(agents.map((a) => remoteKey(deviceId, a, agents.length > 1)));
                const removed = prior
                  .map((a) => remoteKey(deviceId, a, prior.length > 1))
                  .filter((id) => !retained.has(id));
                this.io.changed(removed);
                for (const [reader, w] of this.readers) {
                  if (removed.includes(w.device)) {
                    this.readers.delete(reader);
                    w.status('此 Agent 已停止共享');
                    continue;
                  }
                  const agent = agents.find((a) => remoteKey(deviceId, a, agents.length > 1) === w.device);
                  if (!agent) continue;
                  const old = previous?.find(
                    (a) => a.provider === agent.provider && a.targetId === agent.targetId,
                  );
                  const wasOnline = old?.online;
                  const changedAccess =
                    old?.files !== agent.files ||
                    old?.manage !== agent.manage ||
                    old?.dispatch !== agent.dispatch ||
                    (old?.write ?? previousWrite) !== (agent.write ?? link.write);
                  if (agent.online && (!wasOnline || changedAccess)) this.subscribe(reader, w);
                  if (!agent.online && wasOnline) {
                    void this.call(w.device, 'unwatch', { reader }).catch(() => {});
                    w.status('正在重连');
                  }
                }
              })
              .catch((e) => {
                if (!valid()) return;
                link.error = e.message;
                // A stale grant must not leave writers active. A new connection
                // also releases the host's subscriptions before we replay them.
                if (link.online) return transport.reconnect();
                retry = setTimeout(discover, 10000);
                retry.unref();
              })
              .finally(() => {
                pending = false;
              });
          };
          link.refresh = discover;
          discover();
        }
        if (m.type === 'event' && link.online && m.event === 'sync.failed') return transport.reconnect();
        if (m.type === 'event' && link.online && m.event === 'desktop.index') {
          const a = link.agents?.find(
            (a) => a.provider === m.data.provider && a.targetId === m.data.targetId,
          );
          if (a?.online && Array.isArray(m.data.items) && Array.isArray(m.data.removed))
            this.io.index?.(remoteKey(deviceId, a, link.agents!.length > 1), m.data.items, m.data.removed);
        }
        if (m.type === 'event' && m.event === 'desktop.file') {
          const file = this.files.get(m.data.watch);
          if (file?.peer === deviceId) {
            if (m.data.closed) {
              this.files.delete(m.data.watch);
              file.closed();
            } else file.changed();
          }
        }
        if (m.type === 'event' && m.event === 'desktop') {
          const w = this.readers.get(m.data.reader);
          if (!link.online || !w || forwardingPeer(w.device) !== deviceId) return;
          const frame = m.data.frame || m.data.header;
          if (frame?.session_id === w.id) {
            let restored;
            try {
              restored = w.turns?.receive(frame, m.data.patch, m.data.detail) ?? frame;
            } catch {
              return transport.reconnect();
            }
            w.frame(restored);
          }
          if (typeof m.data.status === 'string') w.status(m.data.status);
        }
      },
    });
    this.links.set(deviceId, { transport, pair, online: false, label: pair.hostName });
    transport.start();
  }
  async devices() {
    const devices = [];
    for (const [id, link] of this.links) {
      if (link.online && Date.now() - (link.refreshedAt ?? 0) > 5000) link.refresh?.();
      const targets = link.agents || [];
      for (const a of targets)
        devices.push({
          device_id: remoteKey(id, a, targets.length > 1),
          nativeHost: a.nativeHost,
          fileAccess: a.files,
          browseOnly: !(a.write ?? link.write),
          alias: a.name ? link.label + ' · ' + a.name : link.label,
          host_name: a.provider,
          status: link.online && a.online ? 'online' : 'offline',
        });
    }
    return { devices };
  }
  async automation(peer: string, input: object) {
    const link = this.links.get(peer);
    if (!link?.online || !link.automation) throw Error('电脑离线或未授权管理自动化');
    return link.transport.request('automation', input);
  }
  canForwardWrites(device: string) {
    const id = forwardingPeer(device),
      link = this.links.get(id);
    return (
      !!link?.sessionWrites &&
      !!link.agents?.some((a) => !a.nativeHost && remoteKey(id, a, link.agents!.length > 1) === device)
    );
  }
  forwardWrite(device: string, id: string, method: SessionWrite, params: any, lead: boolean) {
    // Only the host maps wire options to its own session. No second options schema here.
    const { key: _localKey, ...input } = params;
    return this.call(device, method, { sessionWrite: 1, id, input, lead });
  }
  async call(device: string, method: string, params: object = {}) {
    const id = forwardingPeer(device);
    const link = this.links.get(id);
    if (!link?.online) throw Error('远程电脑未连接');
    const agents = link.agents || [];
    const agent = agents.find((a) => remoteKey(id, a, agents.length > 1) === device);
    if (!agent?.online && method !== 'unwatch') throw Error('该电脑上的 Agent 未连接');
    return link.transport.request(method, {
      ...params,
      provider: agent?.provider,
      targetId: agent?.targetId,
    });
  }
  terminals(device: string, id: string, cursor?: string) {
    return this.call(device, 'terminals', { id, cursor });
  }
  archivePage(device: string, cursor?: string) {
    return this.call(device, 'archives', { cursor });
  }
  unarchive(device: string, id: string) {
    return this.call(device, 'restoreArchive', { id });
  }
  sessions(device: string, cursor?: string) {
    return this.call(device, 'sessions', { cursor, index: 1 });
  }
  async markReceipt(device: string, id: string, read: boolean, state: ForwardedRead, acknowledge = false) {
    return this.call(device, 'readState', { id, read, version: state.version, completion: state.completion, acknowledge });
  }
  deviceOptions(device: string, refresh = false) {
    return this.call(device, 'options', { refresh });
  }
  workspacePermissions(device: string, cwd: string) {
    return this.call(device, 'permissions', { cwd });
  }
  quota(device: string) {
    return this.call(device, 'quota');
  }
  createWorkspace(device: string, path: string) {
    return this.call(device, 'createWorkspace', { path });
  }
  mcpStatus(device: string, id: string) {
    return this.call(device, 'mcpStatus', { id }).then((r) => r.servers);
  }
  async watchFiles(
    device: string,
    _cwd: string,
    path: string,
    watch: string,
    changed: () => void,
    closed: () => void,
    id?: string,
  ) {
    this.files.set(watch, { peer: forwardingPeer(device), changed, closed });
    try {
      await this.call(device, 'watchFile', { id, path, watch });
    } catch (e) {
      this.files.delete(watch);
      throw e;
    }
    return async () => {
      if (this.files.delete(watch)) await this.call(device, 'unwatchFile', { watch }).catch(() => {});
    };
  }
  projectFolders(device: string, path?: string) {
    return this.call(device, 'folders', { path });
  }
  createSession(device: string, cwd: string, options: CreateOptions = {}) {
    return this.call(device, 'create', {
      cwd,
      model: options.model,
      permission: options.permission,
      workspaceName: options.workspaceName,
      workspaceId: options.workspaceId,
      additionalDirs: options.workspaceRoots?.slice(1),
      dispatch: options.remoteTools === true,
      ...(options.taskTool && {sharedTool:true}),
      ...(options.sharedSession && {delegated:true}),
    });
  }
  namedWorkspaces(device: string) {
    return this.call(device, 'workspaces');
  }
  directory(device: string, _cwd: string, path: string, id?: string) {
    return this.call(device, 'directory', { id, path });
  }
  native(device: string, id: string, _cwd: string, request: NativeRequest) {
    return this.call(device, 'native', { id, request });
  }
  lastCompletedTurn(device: string, id: string) {
    return this.call(device, 'lastCompletedTurn', { id });
  }
  goal(device: string, id: string, objective?: string) {
    return this.call(device, 'goal', { id, objective });
  }
  review(device: string, id: string, target: ReviewTarget, detached?: boolean) {
    return this.call(device, 'review', { id, target, detached });
  }
  compact(device: string, id: string, instruction?: string) {
    return this.call(device, 'compact', { id, instruction });
  }
  steer(device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    const { attachments, replyTurnId, lead, ...rest } = options ?? {};
    return this.call(device, 'steer', {
      id,
      text,
      messageId,
      attachments,
      replyTurnId,
      lead: lead === true,
      options: rest,
    });
  }
  async revert(device: string, id: string, turn: string, tail: string) {
    await this.call(device, 'rollback', { id, turn, tail });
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
  answer(device: string, id: string, interaction: string, body: any, expected?: string) {
    return this.call(device, 'answer', { id, interaction, body, expected });
  }
  abort(device: string, id: string) {
    return this.call(device, 'abort', { id });
  }
  send(device: string, id: string, text: string, messageId: string, options?: SendOptions) {
    return this.call(device, 'send', { id, text, messageId, options, lead: options?.lead === true });
  }
  readSessionImage(device: string, id: string, path: string) {
    return this.call(device, 'sessionImage', { id, path });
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
  setSuggestions(device: string, id: string, enabled: boolean) {
    const link = this.links.get(forwardingPeer(device));
    if (!link) return;
    const agent = link.agents?.find(
      (a) => remoteKey(forwardingPeer(device), a, link.agents!.length > 1) === device,
    );
    if (!agent || !(agent.write ?? link.write) || !agentProfile(agent).prediction) return;
    for (const [reader, w] of this.readers) {
      if (w.device !== device || w.id !== id || !!w.suggestions === enabled) continue;
      w.suggestions = enabled;
      void this.call(device, 'suggestions', { id, reader, enabled }).catch(() => {});
    }
  }
  private subscribe(reader: string, w: Watch) {
    const attempt = (w.attempt = (w.attempt ?? 0) + 1);
    w.turns = new DesktopTurns();
    void this.call(w.device, 'watch', {
      id: w.id,
      reader,
      turnDelta: 1,
      detailDelta: 1,
      suggestions: w.suggestions,
    }).catch((e) => {
      if (this.readers.get(reader) !== w || w.attempt !== attempt) return;
      w.status('订阅失败，请重试');
      w.frame({ type: 'turns.failed', session_id: w.id, msg: e.message });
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

import { randomUUID } from 'node:crypto';
import { requireWritable } from '@agento/core/presence';
import type { HubDevice, HubSession } from '@agento/core/hub';
import type { KimiClient } from '@agento/core/kimi';
import type { CodexClient } from '@agento/core/codex';
import type { ClaudeClient } from '@agento/core/claude';
import type { CloudAgent } from './cloud';
import { confirmRoots, workspaceRoots } from '@agento/core/project-folders';
import { createCheckouts, verifyCheckouts, removeCheckouts } from '@agento/core/worktrees';
import { agentProfile } from '@agento/core/agent-profiles';
import {
  hub,
  clients,
  desktops,
  kimiTasksReady,
  deviceModels,
  permissionsFor,
  savedProjectRoots,
} from './service';

type Params = {
  deviceId: string;
  temporary?: boolean;
  peer?: string;
  lease?: string;
  cwd: string;
  additionalDirs?: string[];
  model?: string;
  permission?: string;
  includeSkills?: boolean;
  resume?: { key: string; cwd: string; additionalDirs?: string[] };
};
type Request = {
  device: HubDevice;
  params: Params;
  roots: string[];
  row?: HubSession;
  previous: string[];
};
type Adapter = {
  checkout(r: Request): Promise<{ cwd?: string; row?: HubSession; additionalDirs?: string[] }>;
  options?(r: Request): Promise<object>;
  verify?(r: Request): Promise<void>;
  skills?(r: Request): Promise<{ name: string; path?: string }[]>;
};

const codex = (d: HubDevice) => clients[d.provider] as CodexClient;
const codexAdapter: Adapter = {
  async checkout({ device, roots }) {
    const trees = [];
    for (const path of roots) trees.push(await codex(device).newWorktree(device.remoteId, path));
    return { cwd: trees[0], additionalDirs: trees.slice(1) };
  },
  async verify({ device, row, previous, params }) {
    if (!row || row.cwd === params.cwd) return;
    const api = codex(device);
    for (const path of previous.slice(1)) await api.checkExtraTree(device.remoteId, path);
    await api.checkWorktree(device.remoteId, row.remoteId, previous[0]);
  },
  skills: ({ device, params }) => codex(device).workspaceSkills(device.remoteId, params.cwd),
};

function reference({ device, params }: Request) {
  const row = hub.snapshot().sessions.find((r) => r.deviceId === device.id && r.cwd === params.cwd);
  if (!row) throw Error('请先在 Kimi 中打开一次此项目');
  return row.remoteId;
}
const kimi = (d: HubDevice) => clients[d.provider] as KimiClient;
const kimiAdapter: Adapter = {
  async checkout(r) {
    const { device, params, roots } = r,
      api = kimi(device);
    const result =
      roots.length > 1 || (await api.workspaceGit(device.remoteId))
        ? await api.createWorkspaceCheckouts(device.remoteId, roots, params.model, params.permission)
        : {
            session: await api.createWorktreeSession(
              device.remoteId,
              params.cwd,
              reference(r),
              params.model,
              params.permission,
            ),
            additionalDirs: [],
          };
    if (hub.device(device.id).access !== 'ready') throw Error('设备已断开');
    const { session, additionalDirs } = result;
    return {
      row: hub.upsert(
        device,
        params.temporary ? { ...session, metadata: { ...session.metadata, agento_shared: true } } : session,
      ),
      cwd: session.cwd || session.metadata?.cwd,
      additionalDirs,
    };
  },
  async verify({ device, row, params, previous }) {
    if (!row) return;
    const api = kimi(device);
    if (previous.length > 1)
      await api.checkWorkspace(
        device.remoteId,
        row.remoteId,
        params.cwd,
        previous.slice(1),
        row.cwd !== params.cwd,
      );
    if (row.cwd !== params.cwd) await api.checkWorktree(device.remoteId, row.remoteId, previous[0]);
  },
  async skills(r) {
    return (await kimi(r.device).capabilities(r.device.remoteId, reference(r))).skills;
  },
  async options({ device }) {
    const api = kimi(device),
      id = device.remoteId;
    const [worktree, multiProject, multiWorktree] = await Promise.all([
      api.canCreateWorktree(id).catch(() => false),
      api.multiProject(id).catch(() => false),
      api.workspaceGit(id, true).catch(() => false),
    ]);
    return { worktree, multiProject, multiWorktree };
  },
};

const openCodeAdapter: Adapter = {
  skills: ({ device, params }) =>
    (clients[device.provider] as CloudAgent).workspaceSkills(device.remoteId, params.cwd),
  async checkout({ device, params }) {
    if (device.provider === 'opencode' && params.temporary)
      return { cwd: (await createCheckouts([params.cwd]))[0] };
    return { cwd: await (clients[device.provider] as CloudAgent).newWorktree(device.remoteId, params.cwd) };
  },
  async verify({ row, params }) {
    if (row && row.cwd !== params.cwd) throw Error('请在原项目中开启新的独立会话');
  },
};

function localOnly(device: HubDevice) {
  if (device.remoteId !== 'localhost') throw Error('只能在工作区所属主机创建工作树');
}
const localCLI: Adapter = {
  async checkout({ device, roots }) {
    localOnly(device);
    const [cwd, ...additionalDirs] = await createCheckouts(roots);
    return { cwd, additionalDirs };
  },
  async verify({ device, row, previous, roots }) {
    localOnly(device);
    if (!row) return;
    confirmRoots(previous, savedProjectRoots(row.id) ?? [row.cwd]);
    if (row.cwd === roots[0]) confirmRoots(roots, previous);
    else await verifyCheckouts(roots, previous);
  },
  async skills({ device, params }) {
    localOnly(device);
    return (clients[device.provider] as ClaudeClient).workspaceSkills(params.cwd);
  },
};
const adapters: Record<string, Adapter> = {
  codex: codexAdapter,
  kimi: kimiAdapter,
  opencode: openCodeAdapter,
  claude: localCLI,
  hermes: { checkout: localCLI.checkout },
};

// Keep paths on the creating host. A peer can return its opaque handle once,
// never request deletion of a path or reclaim another peer's worktree.
const leases = new Map<string, { device: string; peer?: string; release: () => Promise<void> }>();
async function temporary(adapter: Adapter, r: Request) {
  const { device, roots, params } = r;
  const result = await adapter.checkout(r);
  if (!params.temporary || !result.cwd) return result;
  const paths = [result.cwd, ...(result.additionalDirs || [])];
  const lease = randomUUID();
  leases.set(lease, {
    device: device.id,
    peer: params.peer,
    release: async () => {
      if (paths.length !== roots.length || paths.some((path) => roots.includes(path)))
        throw Error('工作目录已改变');
      if (adapter === kimiAdapter)
        return kimi(device).releaseWorktrees(device.remoteId, roots, paths, result.row!.remoteId);
      if (adapter === codexAdapter) {
        for (const [i, path] of paths.entries())
          await codex(device).releaseWorktree(device.remoteId, roots[i], path);
        return;
      }
      if (adapter === localCLI || device.provider === 'opencode') return removeCheckouts(roots, paths);
      throw Error('远端未提供安全清理接口');
    },
  });
  setTimeout(() => leases.delete(lease), 7200000).unref();
  return { ...result, lease };
}
export async function releaseWorktree(params: Params) {
  const device = hub.device(params.deviceId);
  requireWritable(device);
  const lease = params.lease;
  if (!lease) throw Error('缺少临时工作树凭据');
  if (device.provider === 'relay') return desktops.call(device.remoteId, 'releaseWorktree', { lease });
  const handle = leases.get(lease);
  if (!handle || handle.device !== device.id || handle.peer !== params.peer) throw Error('工作树记录不匹配');
  leases.delete(lease);
  await handle.release();
  return true;
}
// Resolve the transport before choosing an adapter. Only the host may open its own local paths.
export async function sharing(method: 'sharingOptions' | 'newWorktree', params: Params) {
  const device = hub.device(params.deviceId);
  requireWritable(device);
  const roots = workspaceRoots(params.cwd, params.additionalDirs ?? []);
  const row = params.resume && hub.session(params.resume.key);
  if (params.resume && (!row || row.deviceId !== device.id || !row.cwd || row.cwd !== params.resume.cwd))
    throw Error('共享会话工作区已变化');
  const previous = params.resume ? workspaceRoots(params.resume.cwd, params.resume.additionalDirs ?? []) : [];
  if (device.provider === 'relay') {
    const result = await desktops.call(device.remoteId, method, {
      cwd: params.cwd,
      ...(params.temporary && { temporary: true }),
      model: params.model,
      permission: params.permission,
      includeSkills: params.includeSkills,
      additionalDirs: params.additionalDirs,
      ...(row && {
        resume: { id: row.remoteId, cwd: row.cwd, additionalDirs: params.resume?.additionalDirs },
      }),
    });
    if (result.row) result.row = hub.upsert(device, result.row);
    return result;
  }
  const profile = agentProfile(device),
    adapter = adapters[profile.protocol];
  if (!adapter || !profile.checkout || (method === 'sharingOptions' && !profile.share))
    throw Error('该 Agent 未支持共享');
  if (roots.length > 1 && profile.checkout === 'single') throw Error('该 Agent 一次仅支持一个工作树');
  const request = { device, params, roots, row, previous };
  if (method === 'newWorktree') return temporary(adapter, request);
  await adapter.verify?.(request);
  const [models, permissions, list, live] = await Promise.all([
    deviceModels(device.id),
    permissionsFor(device.id, params.cwd),
    params.includeSkills === false ? [] : (adapter.skills?.(request).catch(() => []) ?? []),
    adapter.options?.(request),
  ]);
  return {
    models,
    permissions,
    taskToolsReady: profile.protocol !== 'kimi' || kimiTasksReady(device.id),
    worktree: true,
    multiProject: !!profile.projects,
    multiWorktree: profile.checkout === 'multiple',
    ...live,
    skills: list.map(({ name, path }) => ({ name, path })),
  };
}

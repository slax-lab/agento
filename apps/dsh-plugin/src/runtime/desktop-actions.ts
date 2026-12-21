import { permittedNative } from '@agento/core/operations';
import { readdir, realpath } from 'node:fs/promises';
import { projectPath } from '@agento/core/project-folders';
import type { AgentCapabilities, ChatAgent } from '@agento/core/agent';
import type { HubSession } from '@agento/core/hub';
import { canRewind, attachmentSupport } from '@agento/core/session-controls';
import { agentProfile } from '@agento/core/agent-profiles';
import type { NativeRequest } from '@agento/core/session-native';

const origin = (row: HubSession) => (row.deviceId ? JSON.parse(row.deviceId)[1] : 'localhost');
type Scope = {
  rights: Access;
  api: ChatAgent;
  row: HubSession;
  command: (op: string, args: object) => Promise<any>;
};

export type Access = { write: boolean; files: boolean; manage: boolean };
const filterActions = (actions: string[] = [], rights: Access) =>
  actions.filter((op) => permittedNative(op, rights.write, rights.files, rights.manage));
async function native({ api, row, command, rights }: Scope, { request }: { request: NativeRequest }) {
  if (!api.native || !permittedNative(request?.op, rights.write, rights.files, rights.manage))
    throw Error('未开放该原生会话操作');
  const { op, id, text, turn, path, ids, cursor, timeout, phase, options } = request;
  if (op === 'enqueue' && agentProfile(row).protocol === 'kimi') {
    if (!text?.trim() || !id) throw Error('排队消息无效');
    return command('send', { key: row.id, messageId: id, text, delegated: true, trackOrigin: true });
  }
  const result = await api.native(origin(row), row.remoteId, row.cwd, {
    op,
    id,
    text,
    turn,
    path,
    ids,
    cursor,
    timeout,
    phase,
    ...(op === 'configure' &&
      options && {
        options: {
          permission: options.permission,
          plan: options.plan,
          swarm: options.swarm,
          tower: options.tower,
          goal: options.goal,
        },
      }),
  });
  return op === 'discover' ? { actions: filterActions(result.actions, rights) } : result;
}

async function directory({ row, api }: Scope, { path }: { path: string }) {
  const cwd = projectPath(row.cwd),
    target = projectPath(path);
  const within = (base: string, child: string) =>
    base !== '/' && (base === child || child.startsWith(base + '/'));
  if (!within(cwd, target)) throw Error('只能浏览当前项目');
  if (origin(row) !== 'localhost') {
    const remote = api as ChatAgent & {
      directory?: (device: string, cwd: string, path: string, id: string) => Promise<unknown>;
    };
    if (!remote.directory) throw Error('远程设备未提供目录浏览');
    return remote.directory(origin(row), cwd, target, row.remoteId);
  }
  const [root, dir] = await Promise.all([realpath(cwd), realpath(target)]);
  if (!within(root, dir)) throw Error('目录链接指向工作区之外');
  const rows = await readdir(dir, { withFileTypes: true });
  return {
    entries: rows
      .slice(0, 2000)
      .map((e) => ({ name: e.name, type: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other' })),
    truncated: rows.length > 2000,
  };
}

type Action = (ctx: Scope, p: any) => Promise<unknown>;
const actions = new Map<string, Action>([
  ['directory', directory],
  ['native', native],
  [
    'review',
    ({ command, row }, p) => command('review', { key: row.id, target: p.target, detached: !!p.detached }),
  ],
  [
    'steer',
    ({ command, row }, p) =>
      command('steer', {
        key: row.id,
        text: p.text,
        messageId: p.messageId,
        delegated: p.lead !== true,
        options: {
          attachments: p.attachments,
          replyTurnId: p.replyTurnId,
          model: p.options?.model,
          permission: p.options?.permission,
          effort: p.options?.effort,
          goal: p.options?.goal,
          skill: p.options?.skill,
          plan: p.options?.plan,
        },
      }),
  ],
  ['compact', ({ command, row }, p) => command('compact', { key: row.id, instruction: p.instruction })],
  [
    'rollback',
    ({ command, row }, p) =>
      command('rollback', { key: row.id, turn: p.turn, tail: p.tail, fromDesktop: true }),
  ],
  [
    'goal',
    async ({ api, row }, p) => {
      if (!api.goal) throw Error('该设备不支持持续目标');
      return api.goal(origin(row), row.remoteId, p.objective);
    },
  ],
  [
    'lastCompletedTurn',
    async ({ api, row }) => {
      if (!api.lastCompletedTurn) throw Error('请在任务结束后分叉');
      return api.lastCompletedTurn(origin(row), row.remoteId);
    },
  ],
]);

export function desktopAction(op: string) {
  return actions.get(op);
}
export function desktopCapabilities(
  api: ChatAgent,
  row: HubSession,
  caps: AgentCapabilities,
  rights: Access,
) {
  const protocol = agentProfile(row).protocol;
  return {
    ...caps,
    ...attachmentSupport(row, caps),
    workspaceFiles:
      (origin(row) === 'localhost' || ('directory' in api && caps.workspaceFiles !== false)) &&
      !!row.cwd?.startsWith('/') &&
      row.cwd !== '/',
    workspaceDiff: !!api.workspaceDiff && !!caps.workspaceDiff,
    nativeActions: api.native ? filterActions(caps.nativeActions, rights) : [],
    nativeQueue: !!api.native && (protocol === 'codex' || !!caps.nativeQueue),
    nativeWriter: !!api.native && (protocol === 'kimi' || !!api.canQueue?.(origin(row), row.remoteId)),
    review: !!api.review && !!caps.review,
    steer: !!api.steer && !!caps.steer,
    rollback: canRewind(api, origin(row), row.remoteId, caps),
    compact: !!api.compact && !!caps.compact,
    goalControl: !!api.native && !!caps.goalControl,
  };
}

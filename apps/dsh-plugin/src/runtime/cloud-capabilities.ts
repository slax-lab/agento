import type { AgentCapabilities, SessionAction } from '@agento/core/agent';
import type { cloudProviders } from '@agento/core/hub';
import type { ClawGateway } from './openclaw';

export const openPermissions = [
  { id: 'ask', name: '逐次确认' },
  { id: 'read-only', name: '只读沟通' },
  { id: 'edit', name: '允许文件编辑' },
  { id: 'full-access', name: '完全访问', detail: '允许执行命令和读写工作区外的文件' },
];
type Cloud = (typeof cloudProviders)[number];
type Host = { hermes?: { goal: boolean; rollback: boolean }; tui: boolean; webapp: boolean; claw?: Pick<ClawGateway, 'supports' | 'allows'> };
type Features = {
  actions: SessionAction[];
  controls: Partial<AgentCapabilities>;
  workspace?: boolean;
  sessionModels?: boolean;
};
const manage: SessionAction[] = ['rename', 'archive', 'fork', 'delete'];
const providers: Record<Cloud, (host: Host) => Features> = {
  'opencode-web': () => ({
    actions: [...manage],
    workspace: true,
    sessionModels: true,
    controls: {
      workspaceDiff: true,
      workspaceFiles: true,
      compact: true,
      images: true,
      files: true,
      permissions: openPermissions,
    },
  }),
  'hermes-web': ({ tui, webapp, hermes }) => {
    if (!tui && !webapp) return { actions: [], controls: {}, sessionModels: true };
    return {
      actions: [...manage],
      workspace: tui,
      sessionModels: true,
      controls: {
        steer: true,
        compact: true,
        images: true,
        files: true,
        binaryFiles: true,
        workspaceFiles: webapp,
        ...(hermes && { ...hermes, goalControl: hermes.goal }),
        nativeActions: ['context', 'usage'],
      },
    };
  },
  openclaw: ({ claw }) => {
    const can = (op: string) => !!claw?.supports(op);
    const actions: SessionAction[] = [];
    if (
      can('sessions.fork') &&
      can('sessions.create') &&
      (claw?.allows('operator.write') || claw?.allows('operator.admin'))
    )
      actions.push('fork');
    if (can('sessions.patch')) actions.push('rename');
    if (can('sessions.delete')) actions.push('delete');
    return {
      actions,
      sessionModels: can('sessions.patch'),
      controls: {
        images: can('chat.send'),
        files: can('chat.send'),
        goal: can('sessions.goal.update') && can('chat.send'),
        rollback: can('sessions.rewind') && !!claw?.allows('operator.admin'),
        compact: can('sessions.compact') && !!claw?.allows('operator.admin'),
        nativeActions: [
          ...(can('artifacts.list') ? ['artifacts'] : []),
          ...(can('sessions.branches.list') ? ['branches'] : []),
        ],
      },
    };
  },
};
export const cloudCapabilities = (kind: Cloud, host: Host) => providers[kind](host);

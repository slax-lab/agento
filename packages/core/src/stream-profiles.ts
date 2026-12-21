import { claudeGoal, claudePrompt } from './claude-controls';
import type { AgentCapabilities, ModelOption } from './agent';
import type { Frame } from './kimi';
import type { ProcessTransport } from './stdio';
import { claudeContextDetails } from './stream-controls';

type Control = (request: Frame) => Promise<any>;
type Capabilities = {
  models: ModelOption[];
  skills: AgentCapabilities['skills'];
  nativeActions: string[];
  rollback: boolean;
  compact?: boolean;
  goal?: boolean;
};
type Profile = {
  name: string;
  permissions: NonNullable<AgentCapabilities['permissions']>;
  folders(paths: string[]): string[];
  discovery: string[];
  initialize(control: Control, suggestions: boolean, catalog: boolean): Promise<Capabilities>;
  context: typeof claudeContextDetails;
  setEffort(control: Control, effort: string): Promise<void>;
  mcp(control: Control): Promise<{ name: string; status: string; tools: number }[]>;
  suggestions?: boolean;
  strictSession?: boolean;
  reportContextOnResult?: boolean;
  retainCommands?: boolean;
  prompt?: typeof claudePrompt;
  goalEvent?(message: Frame): Frame | undefined;
  compactCommand?: string;
};

export const claudePermissions = [
  { id: 'plan', name: '只读规划', detail: '使用 Claude Code 计划模式' },
  { id: 'default', name: '默认权限', detail: '按 Agent 的规则逐项审批' },
  { id: 'acceptEdits', name: '允许文件编辑', detail: '自动接受文件修改，命令仍需审批' },
  { id: 'auto', name: '自动判断', detail: '由 Agent 判断哪些操作需要你确认' },
  { id: 'dontAsk', name: '不询问', detail: '未预先允许的操作直接拒绝，不弹审批' },
  { id: 'bypassPermissions', name: '完全访问', detail: '跳过全部审批：可直接修改文件、执行命令' },
];

function models(values: any[] = [], fallback?: string[]): ModelOption[] {
  return values.flatMap((m) => {
    const id = m?.value || m?.id || m?.modelId || m;
    if (typeof id !== 'string' || !id) return [];
    const efforts = Array.isArray(m.supportedEffortLevels)
      ? m.supportedEffortLevels.filter((e: unknown) => typeof e === 'string' && e)
      : fallback;
    return [
      {
        id,
        name: m.displayName || m.label || m.name || id,
        ...((m.isDefault || id === 'default') && { isDefault: true }),
        ...(efforts?.length && m.supportsEffort !== false && { efforts }),
      },
    ];
  });
}

function skills(commands: any[] = []) {
  return commands.map((c) => ({
    name: typeof c === 'string' ? c : c.name,
    description: c.description || '',
  }));
}

const claude: Profile = {
  name: 'Claude Code',
  permissions: claudePermissions,
  folders: (paths) => (paths.length ? ['--add-dir', ...paths] : []),
  discovery: ['--no-session-persistence', '--strict-mcp-config'],
  prompt: claudePrompt,
  goalEvent: claudeGoal,
  compactCommand: '/compact',
  context: claudeContextDetails,
  suggestions: true,
  strictSession: true,
  reportContextOnResult: true,
  async initialize(control, suggestions, catalog) {
    const result = await control({
      subtype: 'initialize',
      promptSuggestions: suggestions,
      forwardSubagentText: !catalog,
    });
    const flags = Array.isArray(result.capabilities) ? result.capabilities : [];
    const commands = Array.isArray(result.commands) ? result.commands : [];
    const builtin = (name: string) => commands.some((c: any) => c?.builtin === true && c.name === name);
    return {
      models: models(result.models),
      skills: skills(commands).filter((c) => !['goal', 'compact'].includes(c.name)),
      goal: builtin('goal'),
      compact: builtin('compact'),
      nativeActions: ['context'],
      rollback: flags.includes('rewind_refuse_if_open_elsewhere_v1'),
    };
  },
  async setEffort(control, effort) {
    await control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
  },
  async mcp(control) {
    const result = await control({ subtype: 'mcp_status' });
    return (result.mcpServers || []).map((v: any) => ({
      name: v.name,
      status: v.status || '已配置',
      tools: v.tools?.length || 0,
    }));
  },
};

export const streamProfiles = { claude };

// An isolated CLI control channel for catalog probes and one-shot forks.
// Never attach it to a user conversation or send a model prompt.
export async function withControls<T>(
  process: ProcessTransport,
  uuid: () => string,
  run: (control: Control) => Promise<T>,
) {
  const pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let closed = false;
  const fail = () => {
    closed = true;
    for (const p of pending.values()) p.reject(Error('无法读取 Agent 响应，请检查客户端版本和授权'));
    pending.clear();
  };
  const timeout = setTimeout(fail, 20000);
  process.onClose = fail;
  process.onMessage = (m) => {
    const r = m.response;
    if (m.type !== 'control_response' || !pending.has(r?.request_id)) return;
    const p = pending.get(r.request_id)!;
    pending.delete(r.request_id);
    if (r.subtype === 'success') p.resolve(r.response || {});
    else p.reject(Error('Agent 拒绝此操作'));
  };
  try {
    return await run(
      (request) =>
        new Promise((resolve, reject) => {
          if (closed) return reject(Error('Agent 连接已结束'));
          const request_id = uuid();
          pending.set(request_id, { resolve, reject });
          void process.write({ type: 'control_request', request_id, request }).catch(fail);
        }),
    );
  } finally {
    clearTimeout(timeout);
    process.close();
    fail();
  }
}

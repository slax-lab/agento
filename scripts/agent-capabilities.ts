import { pathToFileURL } from 'node:url';
import { agentProfile, artifactRoute, projectOptions } from '@agento/core/agent-profiles';
import { cloudProviders, providers, type ProviderID } from '@agento/core/hub';
import { localAgentIDs, localLaunch } from '@agento/core/local-launch';
import { cloudCapabilities } from '../apps/dsh-plugin/src/runtime/cloud-capabilities';
import { version } from '../apps/dsh-plugin/manifest.json';

// Describe possible adapter paths, never authorize an operation from this report.
const connection = {
  codex: 'Codex · remote',
  kimi: 'Kimi Code · remote',
  'codex-local': 'Codex · local',
  'kimi-local': 'Kimi Code · local',
  opencode: 'OpenCode · local',
  'qwen-local': 'Qwen Code · local',
  'hermes-local': 'Hermes · local TUI',
  claude: 'Claude Code · local',
  'opencode-web': 'OpenCode · Web',
  openclaw: 'OpenClaw · Gateway',
  cursor: 'Cursor · Cloud',
  'hermes-web': 'Hermes · Web',
  deepseek: 'DSH · remote',
  relay: 'Agento · paired PC',
} satisfies Record<ProviderID, string>;

function row(provider: ProviderID) {
  const target = { provider };
  const profile = agentProfile(target);
  const local = localAgentIDs.find((id) => provider === id);
  const project = projectOptions(target);
  const start = local ? localLaunch[local] : undefined;
  const protocol = !start
    ? profile.protocol
    : start.args.includes('stream-json')
      ? start.program + ' stream-json'
      : [start.program, ...start.args.slice(0, start.program === 'hermes' ? 3 : 1)].join(' ');
  const workspace = project.named
    ? 'Named / 命名多目录'
    : profile.repositoryPicker
      ? 'Repos / 选仓库'
      : project.multi
        ? 'Multi / 多目录'
        : profile.projectOptional
          ? 'Host / 主机默认'
          : 'Single / 单目录';
  const route = artifactRoute(target);
  return [
    connection[provider],
    protocol,
    workspace,
    profile.prediction ? '✓' : '—',
    profile.checkout === 'multiple' ? 'Multi / 多个' : profile.checkout === 'single' ? 'One / 单个' : '—',
    profile.share ? profile.share.chat + ' → ' + profile.share.execute : '—',
    route === 'host' ? 'Local / 本机' : route === 'agent' ? 'Remote / 远端' : '—',
  ];
}

export function capabilityMatrix() {
  const cloud = cloudProviders.map((id) => {
    const { actions, controls } = cloudCapabilities(id, {
      tui: false,
      webapp: true,
      claw: { supports: () => true, allows: () => true },
    });
    return [connection[id], actions.join(', ') || '—', controls.nativeActions?.join(', ') || '—'];
  });
  const rows = (items: string[][]) => items.map((columns) => '| ' + columns.join(' | ') + ' |').join('\n');
  return [
    '# Agento ' + version + ' · Client capabilities / 客户端功能对照',
    '',
    'Generated from the registered adapters with `npm run --silent capabilities`. These are implemented paths. A connected host can restrict them. A dash means no dedicated path in this column.',
    '',
    '由接入配置生成，表中列出代码已对接的能力。实际可用项还取决于主机版本、登录、授权和会话状态。横线表示没有该列对应的专用接口。',
    '',
    '| Connection / 接入 | Protocol or launcher / 协议或启动方式 | Workspace / 工作区 | Tab suggestion / 输入建议 | Worktree / 工作树 | Shared bot chat → execute / 共享聊天 → 执行 | File reader / 文件读取 |',
    '|---|---|---|---|---|---|---|',
    rows(providers.flatMap(({ id }) => (id === 'relay' ? [] : [row(id)]))),
    '',
    '- A paired PC inherits its selected agents. Files stay on the source PC. A read-only grant blocks dispatch. Native local DSH sessions stay in DSH.',
    '- 配对电脑按共享的 Agent 显示能力，文件由来源电脑读取。只读授权不能派单。本机 DSH 会话由 DSH 管理。',
    '- A shared bot also needs a matching workspace, permissions and a supported isolation method. Tab suggestions are desktop options, independent of title updates.',
    '- 共享机器人还需工作区、权限和隔离方式满足要求。Tab 建议是桌面端选项，与标题更新相互独立。',
    '',
    '## Host requirements / 原生接口条件',
    '',
    '| Agent | Fork / 分叉 | Rewind / 撤回 | Goal / 目标 |',
    '|---|---|---|---|',
    '| Codex | thread/fork | thread/rollback | thread/goal |',
    '| Kimi Code | sessions:fork | sessions:undo | goal_objective |',
    '| Claude Code | Host fork / 本机分叉 | Requires rewind flag / 需声明撤回 | Built-in goal / 内置指令 |',
    '| Qwen Code | Session branch / 会话分支 | — | Built-in goal / 内置指令 |',
    '| OpenCode | Session fork / 会话分叉 | Requires revert endpoint / 需提供 revert | — |',
    '| Hermes | TUI or WebApp | TUI only / 仅 TUI | TUI only / 仅 TUI |',
    '| OpenClaw | sessions.fork + sessions.create | sessions.rewind + admin | sessions.goal.update + chat.send |',
    '| Cursor Cloud | — | — | — |',
    '| DSH · remote | DSH fork | — | — |',
    '',
    '- Forking into a different agent transfers conversation text. It does not copy the source project or tool state.',
    '- 跨 Agent 接手传递对话文本。工作区文件和正在运行的工具保留在原设备。',
    '- Codex can request a title when a thread has no name. Kimi title generation depends on host authentication. Other adapters use titles from the host when available.',
    '- Codex 可为未命名会话请求标题。Kimi 依赖主机登录状态。其他接入读取主机提供的标题。',
    '',
    '## Cloud sessions / 云端会话',
    '',
    '| Connection / 接入 | Session actions / 会话管理 | Extra tools / 附加工具 |',
    '|---|---|---|',
    rows(cloud),
    '',
    'OpenClaw shows the upper bound with all gateway methods and grants. Hermes Web here means WebApp. TUI can also provide goals and rewind. The basic Hermes API has neither session management nor these extra tools.',
    '',
    'OpenClaw 一行按网关开放全部相关方法和权限列出。Hermes Web 指 WebApp。TUI 还可能提供目标和撤回。基础 API 没有表中这些会话管理和附加工具。',
    '',
    '[Codex](codex-capabilities.md) · [Kimi Code](kimi-capabilities.md) · [Profiles / 接入配置](../packages/core/src/agent-profiles.ts)',
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(capabilityMatrix());

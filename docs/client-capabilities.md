# Agento 0.4.110 · Client capabilities / 客户端功能对照

Generated from the registered adapters with `npm run --silent capabilities`. These are implemented paths. A connected host can restrict them. A dash means no dedicated path in this column.

由接入配置生成，表中列出代码已对接的能力。实际可用项还取决于主机版本、登录、授权和会话状态。横线表示没有该列对应的专用接口。

| Connection / 接入 | Protocol or launcher / 协议或启动方式 | Workspace / 工作区 | Tab suggestion / 输入建议 | Worktree / 工作树 | Shared bot chat → execute / 共享聊天 → 执行 | File reader / 文件读取 |
|---|---|---|---|---|---|---|
| Codex · remote | codex | Named / 命名多目录 | ✓ | Multi / 多个 | read-only → workspace-write | Remote / 远端 |
| Kimi Code · remote | kimi | Named / 命名多目录 | ✓ | Multi / 多个 | manual → manual | Remote / 远端 |
| Codex · local | codex app-server | Named / 命名多目录 | ✓ | Multi / 多个 | read-only → workspace-write | Local / 本机 |
| Kimi Code · local | kimi web | Named / 命名多目录 | ✓ | Multi / 多个 | manual → manual | Local / 本机 |
| OpenCode · local | opencode serve | Single / 单目录 | — | One / 单个 | read-only → edit | Local / 本机 |
| Qwen Code · local | qwen stream-json | Multi / 多目录 | — | Multi / 多个 | plan → default | Local / 本机 |
| Hermes · local TUI | hermes -I -m tui_gateway.entry | Single / 单目录 | — | One / 单个 | — | Local / 本机 |
| Claude Code · local | claude stream-json | Multi / 多目录 | ✓ | Multi / 多个 | plan → default | Local / 本机 |
| OpenCode · Web | opencode | Single / 单目录 | — | One / 单个 | read-only → edit | Remote / 远端 |
| OpenClaw · Gateway | openclaw | Host / 主机默认 | — | — | — | — |
| Cursor · Cloud | cursor | Repos / 选仓库 | — | — | — | — |
| Hermes · Web | hermes | Host / 主机默认 | — | — | — | Remote / 远端 |
| DSH · remote | dsh | Single / 单目录 | — | — | — | — |

- A paired PC inherits its selected agents. Files stay on the source PC. A read-only grant blocks dispatch. Native local DSH sessions stay in DSH.
- 配对电脑按共享的 Agent 显示能力，文件由来源电脑读取。只读授权不能派单。本机 DSH 会话由 DSH 管理。
- A shared bot also needs a matching workspace, permissions and a supported isolation method. Tab suggestions are desktop options, independent of title updates.
- 共享机器人还需工作区、权限和隔离方式满足要求。Tab 建议是桌面端选项，与标题更新相互独立。

## Host requirements / 原生接口条件

| Agent | Fork / 分叉 | Rewind / 撤回 | Goal / 目标 |
|---|---|---|---|
| Codex | thread/fork | thread/rollback | thread/goal |
| Kimi Code | sessions:fork | sessions:undo | goal_objective |
| Claude Code | Host fork / 本机分叉 | Requires rewind flag / 需声明撤回 | Built-in goal / 内置指令 |
| Qwen Code | Session branch / 会话分支 | — | Built-in goal / 内置指令 |
| OpenCode | Session fork / 会话分叉 | Requires revert endpoint / 需提供 revert | — |
| Hermes | TUI or WebApp | TUI only / 仅 TUI | TUI only / 仅 TUI |
| OpenClaw | sessions.fork + sessions.create | sessions.rewind + admin | sessions.goal.update + chat.send |
| Cursor Cloud | — | — | — |
| DSH · remote | DSH fork | — | — |

- Forking into a different agent transfers conversation text. It does not copy the source project or tool state.
- 跨 Agent 接手传递对话文本。工作区文件和正在运行的工具保留在原设备。
- Codex can request a title when a thread has no name. Kimi title generation depends on host authentication. Other adapters use titles from the host when available.
- Codex 可为未命名会话请求标题。Kimi 依赖主机登录状态。其他接入读取主机提供的标题。

## Cloud sessions / 云端会话

| Connection / 接入 | Session actions / 会话管理 | Extra tools / 附加工具 |
|---|---|---|
| OpenCode · Web | rename, archive, fork, delete | — |
| OpenClaw · Gateway | fork, rename, delete | artifacts, branches |
| Cursor · Cloud | archive, delete | branches, artifacts, usage |
| Hermes · Web | rename, archive, fork, delete | context, usage |

OpenClaw shows the upper bound with all gateway methods and grants. Hermes Web here means WebApp. TUI can also provide goals and rewind. The basic Hermes API has neither session management nor these extra tools.

OpenClaw 一行按网关开放全部相关方法和权限列出。Hermes Web 指 WebApp。TUI 还可能提供目标和撤回。基础 API 没有表中这些会话管理和附加工具。

[Codex](codex-capabilities.md) · [Kimi Code](kimi-capabilities.md) · [Profiles / 接入配置](../packages/core/src/agent-profiles.ts)

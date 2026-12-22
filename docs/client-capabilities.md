# Agento 0.4.126 · Client capabilities / 客户端功能对照

Generated from the registered adapters with `npm run --silent capabilities`. These are implemented paths. A connected host can restrict them. A dash means no dedicated path in this column.

由接入配置生成，表中列出代码已对接的能力。实际可用项还取决于主机版本、登录、授权和会话状态。横线表示没有该列对应的专用接口。

| Connection / 接入 | Protocol or launcher / 协议或启动方式 | Workspace / 工作区 | Tab suggestion / 输入建议 | Worktree / 工作树 | Shared bot chat → execute / 共享聊天 → 执行 | File reader / 文件读取 |
|---|---|---|---|---|---|---|
| Codex · remote | codex | Named / 命名多目录 | ✓ | Multi / 多个 | read-only → workspace-write | Remote / 远端 |
| Kimi Code · remote | kimi | Named / 命名多目录 | ✓ | Multi / 多个 | manual → manual | Remote / 远端 |
| Codex · local | codex app-server | Named / 命名多目录 | ✓ | Multi / 多个 | read-only → workspace-write | Local / 本机 |
| Kimi Code · local | kimi web | Named / 命名多目录 | ✓ | Multi / 多个 | manual → manual | Local / 本机 |
| OpenCode · local | opencode serve | Single / 单目录 | — | One / 单个 | read-only → edit | Local / 本机 |
| Hermes · local TUI | hermes -I -m tui_gateway.entry | Single / 单目录 | — | One / 单个 | — | Local / 本机 |
| Claude Code · local | claude stream-json | Multi / 多目录 | ✓ | Multi / 多个 | plan → default | Local / 本机 |
| OpenCode · Web | opencode | Single / 单目录 | — | One / 单个 | read-only → edit | Remote / 远端 |
| OpenClaw · Gateway | openclaw | Host / 主机默认 | — | — | — | — |
| Hermes · Web | hermes | WebApp directory / WebApp 单目录 | — | — | — | Remote / 远端 |
| DSH · remote | dsh | Single / 单目录 | — | — | — | Remote / 远端 |

- A paired computer can use selected local and directly connected remote agents. Files are read from their original host. Automation management requires a separate grant. A read-only grant blocks dispatch. Native local DSH sessions stay in DSH.
- 配对电脑可使用选中的本机及直连远程 Agent，文件由原设备读取。管理自动化需单独授权。只读授权不能派单。本机 DSH 会话由 DSH 管理。
- A shared bot also needs a matching workspace, permissions and a supported isolation method. Tab suggestions are desktop options, independent of title updates.
- 共享机器人还需工作区、权限和隔离方式满足要求。Tab 建议是桌面端选项，与标题更新相互独立。

## Host requirements / 原生接口条件

| Agent | Fork / 分叉 | Rewind / 撤回 | Goal / 目标 |
|---|---|---|---|
| Codex | thread/fork | thread/rollback | thread/goal |
| Kimi Code | sessions:fork | sessions:undo | goal_objective |
| Claude Code | Host fork / 本机分叉 | Requires rewind flag / 需声明撤回 | Built-in goal / 内置指令 |
| OpenCode | Session fork / 会话分叉 | Requires revert endpoint / 需提供 revert | — |
| Hermes | TUI or WebApp | session.mutate rewind or /undo | TUI + WebApp /goal |
| OpenClaw | sessions.fork + sessions.create | sessions.rewind + admin | sessions.goal.update + chat.send |
| DSH · remote | DSH fork | Branch only / 仅分叉 | goals/* |

- Forking into a different agent transfers conversation text. It does not copy the source project or tool state.
- 跨 Agent 接手传递对话文本。工作区文件和正在运行的工具保留在原设备。
- Codex and Kimi use the titles provided by the host. Agento does not run a separate generation request.
- Codex 和 Kimi 直接同步主机标题，Agento 不额外请求生成。

## Cloud sessions / 云端会话

| Connection / 接入 | Session actions / 会话管理 | Extra tools / 附加工具 |
|---|---|---|
| OpenCode · Web | rename, archive, fork, delete | — |
| OpenClaw · Gateway | fork, rename, delete | artifacts, branches |
| Hermes · Web | rename, archive, fork, delete | models, skills, goals, compact, files, context, usage |
| DSH · remote | rename, archive, restore, fork | models, reasoning, permissions, skills, goals, plan, compact, files, queue, approvals |

OpenClaw shows the upper bound with all gateway methods and grants. Hermes Web here means WebApp. Both TUI and WebApp require unambiguous native commands for goals and skills. Rewind uses session.mutate on new WebApp gateways and /undo on older hosts. The basic Hermes API has neither session management nor these extra tools.

OpenClaw 一行按网关开放全部相关方法和权限列出。Hermes Web 指 WebApp。TUI 和 WebApp 按主机命令目录提供目标和技能，同名冲突时停用。新版 WebApp 通过 session.mutate 撤回，老版走 /undo。基础 API 没有表中这些会话管理和附加工具。

[Codex](codex-capabilities.md) · [Kimi Code](kimi-capabilities.md) · [Profiles / 接入配置](../packages/core/src/agent-profiles.ts)

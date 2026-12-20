# Agento client capabilities · 客户端功能对照

DSH plugin 0.4.105. This is a map of implemented adapters. A host may disable individual operations. A project name refers to a reusable project on the target host. A handoff copies conversation text and is separate from a native fork.

本表按插件接入能力整理。具体功能还取决于主机版本、登录方式与权限。命名指可在目标主机复用的项目。跨 Agent 接手传递的是对话文本，原生分叉单独列出。

For the current development tree, see the [native agent profiles](../packages/core/src/agent-profiles.ts) and [service capabilities](../apps/dsh-plugin/src/runtime/cloud-capabilities.ts). Device permissions, installed versions and gateway declarations determine which actions are available. The historical 0.4.105 comparison below describes that release only.

当前开发版可查看[本机及远程协议配置](../packages/core/src/agent-profiles.ts)和[服务端功能映射](../apps/dsh-plugin/src/runtime/cloud-capabilities.ts)。设备授权、客户端版本和服务端声明会影响实际可用功能。下面的记录仅对应 0.4.105 版本。

| Client / 客户端 | Workspace / 工作区 | Model & permission / 模型与权限 | Title / 标题 | Tab suggestion / 补全 | Native fork & rewind / 分叉与撤回 | Files & terminal / 文件与终端 | Shared bot / 共享 Agent |
|---|---|---|---|---|---|---|---|
| DSH | Native + extra folders / 原生加附加目录 | Native / 原生 | DSH | DSH | Fork + archive and continue / 分叉、归档后续接 | Native / 原生 | — |
| Codex local / 本机 | Named multi-root / 多目录、命名 | Both / 均支持 | Sync + save / 同步写回 | ✓ | Both / 均支持 | Both / 均支持 | ✓ |
| Codex remote / 远程 | Named multi-root / 多目录、命名 | Both / 均支持 | Sync + save / 同步写回 | ✓ | Both / 均支持 | Host files / 主机文件 | ✓ |
| Kimi Code remote / 远程 | Named multi-root / 多目录、命名 | Both / 均支持 | Host service / 主机生成 | Host flag / 主机需开启 | Both / 均支持 | Host files / 主机文件 | ✓ |
| Claude Code local / 本机 | Extra folders / 附加目录 | Both / 均支持 | No generation / 不发起生成 | — | — | Both / 均支持 | — |
| Local ACP / 本机 Kimi Code, OpenCode, Qwen, Hermes | Negotiated / 按声明 | Negotiated / 按声明 | Host updates / 跟随上报 | — | Fork if advertised / 按声明分叉 | Both / 均支持 | — |
| OpenCode Web | Project / 单项目 | Model / 模型 | Host / 跟随上报 | — | — | — | — |
| Cursor Cloud | Repository / 单仓库 | Model at creation / 新建时选模型 | Host / 跟随上报 | — | — | — | — |
| OpenClaw, Hermes Web | Server default / 服务端默认 | Server default / 服务端默认 | Host / 跟随上报 | — | — | — | — |
| Remote DSH / 远程 DSH | Server default / 服务端默认 | Model / 模型 | Host / 跟随上报 | — | Fork / 分叉 | — | — |

- Codex checks for an existing name first. An unnamed new thread can use a short inference to set its name. If the prediction RPC is unimplemented, a separate request can sample the same turn. Disable predictions independently in Agento Enhancements.
- Codex 先读原名，缺失时可用原会话短推理写回标题。预测接口未实现时也可能额外推理，可在「Agento 增强」独立关闭预测。
- Kimi Code title generation needs managed OAuth. Prompt prediction requires host support. A local ACP connection uses the capabilities negotiated by that executable.
- 远程 Kimi Code 标题服务需要托管账号。输入建议需主机支持。本机 ACP 根据程序声明的能力开放附加目录、模型、权限和分叉。
- Shared bot means the Kanban shared Agent. Leading a dispatch through @Agent requires a verified tool binding. A host may accept tasks without being able to lead one.
- 共享 Agent 指看板的机器人入口。通过 @Agent 发起调度需要确认工具已绑定。可作为调度目标不代表可以发起调度。

[Codex](codex-capabilities.md) · [Kimi Code](kimi-capabilities.md)

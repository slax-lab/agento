# Codex app-server 能力对照

补充验证（0.4.105，Codex CLI 0.179.0-alpha.5.1）：首轮发送后读取 `thread/read`。名称为空时用同一会话的 `thread/sample` 生成简短标题，写入前再次检查名称，最后调用 `thread/name/set`。输入建议优先使用 `thread/prediction/request` 和 `thread/prediction/updated`。测试版本声明了该请求，实调报告未实现，此时用同一轮的 `thread/sample` 获取建议。显式返回空不触发备用请求。关闭建议后停止发起预测，进行中的采样按请求 ID 尝试取消。桌面端自身的输入预测偏好未在该远程接口开放。

对照对象：codex-cli 0.155.1 的 app-server 协议。我们在 `initialize` 时声明了 `experimentalApi: true`，所以以实验版 schema 为准（`codex app-server generate-json-schema --experimental`）：ClientRequest 164 个，ServerRequest 11 个，ServerNotification 82 个。稳定版 schema 只有 110 个 ClientRequest，里面没有 `thread/rollback`、`collaborationMode/list` 和 review 的 `delivery: detached`，但实验连接仍然接受它们。

代码位置：协议映射在 `packages/core/src/codex.ts`，传输层在 `packages/core/src/codex-stream.ts`，审批通过 `apps/dsh-plugin/src/controls.ts` 和 `apps/dsh-plugin/src/client.jsx` 接入 DSH。

## 服务端请求（ServerRequest）

| 协议项 | 类型 | 支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `item/commandExecution/requestApproval` | 服务端请求 | 是 | `codexInteraction`、`answer` | 批准、本会话内批准、允许并记住、拒绝、取消。遵循 `availableDecisions`；`humanCommand` 只能单次批准 |
| 　└ `acceptWithExecpolicyAmendment` | 响应 | 是（新增） | `rememberDecision` | 对应"允许并记住此类命令"，规则取自 `proposedExecpolicyAmendment` |
| 　└ `applyNetworkPolicyAmendment` | 响应 | 是（新增，仅 allow） | `rememberDecision` | 没有 execpolicy 时，用于"始终允许 host"；deny 规则不提供 |
| 　└ `networkApprovalContext`、`additionalPermissions` | 参数 | 是（新增） | `codexInteraction` | 显示网络目标和额外权限 |
| `item/fileChange/requestApproval` | 服务端请求 | 是 | 同上 | `grantRoot` 不单独显示 |
| `item/permissions/requestApproval` | 服务端请求 | 是（新增） | `codexPermissionLines`、`answer` | 列出文件系统和网络范围。批准时按请求原样授予，scope 为 turn 或 session；拒绝时回空权限。不支持只授予部分权限，也不支持 `strictAutoReview` |
| `item/tool/requestUserInput` | 服务端请求 | 是 | `answer` | 问题卡片，含"其他"自由输入 |
| `mcpServer/elicitation/request` | 服务端请求 | 部分（新增） | `codexInteraction`、`elicitationAccept` | 所有模式都能展示、拒绝（decline）和取消（cancel）。`url` 模式（仅 http/https）可以打开链接后点"已完成"接受；字段为空的表单可以接受。带字段的表单和 `openai/userVerification` 需要到 Codex 桌面端处理 |
| `execCommandApproval`、`applyPatchApproval` | 服务端请求（旧版） | 是（新增） | `answer` | 映射为 `approved`、`approved_for_session`、`denied`、`abort` |
| `item/tool/call` | 服务端请求 | 远程实验支持 | `CodexClient.observeUsage`、`RemoteTools` | 仅在启用协作的新远程线程注册 `agent_connect`。本机未注册工具返回失败 |
| `currentTime/read` | 服务端请求（实验） | 自动回复（新增，仅本机） | `codexAutomaticReply` | 回复本机 Unix 秒 |
| `account/chatgptAuthTokens/refresh` | 服务端请求 | 自动拒绝（新增，仅本机） | `codexAutomaticReply` | 我们不托管主机的登录令牌 |
| `attestation/generate` | 服务端请求 | 自动拒绝（新增，仅本机） | `codexAutomaticReply` | 初始化时没有声明 `requestAttestation`，正常情况下不会收到 |

本机私有连接会应答未注册的工具。共享远程连接只处理本插件的 `agent_connect` 动态工具，其他工具调用由相应客户端处理。

## 通知（ServerNotification）

| 协议项 | 类型 | 支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `thread/started` | 通知 | 是 | `watch` | 生成 `session` created |
| `thread/archived`、`thread/deleted` | 通知 | 是（新增） | `watch` | 生成 `session` archived/deleted；后台设备订阅也会收到 |
| `thread/readState/changed` | 通知 | 是 | `watch` | 已读状态 |
| `thread/settings/updated` | 通知 | 是（新增） | `watch` | 生成 `model` frame（模型、推理强度、审批策略） |
| `thread/tokenUsage/updated` | 通知 | 是 | `observeUsage`、`watch` | 用量和上下文 |
| `thread/goal/updated`、`thread/goal/cleared` | 通知 | 是 | `watch` | |
| `turn/started`、`turn/completed` | 通知 | 是 | `watch` | `turn.error` 现在也会作为时间线提示显示（新增） |
| `turn/plan/updated`、`turn/diff/updated` | 通知 | 是 | `watch` | |
| `item/started`、`item/completed` | 通知 | 是 | `codexItem` | `contextCompaction` 条目显示为"压缩上下文" |
| `item/agentMessage/delta`、`item/plan/delta`、`item/reasoning/*Delta` | 通知 | 是 | `watch` | |
| `item/reasoning/summaryPartAdded` | 通知 | 是（新增） | `watch` | 不同摘要段之间换行 |
| `item/commandExecution/outputDelta` | 通知 | 是 | `watch` | |
| `item/fileChange/outputDelta` | 通知 | 是（新增） | `watch` | 追加到 output |
| `item/fileChange/patchUpdated` | 通知 | 是（新增） | `watch` | 用 `item.updated` 替换 changes |
| `item/mcpToolCall/progress` | 通知 | 是（新增） | `watch` | 进度按行追加到 output |
| `serverRequest/resolved` | 通知 | 是 | `watch` | 其他客户端处理了审批后，卡片消失 |
| `error` | 通知 | 是（改） | `watch` | 以前写进连接状态，会让输入框一直处于"未连接"、无法发送。现在在当前 turn 插入"错误"或"正在重试"提示 |
| `warning`、`guardianWarning` | 通知 | 是（新增） | `watch` | 时间线提示 |
| `model/rerouted` | 通知 | 是（新增） | `watch` | 更新模型，并在时间线提示 |
| `mcpServer/startupStatus/updated` | 通知 | 部分（新增） | `watch` | 只显示 failed |
| `thread/compacted` | 通知 | 否 | | 已废弃，由 `contextCompaction` 条目代替 |
| `thread/name/updated`、`thread/status/changed`、`thread/unarchived`、`thread/closed`、`thread/reverted` | 通知 | 否 | | 会话列表会在刷新时同步。`thread/reverted` 之后，我们自己的 rollback 会主动重新加载 |
| `account/updated`、`account/rateLimits/updated` | 通知 | 否 | | 额度由 `QuotaStore` 按需读取。映射到额度面板需要改 service.ts 和 quota，超出本次范围 |
| `item/commandExecution/terminalInteraction` | 通知 | 否 | | 只是 stdin 回显，价值低 |
| `configWarning`、`deprecationNotice` | 通知 | 否 | | 不带 threadId，没有合适的显示位置 |
| `hook/*`、`item/autoApprovalReview/*`、`thread/realtime/*`、`fuzzyFileSearch/*`、`fs/changed`、`process/*`、`command/exec/outputDelta`、`windows*`、`externalAgentConfig/*`、`mcpServer/oauthLogin/completed`、`app/list/updated`、`skills/changed`、`model/verification`、`model/safetyBuffering/updated`、`turn/moderationMetadata`、`remoteControl/status/changed`、`account/login/completed`、`thread/queue/changed` 等 | 通知 | 否 | | 对应功能我们没有入口 |

## 客户端请求（ClientRequest）

| 协议项 | 类型 | 支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `initialize` | 请求 | 是 | `codex-stream.ts` | `experimentalApi: true` |
| `thread/start`、`thread/resume`、`thread/list`、`thread/turns/list` | 请求 | 是 | `createSession`、`watch`、`sessions`、`archived`、`older` | `archived` 用 `thread/list` 的 `archived: true` 取已归档对话，从缓存列表里剔除 |
| `thread/fork`、`thread/archive`、`thread/delete`、`thread/name/set` | 请求 | 是 | `sessionAction` | 会话菜单 |
| `thread/unarchive` | 请求 | 否 | | 界面上没有已归档列表 |
| `thread/revert` | 请求 | 是 | `revert` | DSH 0.4.65 按 `beforeTurnId` 撤回，仅支持持久化的分页会话。已验证 Codex 0.177.4。 |
| `thread/compact/start` | 请求 | 是（新增） | `compact` | 实现了 agent.ts 的 `compact` 和 `capabilities.compact`（接口和 service.ts 的 `case 'compact'` 由主线添加）。协议不接受压缩说明，传入非空说明时报错 |
| `thread/goal/get`、`thread/goal/set` | 请求 | 是 | `goal` | `thread/goal/clear` 未使用 |
| `thread/readState/update` | 请求 | 是 | `setRead` | |
| `turn/start`、`turn/steer`、`turn/interrupt` | 请求 | 是 | `send`、`steer`、`abort` | |
| `review/start` | 请求 | 是 | `review` | 只有实验连接接受 `delivery: detached` |
| `model/list`、`collaborationMode/list`、`skills/list` | 请求 | 是 | `capabilities` | |
| `mcpServerStatus/list` | 请求 | 是 | `mcpStatus` | |
| `account/read`、`account/rateLimits/read`、`account/usage/read` | 请求 | 是 | 额度和用量 | |
| `command/exec` | 请求 | 是 | `usageSummary` | 只读沙箱 |
| `fs/readFile`、`fs/createDirectory` | 请求 | 是 | `readFile`、`createWorkspace` | |
| `gitDiffToRemote` | 请求 | 不存在 | `workspaceDiff` | 两份 schema 里都没有。第一次收到 -32601 后，本连接隐藏这个功能，不会重复请求 |
| `fuzzyFileSearch` | 请求 | 否 | | 需要 composer 的 @ 文件补全界面 |
| `thread/shellCommand`、`thread/revert`、`thread/read`、`thread/items/list`、`config/*`、`plugin/*`、`marketplace/*`、`app/*`、`account/login/*`、`feedback/*`、`thread/queue/*`、`thread/realtime/*`、`process/*`、`project/*`、`remoteControl/*` 等 | 请求 | 否 | | 属于桌面端设置或管理功能，不在远程对话客户端的范围内 |

## 本次新增

- `thread/compact/start`：压缩上下文，主机不支持时隐藏。
- `item/permissions/requestApproval`：在 App 内批准（本轮或本会话）或拒绝，卡片列出权限范围（`permissions_text`）。
- 命令审批"允许并记住"：发送 `acceptWithExecpolicyAmendment`；没有命令规则时，用 `applyNetworkPolicyAmendment` allow 当前主机。会遵循 `availableDecisions` 和 `humanCommand` 的限制。
- `mcpServer/elicitation/request`：可以展示、拒绝和取消；链接模式和空表单可以接受，不再卡住 turn。
- 旧版 `execCommandApproval`、`applyPatchApproval` 审批。
- 本机连接自动回复 `item/tool/call`、`currentTime/read`、`account/chatgptAuthTokens/refresh`、`attestation/generate` 和未知请求。
- 通知：`item/fileChange/outputDelta`、`item/fileChange/patchUpdated`、`item/mcpToolCall/progress`、`item/reasoning/summaryPartAdded`、`thread/settings/updated`、`model/rerouted`、`warning`、`guardianWarning`、MCP 启动失败、`thread/archived`、`thread/deleted`。`error` 和 `turn.error` 改为在时间线中显示。

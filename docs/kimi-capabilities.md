# Kimi Code Server 能力对照

2026-12-12 在隔离主目录中启动 Kimi Code 2.9.0，读取服务端导出的 OpenAPI 与 AsyncAPI。以下新增功能适用于 DSH 插件 0.4.38，旧版主机以实际提供的协议为准。2.9 的 `agents/{agent_id}:close` 仅供侧聊，不能用来停止任意子 Agent。

核对日期：2026-12-02。依据本机 Kimi Code 2.8.1 的 `GET /openapi.json`（约 150 个端点）和 `GET /asyncapi.json`（28 种帧）、官方 [Server API](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/server-api.html) 与 [Remote Control](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/remote-control.html) 文档，并只读查看了本机官方桌面客户端打包代码和服务端动作分发表（只读，未运行任何写请求）。

我们通过 `https://code-rc.kimi.com/devices/{device_id}` 访问远程主机，路径与本机 Server API 相同。实现位置均在 `packages/core/src/kimi.ts`，除非另行注明。

注意：2.8.1 的 OpenAPI 只列出部分 `:{action}` 会话动作。服务端分发表（`aLn`）实际支持 `fork / compact / undo / cancel / wait / continue / btw / predict-prompt / cancel-prompt-prediction / restore / archive / delete / reload / takeover`，官方 Web 客户端也在用 `:undo`、`:compact`、`:fork`。`kimiSessionActions()` 只对 `Kimi Code Server API` 2.7/2.8 且带 `runSessionArchiveAction` 的主机补上这些动作，其他版本仍以 OpenAPI 为准。

## REST：会话与对话

| 端点或帧 | 用途 | 我们是否支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `GET /v1/remote/devices`（中转） | 列出账号下的远程设备 | 支持 | `devices()` 约 241 行 | 中转服务接口，不在本机 OpenAPI 中 |
| `GET /openapi.json` | 能力探测 | 支持 | `schema()` | 每台设备缓存一次，`deviceOptions(refresh)` 时刷新 |
| `GET /asyncapi.json` | WebSocket 协议说明 | 未用 | — | 仅用于本次调研 |
| `GET /api/v1/sessions` | 会话列表，`page_token` 分页 | 支持 | `sessions()` 约 252 行 | 未用 `archived_only` 等过滤 |
| `POST /api/v1/sessions` | 新建会话 | 支持 | `createSession()` | 只传 `metadata.cwd`；未传 `agent_config` |
| `GET /api/v1/sessions/{id}` | 读取单个会话 | 部分 | `service.ts` 冒烟检查 | 仅诊断使用 |
| `POST /api/v1/sessions/{id}/profile` | 改标题 / 读 agent 状态 | 支持 | `sessionAction('rename')`、`sessionModel()` | 空 body 只读；也可切换 plan/goal 等，但我们通过 prompts 传 |
| `POST /api/v1/sessions/{id}/title/generate` | 自动生成标题 | 默认 | `generateTitle()` | 仅新建远程会话，需托管 OAuth，不强制覆盖 |
| `POST /api/v1/sessions/{id}:predict-prompt` / `:cancel-prompt-prediction` | 输入建议 | 支持 | `predictPrompt()` | 需主机开启预测，可单独停用插件请求。主机允许返回空 |
| `GET /api/v1/sessions/{id}/warnings` | 会话警告（如 AGENTS.md 过大） | 未支持 | — | 可后续接到 notice |
| `POST /api/v1/sessions:archive` / `:restore` | 批量归档 / 恢复 | 未支持 | — | 我们只做单个归档 |
| `POST /api/v1/sessions/{id}:archive` | 归档 | 支持 | `sessionAction('archive')` | |
| `POST /api/v1/sessions/{id}:delete` | 删除 | 支持（按主机能力） | `sessionAction('delete')` | 2.8.1 OpenAPI 列出 |
| `POST /api/v1/sessions/{id}:fork` | 复制会话 | 支持 | `sessionAction('fork')` | OpenAPI 未列，按版本补齐 |
| `POST /api/v1/sessions/{id}:restore` | 取消归档 | 未支持 | — | 没有“已归档”列表 UI |
| `POST /api/v1/sessions/{id}:cancel` | 中断当前 turn（含后台任务） | 支持 | `abort()` 约 342 行 | 发送 `include_background: true`；老主机回退 `:abort` |
| `POST /api/v1/sessions/{id}/prompts/{prompt_id}:abort` | 撤回排队中的 prompt | 未支持 | — | 我们不排队发送 |
| `POST /api/v1/sessions/{id}:undo` | 回退一轮及之后所有轮（不回滚文件） | 支持 | `revert()` | 从用户消息旁或 `/ac-rollback` 选择指定轮次 |
| `POST /api/v1/sessions/{id}:compact` | 手动压缩上下文 | **本次新增（协议层）** | `compact()` 约 372 行；`service.ts` 的 `compact` 命令 | 暂无 UI 入口，见文末 |
| `POST /api/v1/sessions/{id}:continue` | 继续被中断 / 失败的 turn | 未支持 | — | 需要新的 UI 按钮 |
| `POST /api/v1/sessions/{id}:btw` | 只读侧聊子 agent | 未支持 | — | 需要子 agent 订阅与 UI |
| `POST /api/v1/sessions/{id}:wait` / `:reload` / `:takeover` | 等待空闲 / 重新加载配置 / 解除锁 | 未支持 | — | `:takeover` 有并发写风险，不自动调用 |
| `POST /api/v1/sessions/{id}/agents/{agent_id}:close` | 关闭子 agent | 未支持 | — | |
| `GET /api/v1/sessions/{id}/prompts` | 列出 prompt | 未支持 | — | |
| `POST /api/v1/sessions/{id}/prompts` | 发送消息 | 支持 | `send()` 约 254 行 | 文本、base64 图片、文本附件、skill、plan、goal、model、thinking、permission |
| `POST /api/v1/sessions/{id}/steer` | 运行中追加指令 | 支持 | `steer()` | |
| `POST /api/v1/sessions/{id}/prompts:steer` | 把已排队 prompt 转为 steer | 未支持 | — | |
| `GET /api/v1/sessions/{id}/agents/{agent_id}/turns` | 分页读历史 | 支持 | `older()`；`revert()` 核对最新一轮 | |
| `GET /api/v1/sessions/{id}/interactions` | 列出待处理审批 / 提问 | 未用 | — | 订阅成功后服务端会重发，不需要轮询 |
| `POST /api/v1/sessions/{id}/interactions/{iid}` | 回复审批 / 提问 | 支持 | `kimiAnswer()` 约 39 行 | 见下方“交互回复” |
| `GET /api/v1/sessions/{id}/context/summary` / `items` | 上下文组成 | 未支持 | — | 已用 `context` 帧显示用量 |
| `GET /api/v1/sessions/{id}/environment(s)` | 执行环境 | 未支持 | — | |
| `POST /api/v1/sessions/{id}/rating` / `export` | 满意度 / 导出诊断包 | 未支持 | — | |
| `GET /api/v1/sessions/{id}/media/{file_id}` | 下载 prompt 媒体 | 未支持 | — | 历史中的图片暂不回显 |
| `GET /api/v1/sessions/{id}/file-history/changes` / `content` | 每轮文件变更与快照 | 未支持 | — | 需要 `turn_number`，UI 已有基于工具调用的“本轮”diff |
| `POST /api/v1/sessions/{id}/fs:git_status` | 工作区 git 状态 | **本次新增** | `workspaceDiff()` 约 382 行 | |
| `POST /api/v1/sessions/{id}/fs:diff` | 单文件 git diff | **本次新增** | `workspaceDiff()` | 最多 60 个文件、4 并发 |
| `POST /api/v1/sessions/{id}/fs:list/read/stat/search/grep/...` | 会话内文件操作 | 未支持 | — | 文件预览使用会话下载接口 |
| `GET /api/v1/sessions/{id}/fs/{path}:download` | 下载会话文件 | 支持 | `readFile()` | 相对路径逐段编码，禁止外部符号链接 |
| `GET /api/v1/sessions/{id}/skills` | Skill 列表 | 支持 | `capabilities()` | |
| `POST /api/v1/sessions/{id}/skills/{name}` | 直接激活 Skill（斜杠命令） | 未用 | — | 我们通过 prompts 的 `skills` 字段实现 |
| `GET /api/v1/workspaces/{id}/skills` | 工作区 Skill | 未支持 | — | |
## REST：主机、配置与工具

| 端点或帧 | 用途 | 我们是否支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/config` | 默认模型 / thinking / 权限 | 支持 | `hostDefaults()` | 只读 |
| `POST /api/v1/config` | 修改主机配置 | 未支持 | — | 远程改配置风险大，有意不做 |
| `GET /api/v1/models` | 模型列表 | 支持 | `kimiModels()` | |
| `POST /api/v1/models/{tail}` | 设默认模型 | 未支持 | — | 会话内切模型走 prompts |
| `GET /api/v1/oauth/usage` | 额度 | 支持 | `quota()` | |
| `GET /api/v1/oauth/userinfo` | 识别设备登录的账号 | 支持 | `quota()` | 按用户 ID 合并同一 Kimi 账号的额度 |
| `GET /api/v1/oauth/region` / `auth` / `meta` / `healthz` | 区域与健康信息 | 未支持 | — | |
| `/api/v1/oauth/login`、`logout` | 主机端登录 | 未支持 | — | 登出会关闭远程控制，不应远程调用 |
| `/api/v1/providers*`、`/api/v1/catalog/*` | 模型供应商管理 | 未支持 | — | 主机管理功能 |
| `GET /api/v1/workspaces` / `POST` | 工作区 | 支持（创建） | `createWorkspace()` | 先 `fs:mkdir` 再登记 |
| `PATCH/DELETE /workspaces/{id}`、`trust`、`primary` | 工作区管理 | 未支持 | — | |
| `GET /api/v1/fs:browse` / `fs:home` / `fs:suggest` | 浏览主机目录 | 未支持 | — | 新建会话时手填路径 |
| `POST /api/v1/workspace/fs:list` | 文件树 | 支持 | `directory()` | 按工作区和相对路径列出直接子项 |
| `GET /api/v1/fs:content` | 读主机文件 | 未使用 | — | 预览使用限定会话的下载接口 |
| `PUT /api/v1/fs:content` | 写主机文件 | 未支持 | — | 有意不做 |
| `POST /api/v1/fs:mkdir` | 建目录 | 支持 | `createWorkspace()` | |
| `POST /api/v1/files` 等 | 上传附件 | 未支持 | — | 图片用 base64 内联，文本附件拼进正文 |
| `GET /api/v1/mcp/servers` | MCP 服务器配置 | **本次新增** | `mcpStatus()` 约 400 行 | 接入现有 MCP 状态面板 |
| `GET /api/v1/mcp/auth-statuses` | MCP 登录状态 | **本次新增** | `kimiMcpRows()` 约 79 行 | |
| `GET /api/v1/tools?session_id=` | 本会话已加载的工具 | **本次新增** | `kimiMcpRows()` | 按 `mcp_server_id` 计数（名称中非 `[A-Za-z0-9_-]` 字符被替换为 `_`） |
| `POST/PUT/DELETE /api/v1/mcp/servers*`、`mcp/auth:*` | MCP 增删改与 OAuth | 部分支持 | `checkMcp()` | 仅验证、添加和删除本插件的主机级配置，通用编辑与 OAuth 未接入 |
| `/api/v1/capabilities*`、`/api/v1/plugins*` | 插件与扩展 | 未支持 | — | |
| `POST /api/v1/search` | 全局搜索 | 未支持 | — | |
| `/api/v1/hosts*` | SSH 远程主机 | 未支持 | — | |
| `/api/v1/remote-control*` | 远程控制开关与设备 | 未支持 | — | 远程关闭会断开自己 |
| `/api/v1/feedback*`、`/api/v1/shutdown` | 反馈 / 关机 | 未支持 | — | 有意不做 |

## WebSocket `/api/v1/ws`

| 端点或帧 | 用途 | 我们是否支持 | 位置 | 备注 |
| --- | --- | --- | --- | --- |
| `ping` → `pong` | 心跳：服务端每 10 s 一次，20 s 收不到客户端帧就断开 | 支持 | `watch()` 约 407 行 | 另外每 10 s 主动发 `pong`；25 s 无帧重连 |
| `subscribe` / `response` | 订阅会话 | 支持（本次加固） | `watch()` | 按 `request_id` 匹配；失败重试见下文 |
| `unsubscribe` | 取消订阅 | 未用 | — | 每会话一条连接，关闭即释放 |
| `turns` | 最新一页历史快照 | 支持 | `reduceFrame()` 约 103 行 | |
| `turns.failed` | 历史加载失败 | 支持 | `reduceFrame()` | 40401 时我们也会合成一条 |
| `turns.removed` | undo 后移除的轮次 | 支持 | `reduceFrame()` | |
| `turn.started` / `turn.ended` | 轮次状态 | 支持 | `reduceFrame()` | |
| `turn.updated` | 步骤结束 / 模型请求重试状态 | **本次新增** | `reduceFrame()` | 写入 `turn.steps[index-1]` 与 `turn.retry` |
| `item.started` / `item.ended` / `item.updated` / `item.delta` / `item.removed` | 消息与工具调用 | 支持 | `reduceFrame()` | |
| `interaction` | 审批 / 提问 | 支持（本次加固） | `reduceFrame()` | 订阅成功后先清空再接收服务端重发的待处理项 |
| `agent` | 运行状态、`compacting`、模型、thinking、权限 | 支持（本次补全） | `reduceFrame()` | 新增 `status`、`compacting` 字段 |
| `context` | 上下文用量 | 支持 | `reduceFrame()` | |
| `goal` | 目标 | 支持 | `reduceFrame()` | |
| `todo` | 待办 / 计划 | 支持 | `reduceFrame()` | 映射为 `plan` |
| `notice` | 实时警告（如压缩未完成） | **本次新增** | `reduceFrame()` | 存入 `conversation.notice` |
| `task.list` / `task` | 后台 shell / 子 agent 任务 | 支持 | `reduceFrame()` 与 DSH 任务页 | 按所属 Agent 区分同名任务，保留最近 40 个结束状态，按 `child_agent_id` 和 `agent_refs` 读取子对话 |
| `task.output` / `task.watch` / `task.unwatch` | 任务输出流 | 支持 | `KimiTaskPort` | 复用原连接，按偏移去重，收起后到期自动退订 |
| `task.stop` / `task.background` | 停止 / 转后台任务 | 支持 | `KimiTaskPort` | 按 session、agent、task 定位，不重放写请求 |
| `session`、`workspace`、`config`、`invalidated`、`event.*` | 全局事件 | 部分 | `service.ts` 处理 `session` | 断线期间不重放，靠 60 s 列表刷新 |

## 交互回复（`POST .../interactions/{id}`）

| 字段 | 支持 | 说明 |
| --- | --- | --- |
| `kind: approval` + `decision` | 支持 | approved / rejected / cancelled |
| `scope: session`（本会话允许） | 支持 | UI 的“本会话内批准” |
| `feedback` | 支持 | 拒绝时附带说明 |
| `selected_label` | **本次新增（协议层）** | 透传；UI 尚未提供带标签选项的计划审阅 |
| `answers` 的 `single / multi / other / multi_with_other / skipped` | 支持 | UI 的 `multiWithOther` 会转成 `multi_with_other` |
| `dismissed: true` | **本次修复** | 服务端要求 `answers` 与 `dismissed` 二选一，旧实现同时发送，导致“放弃回答”返回 40001 |
| `method` | 支持 | |

## 连接稳定性：本次发现与修复

| 问题 | 影响 | 修复 |
| --- | --- | --- |
| `onerror` 与 `onclose` 对同一 socket 各触发一次 | 旧代码已有 `closed` 去重，但看门狗定时器是外层共享变量，`stop()` 与重连清理的是“最近一次”的定时器 | 每个 socket 用自己的看门狗和 `teardown`，只有第一次关闭生效；新增测试确认只重连一次并恢复订阅 |
| 收到任何帧都调用 `gates.success()` | 同一主机其他会话正在退避时被提前清零，形成重连风暴 | 只有 `turns` 快照或服务端 `ping` 才算连接可用 |
| 订阅失败（`response.code != 0`）只改状态 | 停在“正在连接”，不重试、不重连 | 按官方客户端：40001/40401/40930 报告一次；其他错误按 250 ms 起倍增（上限 4 s）在原 socket 重试，8 次后改为每 30 s 一次 |
| 回复 `ping` 时 `send` 抛错被当成“无法解析远程消息” | socket 已断但不重连，直到 25 s 看门狗 | 发送失败立即关闭并重连；JSON 解析失败直接忽略 |
| `onopen` 中 `subscribe` 抛错未捕获 | 连接卡住 | 统一走 `transmit()`，失败即重连 |
| 握手被拒（token 被服务端提前吊销）一直用旧 token | 无限重连仍失败 | 连续 2 次未打开就强制刷新一次 token（每 5 分钟最多一次） |
| token 刷新遇到 5xx / 429 也报“登录已过期” | 被判为致命错误，所有会话停住，需要手动重新授权 | 只有 4xx 拒绝才是致命；5xx 为可重试，429 走限流退避 |
| 重连后已结束的审批卡片残留 | 用户点击后报 40902 | 订阅成功时下发 `interaction` reset，随后服务端重发仍待处理的项 |
| `onFrame` 回调抛错 | 被吞掉并显示“无法解析远程消息” | 回调错误与解析错误分开，不影响连接 |

## 本次新增项

- 远程消息撤回使用 `revert()` → `:undo`，传入第一条用户消息所在轮次的 `turn_id` 和 `agent_id=main`。在 2.9.0 上验证了撤回首轮以及撤回后继续发送。
- 压缩上下文：`compact()` → `:compact`，`capabilities.compact`，`service.ts` 新增 `compact` 命令（尚无 UI 按钮）。
- 工作区改动：`workspaceDiff()` → `fs:git_status` + `fs:diff`，`capabilities.workspaceDiff`，复用“改动 → 工作区”。
- MCP 状态：`mcpStatus()` 合并 `/mcp/servers`、`/mcp/auth-statuses`、`/tools`，复用会话 MCP 面板。
- 帧：`turn.updated`、`notice`、`task.list`/`task`、`agent.status/compacting`、`interaction` reset。
- 交互回复：修复 `dismissed`，透传 `selected_label`。
- 2.8 会话动作探测：`kimiSessionActions()`，补齐 OpenAPI 漏列的 `fork / undo / compact`。
- 连接修复见上表，测试在 `packages/core/tests/kimi.test.ts`。

## 仍未支持（主要原因）

- `:continue`、原生 `:btw` 与 `notice`、`compacting` 的单独展示尚未接入。DSH 通用侧聊使用独立会话。
- `file-history/*`：需要 `turn_number` 与新的 diff 视图；现有“本轮 / 全部”已用工具调用中的 diff。
- 附件上传（`/api/v1/files`）与历史图片回显（`media/{file_id}`）：需要原生层二进制上传。
- 主机配置、供应商、插件、其他 MCP 的增删、远程控制开关、关机等管理接口：远程调用风险高或会切断自身连接，有意不做。

# Qoder 接入说明

## 接入范围

App 同时提供两个独立 Provider，不能把“本机 CLI 可用”当作“在线账号已登录”。

| Provider | 通道 | 状态 |
| --- | --- | --- |
| `qoder` | 本机 `qodercli` 官方 Agent SDK，stdin/stdout JSON Lines | 已接入 |
| `qoder-web` | `qoder.com/m` 同源 REST/SSE，WebKit 仅用于登录 | 已接入；属于未公开协议，可能随 Qoder 服务端调整 |

Cloud Agents API（`api.qoder.com` + PAT）和 ACP 没有接入。登录完成后，会话、消息、审批、事件流和额度均由插件内的 Node.js 处理。

## 本机 Qoder CLI

- 复用 `ClaudeClient`，只替换品牌、会话存储和启动参数。
- 启动参数：`--print --output-format stream-json --input-format stream-json --session-mirror --permission-prompt-tool stdio --include-partial-messages`；新建或续聊分别追加 `--session-id <id>`、`--resume <id>`。
- 默认以完全访问启动（`--permission-mode bypass_permissions`），可在设置中关闭或追加参数、环境变量。运行中切换权限时控制请求的取值是 `default`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`（驼峰写法，下划线写法会报错）。
- 从 `~/.qoder/projects/<项目>/<会话>.jsonl` 和旁边的 `<会话>/state.json` 跨项目读取会话；删除时移到废纸篓。
- `qodercli login` 输出设备授权 URL，App 打开浏览器并等待 CLI 退出状态。
- 支持正文、思考、工具调用及参数增量、`can_use_tool` 审批、中断、模型与权限切换、斜杠命令和 Skills。
- `authentication_failed` 会结束当前 turn 并提示登录，不会一直保持“正在连接”。

官方资料：
- SDK 工作方式：<https://docs.qoder.com/cli/sdk/how-it-works>
- 输入与流式输出：<https://docs.qoder.com/cli/sdk/input-modes>、<https://docs.qoder.com/cli/sdk/streaming-output>
- 审批与用户输入：<https://docs.qoder.com/cli/sdk/user-input>
- 会话控制与存储：<https://docs.qoder.com/cli/sdk/session-control>、<https://docs.qoder.com/cli/sessions>
- 鉴权：<https://docs.qoder.com/cli/sdk/authentication>

## Qoder 在线

### 登录与设备

- `apps/dsh-plugin/system/Apple.swift` 通过临时 WebKit 登录页打开 `https://qoder.com/m/sessions`。由官网处理登录跳转。`apps/dsh-plugin/src/runtime/qoder.mjs` 保存加密的本站 Cookie，处理更新、请求和事件流。
- 界面始终区分“Qoder 本机”（`qoder`）和“Qoder 在线”（`qoder-web`）：账号卡片、侧边栏、新建会话、聊天标题、手机筛选与额度列表均独立显示。
- 在线请求仅允许 `https://qoder.com/api/v1/` 和 `/api/v2/`，拒绝路径穿越和其他 origin。
- 插件确认登录后，注册或复用移动设备并刷新在线环境。
- 请求携带 `X-Qoder-Mobile-Device-Id` 和对应的 `qoder_mobile_device_id` Cookie；普通接口使用 `X-Qoder-Remote-Api-Version: 4`，remote/qcloud 接口和事件流使用 `6`。
- 通知设置用的 `/mobile/me/devices/{id}/bind` 不属于登录前置条件；设备注册成功后即可使用原生协议。HTTP 200 中的 `errorCode + errorMessage` 也按失败处理，网络错误不会被吞成“未连接”。
- 退出账号会关闭事件流，清理插件保存的登录状态及 Cookie。

### 会话与实时协议

- 环境：`GET /api/v1/remote/environments`，并合并 legacy remote-control 设备。服务端标记为 `type: cloud` 的环境显示为「Qoder 云端」，默认的 `default` 显示为「Qoder 云端（默认）」。自定义云环境名称会跟在标签后面。
- 会话：按环境查询 `/api/v1/remote/sessions`，排除归档，按最近结束时间分页；模型和权限来自会话 `external_metadata`。
- 历史：读取事件日志后按 sequence 重建对话。遇到只有状态事件的页面会继续向前读取，直到找到消息或翻到末页。桌面端可能只通过 SSE 通知历史已同步，客户端收到历史通知、发现序号缺口或重连时，会从 REST 补读消息。
- 新建：先建立本地 `draft:` 会话，首次发送时创建远端会话；服务层收到真实 session ID 后迁移 Hub、Pool 和当前选中项。
- 消息：`POST /api/v1/remote/sessions/{id}/events`；支持文本、图片和文本附件。
- 实时：`/api/v1/remote/sessions/{id}/events/stream?from_sequence_num=...`，使用原生 SSE。空行分帧，多行 `data:` 拼接，跨网络分片保留 carry；按 event key 和 sequence 去重。
- 断线从最后 sequence 重连，退避从 1 秒指数增长至最多 30 秒；没有监听者时不重连。原生流使用唯一令牌隔离旧连接，并可取消尚未完成的连接。
- 控制：`set_model`、`set_permission_mode`、`set_plan_mode`、`interrupt`。
- 审批与问题使用网页端真实的 `outcome / allowed / payload` 响应结构，而不是本机 CLI 的 `behavior / updatedInput`。

## 额度与用量

三者保持独立，不能互相替代：

1. **对话 token 用量**：本机和在线都从实际 Agent SDK 风格消息读取 `message.usage`，统一计算 input/output/cache，记录 ID 带真实 Provider 前缀，避免同会话 ID 冲突。上下文窗口占用不计入消费。
2. **在线账号 Credits**：读取 `/api/v2/me/usages/big_model_credits`，分别展示套餐、加油包及接口实际返回的共享 Credits；数字字符串会归一化，重置时间支持秒和毫秒。
3. **套餐信息**：读取 `/api/v1/me/userplan`，只展示真实返回的套餐名。

缺失字段保持未知，不伪造 0 余额。`QuotaStore` 只维护额度清单，用户打开或显式刷新时读取；失败保留旧快照并显示错误，不做后台额度轮询。同一在线账号的多个环境共享一个 `QoderClient`，并发 Credits 请求通过 in-flight task 去重，也不按设备累加余额。

## 验证边界

已自动验证：

- 本机 CLI resume 参数、本机设备名称、Skills、斜杠命令和未登录失败。
- 在线 SSE 分片与多行 data、跨事件正文/思考/工具参数、控制请求解决、环境过滤、运行状态、模型能力、设备注册复用。
- 首次消息创建远端会话、审批负载、历史分页、事件与用量去重、按最后 sequence 重连。
- Credits 数字字符串、套餐/加油包分离、缺失数据、同账号请求去重，以及本地/在线用量记录隔离。
- 本机/在线 Provider 名称与筛选隔离；登录恢复覆盖未登录、HTTP 200 API 错误和网络失败，通知绑定不参与登录。
- 全量 `npm test`、`npm run typecheck`、`npm run lint` 和 macOS Release 构建。

真实账号已验证登录恢复、环境发现、会话首页、历史读取及 Credits 余额读取。尚待验证的操作包括真实会话中的消息收发、中断与审批、新会话 ID 迁移，以及余额数值与官网的一致性。

`apps/dsh-plugin/tests/qoder-transport.test.ts` 和 `packages/core/tests/qoder.test.ts` 验证登录信息轮换、重载、退出、UTF-8 分片、事件流与会话处理。

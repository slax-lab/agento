# 远程协议核验记录

核验日期：2026-11-27。区分运行验证、安装包实现与公开文档，避免把文档存在等同于产品可用。

## Kimi：已运行验证

官方来源：[Remote Control](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/remote-control.html)、[Server API](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/server-api.html)、[官方远程客户端](https://code-rc.kimi.com/)。

1. OAuth Device Authorization：`POST https://auth.kimi.com/api/oauth/device_authorization`。
2. Device token / refresh token：`POST https://auth.kimi.com/api/oauth/token`。
3. 使用官方远程前端的公开 client ID，并为 Agent Connect 创建新的随机 device ID。
4. `GET https://code-rc.kimi.com/v1/remote/devices`：实测可直接用 OAuth Bearer token，不需要复制浏览器 Cookie。
5. 远程设备 base：`https://code-rc.kimi.com/devices/{device_id}`。同一 token 能直接访问设备代理 API。
6. 实例 `GET /openapi.json` 与 `GET /asyncapi.json` 是版本依据，实测版本 2.7.3。
7. 实测会话列表 `GET /api/v1/sessions?page_size=50`，分页为 `next_page_token`。v2 返回 404。
8. 历史/实时使用 `wss://code-rc.kimi.com/devices/{device_id}/api/v1/ws`，握手 `Authorization: Bearer ...`，发送 `subscribe`（包含 `request_id` 与 `session_id`）。
9. `turns` 为权威快照；`item.delta` 增量追加；`item.ended` 替换整个 item；`interaction` 包含审批/提问。
10. 服务端约每 10 秒 ping，客户端回复 pong；25 秒没有消息则重连并重新订阅。

以上 Bearer 远程代理路径已做真实读写验证。OAuth、relay 和 Server API 仍是供应商可变接口，应保留协议回归测试，不承诺长期不变。

## Codex：Mac 设备注册、配对、读取与收发已实测通过

公开来源：[Remote connections](https://learn.chatgpt.com/docs/remote-connections)、[App Server](https://learn.chatgpt.com/docs/app-server)、[OpenAI Codex 源码](https://github.com/openai/codex/tree/main/codex-rs/app-server-transport/src/transport/remote_control)。

本机 `/Applications/ChatGPT.app` 搭载的 Codex CLI 为 `0.171.0-alpha.13.2`。还检查了该用户安装包的打包 JS 与设备签名模块，以确认客户端实际行为；没有复制已有设备私钥。

已通过当前用户的本机 ChatGPT 登录令牌进行只读验证：

```text
GET https://chatgpt.com/backend-api/wham/remote/control/environments
HTTP 200 → items / cursor
5 个环境，2 个在线
```

读取设备目录和获得主机访问权是两个独立步骤。

逐台分页查询 `GET /environments/{environment_id}/clients?limit=100`，仅把匹配本插件的 client_id 视为已配对。

安装包中观察到的后续流程：

```text
POST /backend-api/wham/remote/control/client/enroll/start
  → client_id + account_user_id + device_key_challenge

OpenAI OAuth PKCE 二次验证
  scope = codex.remote_control.enroll
  reauth = remote_control, max_age = 0

本机设备密钥签名（ecdsa_p256_sha256）

POST /backend-api/wham/remote/control/client/enroll/finish
  → remote_control_token + expires_at + scopes

POST /backend-api/wham/remote/control/client/pair
  → 请求体 {client_id, manual_pairing_code}，或 {client_id, pairing_code}

WSS /backend-api/wham/remote/control/client
```

WebSocket 握手实现包含：`x-codex-client-id`、`x-codex-protocol-version: 3`、`x-codex-client-session-token`。服务器发 `device_key_challenge`，客户端签名后返回 `device_key_proof`。签名绑定 account、client、nonce、origin/path、token hash、有效期和权限，不能仅复制扫码内容替代。

消息层以 `client_message` / `server_message` 信封承载 App Server RPC，包含 `env_id`、`stream_id`、`seq_id`，还涉及 ACK、cursor 重放和分段。App Server 的 `thread/list`、`thread/read`、`turn/start` 只有在这条真实设备控制通道建立后才代表目标桌面实例。

当前插件的凭据与设备密钥由 `apps/dsh-plugin/src/runtime/storage.mjs` 和 `apps/dsh-plugin/system/Apple.swift` 管理。最新协作接入与测试范围见 [远程 Agent 调研](remote-agents.md)。

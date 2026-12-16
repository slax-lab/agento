# Agento

[English](README.md) · **简体中文**

用 **Agent Connect** 把 Codex、Kimi Code 等编程 Agent 接入 Mac 上的 DeepSeek Harness（DSH），离开电脑后还能用手机继续同一条对话。

[下载最新版插件](https://github.com/slax-lab/agento/releases/latest) · [安卓下载](https://www.pgyer.com/agentconnect) · [iPhone 与手机配对](apps/mobile/README.zh-CN.md)

## 在 DSH 里安装

支持 macOS 14 及以上版本，Apple 芯片和 Intel 共用同一个成品包。装好 DSH 就能用，无需打开终端、编译或签名。

1. 打开「插件 → 添加插件 → 安装第三方插件」。
2. 把下方包名粘贴到「包名或地址」。需要示例时，可以展开 DSH 自带的「插件安装引导和示例」。
3. 核对包名和版本，确认安装。只有 DSH 提示时才需要重启。

```text
dsh-agent-connect
```

**后续更新**　按包名安装后，打开「插件 → 刷新」，找到 Agent Connect，点击「更新到新版本」即可。

**指定版本安装**　首次安装只填包名时，DSH 使用的 pnpm 可能会跳过仍在观察期的新版本。需要指定版本时，从[最新 Release](https://github.com/slax-lab/agento/releases/latest) 复制带版本号的包名，例如 `dsh-agent-connect@0.4.80`，粘贴到「包名或地址」，确认版本后再安装。

**手动安装**　打开[最新 Release](https://github.com/slax-lab/agento/releases/latest)，在 **Assets** 下下载文件名以 `dsh-agent-connect-` 开头的 **`.tgz`**。保留压缩包原样，把文件的完整路径粘贴到「包名或地址」。跳过 **Source code** 源码包。以后升级时需要手动选择新包。

## 接入第一个 Agent

打开「设置 → Agent 连接」。在「远程 Agent」中选择要连接的 Agent 并授权。使用本机 Agent 时，在「本机 Agent」中启用已配置的 CLI。新建对话时先选 Agent，再选对应的项目和模型。

新建或继续对话时，可在输入框左下角选择权限。Codex 按项目提供只读、工作区可写或完全访问。Kimi Code 和 Claude Code 显示各自的审批模式。手动选择只用于当前设备、项目和对话，从下一轮发送生效。

在支持撤回的 Codex 或远程 Kimi Code 会话中，将鼠标移到自己的消息上，点击「从这里撤回」，也可通过 `/ac-rollback` 选择提问。确认后会在原会话中删除这轮及之后的全部对话，无法撤销。工作区文件保持不变。

想在手机上继续时，打开「设置 → Agent 连接 → 手机 App」，用 Agent Connect 扫描一次性二维码。保持 Mac 在线即可，无需在手机上重新登录各个 Agent，也无需自己部署中转服务。

[插件使用指南](apps/dsh-plugin/README.zh-CN.md) · [手机配对](apps/mobile/README.zh-CN.md) · [开发文档](docs/README.zh-CN.md) · [许可证](LICENSE)

## 更多 Agent

在 **Agent 连接 → 本机 Agent** 启用 Qwen Code（`qwen --acp`）、Hermes（`hermes-acp`）或 OpenCode（`opencode acp`）。先在命令行完成登录，启用后插件才会启动对应工具。

在「Agent 连接 → 远程 Agent」中展开要连接的 Agent。使用 Codex 时，在对应账号下点击「配对设备」。Kimi Code 授权后会列出设备。使用 WorkBuddy 时，先选择电脑助手或云端任务。连接后，回到 DSH 输入框选择目标。

| 服务 | 连接方式 |
| --- | --- |
| WorkBuddy | 使用已授权应用的 OAuth 访问令牌，选择电脑助手或云端任务。电脑助手沿用账号下同一条对话。令牌过期后需重新连接。 |
| OpenCode Server | 服务地址和默认 `opencode` 用户的密码（如有） |
| Qwen Code Serve | HTTP 桥接服务地址和服务令牌，选择已信任的工作区 |
| Hermes API Server | 支持会话接口的 API 地址和服务密钥 |
| OpenClaw Gateway | WebSocket 地址和网关令牌，若提示配对请在网关批准设备 |
| Microsoft AHP | WebSocket 地址和可选的访问令牌。多 Agent 主机需填写提供方 ID |

远程地址使用 HTTPS 或 WSS，只有本机回环地址可以使用 HTTP 或 WS。服务连接支持文本对话，附件、模型、审批和会话操作的支持范围因协议而异。

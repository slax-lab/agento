# Agent Connect for DeepSeek Harness

[English](README.md) · **简体中文**

在 macOS 上直接通过 DSH 侧边栏和输入框使用本机与远程编程 Agent。这是 [Agento](https://github.com/slax-lab/agento) 的 Mac 插件。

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

进入「设置 → Agent 连接」，添加远程设备或启用配置好的本机 Codex、Kimi Code、Claude Code、OpenCode 等 CLI。启用前请检查各 Agent 的启动权限。完全访问允许 CLI 修改文件和运行命令，关闭后遵循 CLI 自身的权限配置。

## 在项目里工作

- 新建对话时先选 Agent。远程 Codex 和 Kimi Code 支持浏览目标设备的目录，或输入那台设备上的绝对路径。
- 点击模型选择器或输入 `/model` 切换模型。Kimi 按提供方分组，本机 Kimi 需要 CLI 支持 `kimi provider list --json` 才能读取模型列表。
- 悬停预览进度、Agent 或后台任务，点击「详情」查看对应内容。用 `/ac-progress`、`/ac-agents`、`/ac-jobs` 分别打开各自的列表，用 `/ac-native` 打开远端会话工具。不同设备可提供的[底栏统计和会话功能](../../docs/session-protocols.zh-CN.md)有所不同。
- 新建或继续对话时，可在输入框左下角选择权限。Codex 按项目提供只读、工作区可写或完全访问。Kimi Code 和 Claude Code 显示各自的审批模式。手动选择只用于当前设备、项目和对话，从下一轮发送生效。
- 在支持撤回的 Codex 或远程 Kimi Code 会话中，将鼠标移到自己的消息上，点击「从这里撤回」，也可通过 `/ac-rollback` 选择提问。确认后会在原会话中删除这轮及之后的全部对话，无法撤销。工作区文件保持不变。
- 打开对话查看历史消息和附件。离线时可以查看已缓存的内容。如果原设备和缓存中都没有附件，历史消息可能只显示路径。
- 在已完成的回复下分叉，可保留截至该轮的历史。侧栏菜单可复制完整对话。部分旧版 Kimi 服务和本机 ACP 会话仅支持任务结束后完整分叉。
- 在 DSH 对话里输入 `@Agent` 自动匹配，或输入 `@Kimi Code` 指定 Agent。批准前请核对设备、项目和任务。主对话能调用 Agent Connect MCP 时才提供 Agent 候选，接收任务无需配置 MCP。
- 使用 Codex 或兼容的本地客户端时，在新对话的第一条消息里点名即可注册工具。远程 Codex 需要服务端支持动态工具。没有注册工具的旧线程不能调度。
- 需要用 Kimi Code Web 发起调度时，在「Agent 连接 → 权限」里验证并启用主机级 MCP。Kimi 主机需要能通过回环端口 47823 连接到这台 Mac 上的 MCP。验证失败时可直接用 DSH 发起调度。在同一设置页可移除服务。

## 配对手机

打开「设置 → Agent 连接 → 手机 App」，使用配套 App 扫码。二维码包含密钥，五分钟后过期，请勿转发。两端都需要支持 `ac2`，旧设备升级后需重新扫码。使用期间请保持 Mac 在线，并从配对列表中移除遗失的手机。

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

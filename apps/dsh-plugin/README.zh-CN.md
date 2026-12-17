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

**指定版本安装**　首次安装只填包名时，DSH 使用的 pnpm 可能会跳过仍在观察期的新版本。需要指定版本时，从[最新 Release](https://github.com/slax-lab/agento/releases/latest) 复制带版本号的包名，例如 `dsh-agent-connect@0.4.87`，粘贴到「包名或地址」，确认版本后再安装。

**手动安装**　打开[最新 Release](https://github.com/slax-lab/agento/releases/latest)，在 **Assets** 下下载文件名以 `dsh-agent-connect-` 开头的 **`.tgz`**。保留压缩包原样，把文件的完整路径粘贴到「包名或地址」。跳过 **Source code** 源码包。以后升级时需要手动选择新包。

进入「设置 → Agent 连接」，添加远程设备或启用配置好的本机 Codex、Kimi Code、Claude Code、OpenCode 等 CLI。启用前请检查各 Agent 的启动权限。完全访问允许 CLI 修改文件和运行命令，关闭后遵循 CLI 自身的权限配置。

## 在项目里工作

- 右键点击离线设备的分组或对话，选择「移除离线设备」，也可以在「设置 → Agent 连接 → 远程 Agent」中移除。此操作保留远端对话和配对。展开「已移除的设备」可恢复显示。

- 新建对话时先选 Agent。远程 Codex 和 Kimi Code 支持浏览目标设备的目录，或输入那台设备上的绝对路径。
- 点击模型选择器或输入 `/model` 切换模型。Kimi 按提供方分组，本机 Kimi 需要 CLI 支持 `kimi provider list --json` 才能读取模型列表。
- 悬停预览进度、Agent 或后台任务，点击「详情」查看对应内容。用 `/ac-progress`、`/ac-agents`、`/ac-jobs` 分别打开各自的列表，用 `/ac-native` 打开远端会话工具。不同设备可提供的[底栏统计和会话功能](../../docs/session-protocols.zh-CN.md)有所不同。
- 新建或继续对话时，可在输入框左下角选择权限。Codex 按项目提供只读、工作区可写或完全访问。Kimi Code 和 Claude Code 显示各自的审批模式。手动选择只用于当前设备、项目和对话，从下一轮发送生效。
- 在 DSH 原生主会话中，将鼠标移到本轮第一条提问上，点击「从这里撤回」，或用 `/ac-rollback` 选择提问。确认后在同一工作区继续，保留此前的轮次，原会话进入归档。撤回第一轮会打开空白会话。工作区文件保持不变。
- 在支持撤回的 Codex 或远程 Kimi Code 会话中，将鼠标移到自己的消息上，点击「从这里撤回」，也可通过 `/ac-rollback` 选择提问。确认后会在原会话中删除这轮及之后的全部对话，无法撤销。工作区文件保持不变。
- 打开对话查看历史消息和附件。离线时可以查看已缓存的内容。如果原设备和缓存中都没有附件，历史消息可能只显示路径。
- 在侧栏右键点击会话，选择「移到文件夹」即可新建或选择文件夹。右键点击文件夹可单独置顶、重命名或解散。切换分组方式后，文件夹仍会显示。文件夹菜单左侧的绿点表示有未读的完成消息，黄点表示待操作，红点表示有未读的执行错误。折叠时也可以同时显示三种提示。解散时会话回到原分组。
- 在远程会话的侧栏菜单或标题菜单中选择「复制 Session ID」，即可复制 Codex 的线程 ID 或 Kimi Code 的原始会话 ID。
- 在已完成的回复下分叉，可保留截至该轮的历史。侧栏菜单可复制完整对话。部分旧版 Kimi 服务和本机 ACP 会话仅支持任务结束后完整分叉。
- 在 DSH 对话里输入 `@Agent` 自动匹配，或输入 `@Kimi Code` 指定 Agent。批准前请核对设备、项目和任务。主对话能调用 Agent Connect MCP 时才提供 Agent 候选，接收任务无需配置 MCP。
- 使用 Codex 或兼容的本地客户端时，在新对话的第一条消息里点名即可注册工具。远程 Codex 需要服务端支持动态工具。没有注册工具的旧线程不能调度。
- 需要用 Kimi Code Web 发起调度时，在「Agent 连接 → 权限」里验证并启用主机级 MCP。Kimi 主机需要能通过回环端口 47823 连接到这台 Mac 上的 MCP。验证失败时可直接用 DSH 发起调度。在同一设置页可移除服务。

## 配对手机

打开「设置 → Agent 连接 → 手机 App」，使用配套 App 扫码。二维码包含密钥，五分钟后过期，请勿转发。两端都需要支持 `ac2`，旧设备升级后需重新扫码。使用期间请保持 Mac 在线，并从配对列表中移除遗失的手机。

## 本机 ACP

先在终端里配置好要使用的 CLI，再打开 **设置 → Agent 连接 → 本机 Agent**，启用对应工具。若没有自动识别，展开「显示未检测到的 Agent」并指定可执行文件路径。

| Agent | 启动命令 |
| --- | --- |
| Kimi Code | `kimi acp` |
| OpenCode | `opencode acp` |
| Qwen Code | `qwen --acp` |
| Hermes | `hermes-acp` |

Kimi Code 和 OpenCode 可在新建对话前读取模型。若 CLI 只在创建会话后返回模型，首次发送使用 CLI 默认配置。权限、命令、分叉和删除以当前 CLI 支持的功能为准。插件的单次自动批准默认关闭。

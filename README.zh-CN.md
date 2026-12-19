# Agento

[English](README.md) · **简体中文**

用 **Agento** 把 Codex、Kimi Code 等编程 Agent 接入 Mac 上的 DeepSeek Harness（DSH），离开电脑后还能用手机继续同一条对话。

[下载最新版插件](https://github.com/slax-lab/agento/releases/latest) · [安卓下载](https://www.pgyer.com/agentconnect) · [iPhone 与手机配对](apps/mobile/README.zh-CN.md)

[Kanban 任务看板](apps/dsh-connect-agent/README.zh-CN.md) 是独立的 DSH 插件，支持本地任务、飞书同步与 Agent 指派。

## 在 DSH 里安装

支持 macOS 14 及以上版本，Apple 芯片和 Intel 共用同一个成品包。装好 DSH 就能用，无需打开终端、编译或签名。

1. 打开「插件 → 添加插件 → 安装第三方插件」。
2. 把下方包名粘贴到「包名或地址」。需要示例时，可以展开 DSH 自带的「插件安装引导和示例」。
3. 核对包名和版本，确认安装。只有 DSH 提示时才需要重启。

```text
dsh-agent-connect
```

**后续更新**　按包名安装后，打开「插件 → 刷新」，找到 Agento，点击「更新到新版本」即可。

**指定版本安装**　首次安装只填包名时，DSH 使用的 pnpm 可能会跳过仍在观察期的新版本。需要指定版本时，从[最新 Release](https://github.com/slax-lab/agento/releases/latest) 复制带版本号的包名，例如 `dsh-agent-connect@0.4.95`，粘贴到「包名或地址」，确认版本后再安装。

**手动安装**　打开[最新 Release](https://github.com/slax-lab/agento/releases/latest)，在 **Assets** 下下载文件名以 `dsh-agent-connect-` 开头的 **`.tgz`**。保留压缩包原样，把文件的完整路径粘贴到「包名或地址」。跳过 **Source code** 源码包。以后升级时需要手动选择新包。

## 接入第一个 Agent

右键点击离线设备的分组或对话，选择「移除离线设备」，也可以在「设置 → Agento 连接 → 远程 Agent」中移除。此操作保留远端对话和配对。展开「已移除的设备」可恢复显示。

打开「设置 → Agento 连接」。在「远程 Agent」中选择要连接的 Agent 并授权。使用本机 Agent 时，在「本机 Agent」中启用已配置的 CLI。新建对话时先选 Agent，再选对应的项目和模型。

新建或继续对话时，可在输入框左下角选择权限。Codex 按项目提供只读、工作区可写或完全访问。Kimi Code 和 Claude Code 显示各自的审批模式。手动选择只用于当前设备、项目和对话，从下一轮发送生效。

在侧栏右键点击会话，选择「移到文件夹」即可新建或选择文件夹。右键点击文件夹可单独置顶、重命名或解散。切换分组方式后，文件夹仍会显示。文件夹菜单左侧的绿点表示有未读的完成消息，黄点表示待操作，红点表示有未读的执行错误。折叠时也可以同时显示三种提示。解散时会话回到原分组。

在远程会话的侧栏菜单或标题菜单中选择「复制 Session ID」，即可复制 Codex 的线程 ID 或 Kimi Code 的原始会话 ID。

在 DSH 原生主会话中，将鼠标移到本轮第一条提问上，点击「从这里撤回」，或用 `/ac-rollback` 选择提问。确认后在同一工作区继续，保留此前的轮次，原会话进入归档。撤回第一轮会打开空白会话。工作区文件保持不变。

在支持撤回的 Codex 或远程 Kimi Code 会话中，将鼠标移到自己的消息上，点击「从这里撤回」，也可通过 `/ac-rollback` 选择提问。确认后会在原会话中删除这轮及之后的全部对话，无法撤销。工作区文件保持不变。

想在手机上继续时，打开「设置 → Agento 连接 → 手机 App」，用 Agento 扫描一次性二维码。保持 Mac 在线即可，无需在手机上重新登录各个 Agent，也无需自己部署中转服务。

[插件使用指南](apps/dsh-plugin/README.zh-CN.md) · [手机配对](apps/mobile/README.zh-CN.md) · [开发文档](docs/README.zh-CN.md) · [许可证](LICENSE)

## Agento 增强

从侧栏菜单或已完成的回复下方分叉。默认使用当前 Agent 的原生分叉。开启「Agent 接手」后，可换其他 Agent 继续。同机默认选中原目录，点击路径即可更换。远程 Codex 和 Kimi Code 可直接浏览目标设备上的文件夹。跨设备时，先选择项目再确认。DSH 逐条导入问答，其他 Agent 会收到一条合并到所选轮次为止的历史消息，回复确认可能产生用量。附件、工具记录和工作区文件不会复制。

在「设置 → Agento 增强」中分别开关对话、文件与预览、侧边栏、工具与用量功能。关闭文件夹会保留已有分组和成员。设备管理与手机配对在「Agento 连接」。

在 DSH 原生工作区菜单中选择「附加目录」即可添加项目。带 +N 的工作区已包含 N 个附加目录。

新建会话自动同步原生标题，保留已有名称。远程 Kimi Code 调用主机的标题服务，需要托管账号登录。Codex 若没有返回名称，Agento 会在原会话中请求一次简短推理并写回名称。已有历史不会批量生成标题。

实时回复结束后，建议以灰字显示在空输入框内。按 Tab 填入并编辑，按 Esc 忽略。主机可以不返回建议。「Agento 增强」可分别关闭 Codex 和远程 Kimi Code 的预测请求。Codex 的预测接口未实现时，会在原会话额外推理一次，可能消耗额度。关闭预测不影响标题。在「Agento 连接」中还可修改支持此功能的 Kimi 主机预测开关，影响该配置下的所有会话。

[各客户端功能对照](docs/client-capabilities.md)

## 本机 ACP

先在终端里配置好要使用的 CLI，再打开 **设置 → Agento 连接 → 本机 Agent**，启用对应工具。若没有自动识别，展开「显示未检测到的 Agent」并指定可执行文件路径。

| Agent | 启动命令 |
| --- | --- |
| Kimi Code | `kimi acp` |
| OpenCode | `opencode acp` |
| Qwen Code | `qwen --acp` |
| Hermes | `hermes-acp` |

Kimi Code 和 OpenCode 可在新建对话前读取模型。若 CLI 只在创建会话后返回模型，首次发送使用 CLI 默认配置。权限、命令、分叉和删除以当前 CLI 支持的功能为准。插件的单次自动批准默认关闭。

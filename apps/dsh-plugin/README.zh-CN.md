# Agent Connect for DeepSeek Harness

[English](README.md) · **简体中文**

在 macOS 上直接通过 DSH 侧边栏和输入框使用本机与远程编程 Agent。这是 [Agento](https://github.com/slax-lab/agento) 的 Mac 插件。

## 安装与接入

在 DSH 插件管理器里按包名 `dsh-agent-connect` 安装即可接收更新。下载的压缩包也可以安装，后续需要手动换包。插件已包含适用于 Apple Silicon 和 Intel 的通用库，支持 macOS 14 及以上版本。Codex 硬件配对需要安全隔区。

进入「设置 → Agent 连接」，添加远程设备或启用配置好的本机 Codex、Kimi Code、Claude Code、OpenCode 等 CLI。启用前请检查各 Agent 的启动权限。完全访问允许 CLI 修改文件和运行命令，关闭后遵循 CLI 自身的权限配置。

## 在项目里工作

- 新建对话时先选 Agent。远程 Codex 和 Kimi Code 支持浏览目标设备的目录，或输入那台设备上的绝对路径。
- 点击模型选择器或输入 `/model` 切换模型。Kimi 按提供方分组，本机 Kimi 需要 CLI 支持 `kimi provider list --json` 才能读取模型列表。
- 打开对话查看历史消息和附件。离线时可以查看已缓存的内容。如果原设备和缓存中都没有附件，历史消息可能只显示路径。
- 在已完成的回复下分叉，可保留截至该轮的历史。侧栏菜单可复制完整对话。部分旧版 Kimi 服务和本机 ACP 会话仅支持任务结束后完整分叉。
- 在 DSH 对话里输入 `@Agent` 自动匹配，或输入 `@Kimi Code` 指定 Agent。批准前请核对设备、项目和任务。远程 Codex 协作工具仍处于实验阶段，需要服务端支持。

## 配对手机

打开「设置 → Agent 连接 → 手机 App」，使用配套 App 扫码。二维码包含密钥，五分钟后过期，请勿转发。两端都需要支持 `ac2`，旧设备升级后需重新扫码。使用期间请保持 Mac 在线，并从配对列表中移除遗失的手机。

## 从源码构建

在安装了 Xcode 和 Node 头文件的 Mac 上，从 Agento 仓库根目录依次运行 `npm ci` 和 `npm run package:dsh`。工作区的私有清单声明开发依赖。构建脚本会把 `manifest.json` 作为 `package.json` 放入安装包，再验证 DSH 组合包、客户端、运行时和原生库。

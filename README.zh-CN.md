# Agento

[English](README.md) · **简体中文**

Agento 把多种编程 Agent 接入 Mac 上的 DeepSeek Harness（DSH）。你可以在 DSH 中选择 Agent、项目和模型，离开电脑后用手机继续同一条对话。插件和配套 App 沿用 **Agent Connect** 这个名称。

## 开始对话

1. 在运行 macOS 14 或更高版本的 Mac 上打开 DSH 插件管理器，按包名安装 [`dsh-agent-connect`](https://www.npmjs.com/package/dsh-agent-connect)。以后可以直接在 DSH 里检查更新。
2. 打开「设置 → Agent 连接」，连接远程账号或启用已经配置好的本机 CLI。新建对话时先选 Agent，项目目录和模型列表会随之切换。
3. 需要在手机上继续时，打开「手机 App」，用配套 App 扫描一次性二维码。保持 Mac 在线，手机通过 Mac 发出请求，无需再次登录各个 Agent 的账号。

例如，你可以在 DSH 中让远程 Codex 审查代码，在 Mac 上查看改动，随后用手机回答追问。在 DSH 对话中输入 `@Kimi Code` 可以请另一个 Agent 协助，确认目标和任务后再批准派发。可用命令、文件、Git 改动和分叉功能取决于所选 Agent 的能力。

[插件指南](apps/dsh-plugin/README.zh-CN.md) · [手机端指南](apps/mobile/README.zh-CN.md) · [中转服务指南](apps/relay/README.zh-CN.md)

## 工作方式

```text
手机  ←→  Go 中转服务  ←→  Mac 上的 DSH 插件  ←→  本机 CLI 和远程 Agent
```

Mac 维护 Agent 连接和会话缓存。手机保留近期内容，再接收增量更新。手机和 Mac 会按需压缩消息，并在发送前加密对话内容。中转服务负责配对和转发。已配对手机能通过 Mac 执行操作，请妥善保管二维码，并在 DSH 中移除遗失的设备。

| 目录 | 职责 |
| --- | --- |
| [apps/dsh-plugin](apps/dsh-plugin/README.zh-CN.md) | DSH 界面、会话管理、本地存储和 macOS 集成 |
| [apps/mobile](apps/mobile/README.zh-CN.md) | 使用 Expo Router 开发的 iOS 和 Android 应用 |
| [apps/relay](apps/relay/README.zh-CN.md) | Go 服务，处理主机注册、配对和 WebSocket 转发 |
| [packages/core](packages/core/README.zh-CN.md) | Agent 适配、对话状态、工具事件和任务调度 |
| [packages/transport](packages/transport/README.zh-CN.md) | 桌面与手机通信协议、加密和增量同步 |
| [tests/integration](tests/integration/) | 跨应用和共享包的集成测试 |

## 本地开发

准备 Node.js 22.13 或更高版本、npm 和 Go 1.26。在仓库根目录安装一次依赖即可。TypeScript 工作区共用一份 npm 锁文件，Go 服务使用独立模块。

```sh
git clone https://github.com/slax-lab/agento
cd agento
npm ci
npm run lint
npm run typecheck
npm test
npm run relay:test
npm run relay:smoke
```

- `npm start` 启动手机端 Metro。EAS 命令在 `apps/mobile` 下执行。
- `npm test -w @agento/core` 单独运行核心包测试。
- `npm run package:dsh` 在 `apps/dsh-plugin/release/` 生成 macOS 通用插件包。构建需要 Xcode 和 Node 头文件，安装已发布版本无需编译或签名。
- `npm run release:dsh` 检查安装包并模拟发布。

工作区边界、测试和发布流程见[开发指南](docs/README.zh-CN.md)。项目采用 [MIT 许可证](LICENSE)，产品标志的权利归各自所有者。

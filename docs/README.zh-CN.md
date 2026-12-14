# 开发 Agento

[English](README.md) · **简体中文** · [项目概览](../README.zh-CN.md)

## 按改动选择目录

| 要修改的功能 | 从这里开始 | 验证命令 |
| --- | --- | --- |
| 设备适配、对话历史或任务交接 | [核心包](../packages/core/README.zh-CN.md) | `npm test -w @agento/core` |
| 配对消息、加密或历史增量 | [传输包](../packages/transport/README.zh-CN.md) | `npm test -w @agento/transport` 和 `npm run relay:smoke` |
| 侧栏、模型选择或会话绑定 | [DSH 插件](../apps/dsh-plugin/README.zh-CN.md) | `npm test -w @agento/dsh-plugin` 和 `npm run package:dsh` |
| 手机页面或草稿 | [手机端](../apps/mobile/README.zh-CN.md) | `npm test -w @agento/mobile` 和 `npm start` |
| WebSocket 转发或主机注册 | [中转服务](../apps/relay/README.zh-CN.md) | `npm run relay:test` 和 `npm run relay:smoke` |

在仓库根目录执行 `npm ci` 后再运行这些命令。`npm test` 还会执行[跨模块集成测试](../tests/integration/)。提交前运行 `npm run lint` 和 `npm run typecheck`。

## 依赖边界

两个应用通过包名导入 `@agento/core` 和 `@agento/transport` 的子模块。传输包可以依赖核心包，核心包通过适配器接收宿主能力。共享包不导入应用源码。Go 服务独立构建，通过通信协议与客户端交互。

Expo 页面位于 `apps/mobile/src/app`。安装 Expo 依赖和执行 EAS 命令都在 `apps/mobile` 下进行，依赖有变化时提交根目录的锁文件。详见 [Expo 工作区指南](https://docs.expo.dev/guides/monorepos/)。

## 工程记录

下列调研和版本记录保留了当时的协议行为，具体能力以当前设备和服务端实际返回为准。

- [DSH 发布指南](dsh-release.zh-CN.md) · [历次发布](releases/) · [品牌素材来源](brand-assets.md)
- [Codex](codex-capabilities.md) · [Kimi Code](kimi-capabilities.md) · [Qoder](qoder-capabilities.md) · [远程协作](remote-agents.md) · [协议调研](protocol-findings.md)
- [手机端界面](mobile-refinement.md) · [转发边界](mobile-forwarding-contract.md) · [中转部署](relay.md)
- [用量协议](native-usage-protocols.md) · [用量统计](token-statistics.md)

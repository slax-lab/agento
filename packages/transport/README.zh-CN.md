# @agento/transport

[English](README.md) · **简体中文** · [Agento](../../README.zh-CN.md)

这个私有 TypeScript 包实现手机连接的两端。[RelayHost](src/host.ts) 在 Mac 上管理配对，[RelayMobile](src/mobile.ts) 维护手机侧状态，[同步模块](src/sync.ts)应用增量更新，[加密通道](src/sealed.ts)使用 `ac2` 协议保护消息内容。

传输包依赖 `@agento/core`。存储、网络连接和平台服务由应用提供。运行 `npm test -w @agento/transport` 检查协议，运行 `npm run relay:smoke` 通过 Go 中转联调两端。

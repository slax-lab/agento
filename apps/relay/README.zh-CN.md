# Agento 中转服务

[English](README.md) · **简体中文** · [Agento](../../README.zh-CN.md)

Go 服务负责 Mac 主机注册、兑换一次性配对票据、保存配对关系，并在已配对设备之间转发 WebSocket 消息。对话加密由 Mac 和手机上的[传输包](../../packages/transport/README.zh-CN.md)处理。中转仍能看到路由标识、流量大小和连接时间。

## 本地检查

准备好 Go 1.26 和 npm 依赖后，在仓库根目录执行下列命令。

```sh
npm run relay:test
npm run relay:smoke
npm run relay:dev
```

联调测试启动临时服务和两个模拟客户端，覆盖配对、历史增量、附件、审批、撤销和重连。开发服务默认监听本机 8787 端口，注册密钥保存在 Git 忽略的 `build/relay-dev.private.json`。正式客户端使用固定的线上地址。

## 部署

运行 `npm run relay:build`，或将本目录作为 [Docker 构建上下文](Dockerfile)。在服务器上为 `RELAY_REGISTRATION_KEY` 设置至少 32 个字符的随机密钥。通过 `RELAY_STATE_FILE` 指向持久化的配对数据，部署前请备份。自动注册主机需要显式设置 `RELAY_AUTO_REGISTER=1`。详见[部署模板](deploy/)和[运维说明](../../docs/relay.md)。

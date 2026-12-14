# Agent Connect 手机端

[English](README.md) · **简体中文** · [Agento](../../README.zh-CN.md)

你可以在 iOS 和 Android 上跟进 Agent 的进度、发送附件、回答问题和处理审批。配对的 Mac 负责连接 Agent，使用期间请保持 DSH 和插件运行。

## 开发构建

在仓库根目录执行 `npm ci` 安装依赖，然后按需运行下列命令。

| 命令 | 用途 |
| --- | --- |
| `npm start` | 启动 Metro 开发服务器 |
| `npm run ios` 或 `npm run android` | 构建并启动对应平台的应用 |
| `npm test -w @agento/mobile` | 验证草稿、消息展示与对话更新 |

在 Mac 插件设置中打开「手机 App」，用本应用扫码即可配对这台 Mac。本地 Go 中转服务使用独立的联调测试。

## 代码和构建

[路由](src/app/)使用 Expo Router。[页面与控件](src/mobile/)订阅[手机连接层](src/relay/)的更新。[传输包](../../packages/transport/README.zh-CN.md)实现两端的通信协议。Agent 账号凭据保留在 Mac 上。

在包含 `app.json` 和 `eas.json` 的 `apps/mobile` 目录执行 EAS 命令。仓库根目录维护 `.easignore` 和锁文件。升级应用时保留现有 Expo 项目、应用标识和 URL Scheme。详见 [Expo 的 monorepo 构建指南](https://docs.expo.dev/build-reference/build-with-monorepos/)。

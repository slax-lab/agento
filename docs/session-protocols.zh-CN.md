# DSH 中的远程会话功能

[English](session-protocols.md) · **简体中文** · [开发指南](README.zh-CN.md)

2026 年 12 月 15 日核对了 Agent Connect 0.4.69、DSH 0.3.0-rc.1、Codex CLI 0.177.4 和 Kimi Code Web 2.9.0。下文适用于使用 app-server 的 Codex 和远程 Kimi Code。本机通过 ACP 启动的 Kimi 能力可能不同。

## 交互预览

Codex 回复中的 `visualize` 标记可以在原位置显示项目内的 HTML 图表和草图。打开历史或分叉对话也会解析已有标记。预览靠近可见区域时，插件才会通过该会话的工作区读取文件。可以放大、重新加载或在 DSH 侧栏打开文件。放大后可以点右上角的 **×**、按 **Esc** 或点窗口外的灰色区域回到对话。预览中的选择会保留。

内嵌预览在独立的沙箱中运行，适合脚本和样式已包含在文件里的图表。预览不会加载外部库，也不会调用 Codex 的宿主工具。文件内容以设备上的当前版本为准，设备离线后可以重试。项目目录外的文件无法预览。

## 输入框下方的统计

DSH 使用原生性能和上下文控件展示统计。简洁模式下会隐藏一部分数字。新建对话或缺少用量记录的旧对话可能暂时没有读数。

| 指标 | 计算方式 |
| --- | --- |
| 生成速度 | 有计时的输出 Token 总数除以对应的生成秒数。Codex 需要实际收到多个流式片段和匹配的用量事件。Kimi 优先采用步骤计时，也可以用首段回复到步骤结束的时间估算。工具执行时间不计入。 |
| 累计用量 | Codex 使用累计输入和输出，缓存与推理用量已包含在内。Kimi 优先使用整轮统计，缺失时按步骤相加。 |
| 缓存命中率 | 读取缓存的输入量除以全部输入量，分母包含写入缓存的部分。 |
| 上下文占用 | 最近一次上下文大小除以窗口容量，与历史累计消耗分开计算。 |

[统计适配器](../apps/dsh-plugin/src/session-stats.mjs)向 DSH 提供 `sessionStats`、`tokenUsage` 和 `contextPressure`。旧对话的数据取决于 Agent、会话缓存和本机已有的用量记录。向上翻页可以补齐部分 Kimi 历史用量。不同设备和账号的记录分开使用。缺少计时或窗口容量时，对应项留空。

## 会话操作

| 入口 | 功能 |
| --- | --- |
| `/ac-agents` | 查看 Codex 各轮计划和进度说明、Kimi 待办、子 Agent 进度及后台任务。装有 DSH Timeline 时，可读取这些进度的任务树。收到空清单时清除对应进度。 |
| `/ac-plan`、`/ac-swarm`、`/ac-goal` | 按设备提供的能力切换计划、集群和目标。Codex 在下一条消息应用协作模式。Kimi 通过会话接口确认设置。DSH 可显示计划文档和远端目标。 |
| 排队区 | DSH 同时显示远端和本地待发消息。纯文字可以使用远端队列。带附件、调度或单条设置的消息通过桌面队列发送。修改队列前重新核对消息。 |
| `/ac-native` | 按需打开远端工具。Codex 提供事件和实时会话历史、关联附件信息、语音列表、插件列表及搜索。Kimi 可提供等待、继续、上下文明细、逐轮文件版本和工作树操作。搜索只显示当前设备上可见的对话，部分 Kimi 服务没有开启索引。 |
| `/ac-mcp` | 查看已配置的服务。需要登录时可打开服务返回的授权链接，Kimi 还可完成或取消授权。 |
| 项目文件 | 远程 Codex 在文件查看期间可通过 `fs/watch` 监听变更，关闭查看器后取消订阅。其他设备沿用已有文件接口。 |

## 重启与占用

打开历史、读取目标和队列、查看技能与用量，都不需要调用 Codex 的 `thread/resume`。网络恢复后重新订阅读取事件，不会重发上一条消息。

如果宿主启用了 `@deepseek-ai/dsh-session-auto-resume`，[恢复适配器](../apps/dsh-plugin/src/session-recovery.mjs)可以在其决定列表中加入待确认的远程任务。插件仅保存发送成功的标识。重启后要核对远端最后一轮、运行状态及队列。Kimi 可继续失败或中断的轮次，已知的用户取消除外。Codex 仅对明确失败的轮次提供一次新的继续请求。即使本地 DSH 设置为自动恢复，远端操作仍需用户选择。插件不能启动已退出的 DSH。

## 限制与验证依据

- 时间线展示远端提供的进度。编辑任务树、批注和定时报告仍由原生 DSH 管理。远端可能不提供旧计划、计时或子 Agent 事件。
- Codex 后台进程编号不能直接用于交互式终端。尚未接入实时语音通话、接管已有 PTY 和写入任意关联附件。Kimi 的诊断导出及市场安装也未接入。
- 对照 [Codex app-server 协议](https://developers.openai.com/codex/app-server/)、Kimi 服务端的 OpenAPI 与 AsyncAPI 以及 [DSH 会话接口](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.zh.md)。可查看[协议测试](../packages/core/tests/native-session.test.ts)和 [DSH 适配测试](../apps/dsh-plugin/tests/dsh-native-session.test.ts)。

# 远程对话的计划、恢复和协议缺口

[English](session-protocols.md) · **简体中文** · [开发指南](README.zh-CN.md)

2026-12-14 核对了 Agent Connect 0.4.66、DSH 0.3.0-rc.1、Codex CLI 0.177.4 和 Kimi Code 2.9.0。下表针对导入 DSH 的远程会话。具体设备、账号和模型可能只提供协议中的部分能力。

## 在哪里查看进度

| 功能 | 现有行为 | 限制 |
| --- | --- | --- |
| Kimi Code 待办 | 主 Agent 通过 `todo.items` 推送完整清单，重连和撤回后可替换或清空。输入 `/ac-agents` 查看。 | 默认订阅主 Agent。可以读子 Agent 历史，尚未通过 `agent_ids` 分别订阅各自的计划。 |
| Codex 步骤 | 收到 `turn/plan/updated` 后在 `/ac-agents` 展示最新清单。 | 未按轮保存清单或展示 `explanation`。重开时读到的 `plan` 正文和 `item/plan/delta` 不包含步骤完成状态。 |
| 计划模式 | Kimi 设备声明 `plan_mode` 时，可在 `/ac-plan` 为下一条消息选择计划模式。 | 尚未双向同步 Kimi 的模式开关。Codex 适配器能发送 `collaborationMode`，但 DSH 按需连接路径返回 `plan: false`。两者均未接入 DSH 原生计划审阅。 |
| DSH Timeline | 「上下文洞察 → 时间线」展示我们整理的历史事件。 | 没有写入 `plugin:timeline/*` 记录，也没有向 DSH 提供 `timeline` 会话投影。原生任务树、批注和定期报告不会随远程对话生成。 |

手机的「任务计划」使用同一份清单。插件收到清单后才显示步数。不会从普通回复猜测进度。

## 重启和断线

DSH 的 `@deepseek-ai/dsh-session-auto-resume` 监听原生 `session/event`，在宿主启动后核对上一轮是否异常中断，按策略询问或发出继续消息。手动停止的轮次不符合条件。它不会启动已经退出的 DSH 进程。

Agent Connect 只在 [Web 网关](../apps/dsh-plugin/cordis.patch.yml)替换会话控制器。远程记录经[会话桥接](../apps/dsh-plugin/src/host.mjs)送到界面，没有原生恢复标记。原生 DSH 主会话即使通过 @ 提及远程 Agent，恢复策略也只适用于主会话。宿主仍在运行时，插件运行时关闭会触发退避重连，恢复读取订阅，不会重发上一条消息。Codex 只尝试重新连接本插件发起且仍在执行的轮次。查看计划不会主动获取写入权。

## 还缺哪些原生能力

按用户可见的影响列举，以下接口存在于所查协议中。实验接口或本机接口在远端可能不可用。

| 场景 | Codex | Kimi Code |
| --- | --- | --- |
| 队列与中断 | 未同步 `thread/queue/*` 和 `thread/queue/changed`。DSH 里的排队由插件维护。 | 已支持发消息和追加指令，未对接 `GET …/prompts` 队列、`:wait`、`:continue`。 |
| 执行与协作 | DSH 未开放原生计划、持续目标和技能列表，未接 `thread/prepareApprovedPlan`。 | 未接 `swarm_mode`、`goal_control`，未分别订阅子 Agent 的实时帧。已有的多设备分发由插件协调。 |
| 历史与文件 | 未接原生 `thread/search`、`thread/attachment/*` 管理、`fs/watch` 和 `fs/changed`。首条图片走原生图片输入。 | 已有 Git 工作区差异，未接 `file-history/changes`、`file-history/content`、`context/summary`、`context/items` 和 worktree 重试、重建。 |
| 其他 | 未接实时语音、实验性 `thread/timeline/list`、交互式进程输入与终端尺寸调整。该 timeline 接口用于回放普通与实时历史。 | 支持查询 MCP 状态，尚未接入 MCP 授权流程、插件市场及会话导出。 |

## 验证依据

- 核对了随 DSH 安装的 Timeline、恢复和计划插件，参考 [Timeline 包说明](https://www.npmjs.com/package/%40deepseek-ai/dsh-timeline)和 [DSH 会话文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.zh.md)。
- 对照 [Codex app-server](https://developers.openai.com/codex/app-server/) 和本机导出的实验版 JSON Schema。隔离 app-server 使用本地测试模型端点，未列出 `update_plan`。使用[协议样例测试](../packages/core/tests/codex-actions.test.ts)验证分流、覆盖与清空。DSH 进度界面使用模拟清单验证。
- 从隔离 Kimi Web 读取 `/openapi.json` 和 `/asyncapi.json`。测试模型调用 `TodoList` 后，实际收到两项待办，重连再次收到相同清单。详见 [Kimi 处理逻辑](../packages/core/src/kimi.ts)、[Codex 处理逻辑](../packages/core/src/codex.ts)、[任务面板](../apps/dsh-plugin/src/tools.jsx)和[手机会话信息](../apps/mobile/src/mobile/info.tsx)。

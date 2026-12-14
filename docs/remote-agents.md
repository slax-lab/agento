# 远程 Agent 协作调研与实现

## 这次暴露的问题

一次「请 Kimi Code 用指定模型总结项目」的操作，主会话先查设备和项目，再发任务，然后反复读取整个子会话。任务仍在运行时，主会话已经用完 6 次自动回复。原有文字派发没有把模型作为参数交给 Kimi，远端又启动了一层子 Agent。每次读取还带回了相同的工具输入、推理和历史。这种方式让模型承担了等待、轮询和判断任务是否完成的工作。

需要让用户做的选择只有任务目标、必要的歧义澄清和批准。设备与项目匹配、模型传递、去重、等待及结果交付应由协议层处理。

## 其他产品怎么做

| 产品 | 可核实的机制 | 对本项目的启发 |
| --- | --- | --- |
| [Codex 子 Agent](https://learn.chatgpt.com/docs/agent-configuration/subagents) | 主 Agent 分工，等待并汇总结果，子任务继承权限约束 | 让主 Agent 决定分工，运行时负责等待 |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server#dynamic-tool-calls-experimental) | 实验性动态工具随新线程注册，服务端通过 `item/tool/call` 向客户端请求执行 | 复用已连接的通道，远端无需访问 Mac 的 localhost |
| [Kimi Code Agent](https://moonshotai.github.io/kimi-cli/en/customization/agents.html) | 子任务可选择模型，支持前台和后台执行 | 将模型和强度作为任务参数，区分等待与后台 |
| [Kimi Wire](https://moonshotai.github.io/kimi-cli/en/customization/wire-mode.html) | 控制 CLI 初始化的客户端可声明外部工具 | 需要掌握 CLI 会话的启动权。已有的远程 HTTP 会话有不同的接口 |
| [Claude Code 子 Agent](https://code.claude.com/docs/en/sub-agents) 和 [Agent Teams](https://code.claude.com/docs/en/agent-teams) | 子任务有自己的上下文，团队还支持共享任务表、依赖和直接通信 | 普通任务只回传结论。多个 Agent 真正相互依赖时再考虑共享任务表 |

## 已落地的路径

1. DSH 自身的会话通过 `apps/dsh-plugin/src/native-mentions.mjs` 暴露 `agent_connect`。支持单次审批一组分工、最多 8 个成员、最多 4 个并发提交。每项可携带模型和强度。等待改为查询插件内的任务事件，单次最长 60 秒。
2. 新建远程 Codex 对话时，首条消息提及 Agent 或选择远程协作开关才会注册动态工具。使用 `thread/start.dynamicTools`，不改全局配置、不给无关工具应答、不为旧会话主动执行 resume。注册信息可被 Codex 保存，授权随当前消息结束。后续调度需要重新提及。接收端按账号、设备和线程映射，详见 `packages/core/src/codex.ts`、`packages/core/src/codex-accounts.ts` 和 `packages/core/src/remote-tools.ts`。
3. 动态工具提供 `targets`、`create_task` 和 `wait_task`。只展示点名的已连接远程 Agent 和已知项目。每份任务单独确认，审批最长两分钟。按来源和请求键去重，指定的模型与强度也参与请求比对。默认等待最多 60 秒，仍在运行则返回任务标识和状态。后台模式立即返回。等待只能查询本会话发出的任务。
4. 对支持文字兼容的旧会话，普通发送不再自动附加协议。提及时走兼容流程。前台派发在插件内等待任务事件，最多 30 分钟，用户新发消息后丢弃过期回传。仍保留 6 次自动回复的防环限制。任务结果只带状态、必要标识和有长度上限的最终答复。外部 MCP 的历史读取权限独立管理。
5. `packages/core/src/dispatch-journal.ts` 在写入前记录意图。收到结束帧、失败或需要人工操作时通知等待者。重启后未确认的任务标为未知，避免重复提交。插件不会在后台强行恢复旧线程。已提交的子任务在父会话打断后可能继续运行。

## 验证范围和下一步

- 隔离的 Codex CLI 0.133.0 App Server 接受了本插件的工具定义。工具回调、审批、取消和跨会话隔离使用模拟流测试。真实云端是否转发动态请求需要用对应账号和网关验证。动态工具属于实验接口，遇到不支持的主机不自动重发创建请求。
- 在隔离配置运行 Kimi Code 2.9.0，检查本机服务公开的接口。创建会话和发送提示支持模型相关字段，未找到逐会话注册 Wire 外部工具的参数。服务提供 `/api/v1/mcp/servers` 配置接口。未验证远程代理的配置写权限，也没有对用户设备写入配置。现有适配器仍通过 prompts 发送模型与强度。
- 如果要让远程 Kimi 主动调度且完全摆脱文字协议，可由用户在指定设备安装一个受限的 MCP 适配器，或由专用启动器控制 Wire 会话。需要设备身份绑定、来源会话校验、短期授权、逐次审批、撤销与卸载。不能把本机回环地址或管理员密钥写进远端配置。
- 暂无共享任务依赖图、跨重启的等待恢复或任意两个远程会话间的直接消息总线。当前批量派发由一个主会话汇总。

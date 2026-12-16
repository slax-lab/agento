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

## 0.4.78 的调度条件

发起调度的主对话必须能调用 Agent Connect MCP。接单端只需在线、已配对且有可用项目。普通引用、附件和聊天独立工作。插件不再把控制指令写入消息，也不解析模型输出中的调度块。保留旧历史标记的显示过滤。

| 主对话 | 如何接入 | 不可用时 |
| --- | --- | --- |
| DSH 原生对话 | 用户点名后注册工具。DSH 审批一组分工，插件用临时凭证调用回环 MCP | 本机服务无法启动时停止派发 |
| 远程 Codex | 首条消息点名后通过 `thread/start.dynamicTools` 注册工具。插件接收对应账号、设备、线程的 `item/tool/call`，再调用回环 MCP | 不主动恢复或改造未绑定的旧线程。服务端必须支持动态工具 |
| 支持 HTTP MCP 的本地客户端 | 首条消息点名后按会话配置服务，ACP 要声明 HTTP 能力 | 不写全局默认配置 |
| Kimi Code Web | 在「Agent 连接 → 权限」按设备启用主机级配置。先通过 `servers:test` 确认插件收到工具发现请求。已有会话还要在 `/api/v1/tools` 中确认工具已激活 | 无法直连、存在同名外部配置或缺少接口时不写入。可让 DSH 发起任务，Kimi 只接收 |

Kimi Web 2.9 的 HTTP 调用没有会话 ID。每台设备使用单独的凭证。插件比对用户消息 ID、主会话的实时执行帧和完整工具参数，拒绝不匹配、重复及无法唯一定位的请求。主机级配置会让其他会话也看到工具，适用于可信主机。移除只处理插件能确认归属的配置。

内部服务只监听 `127.0.0.1:47823`。另一台主机的同名地址通常指向它自己，已有安全反向转发时也须通过检测。插件不部署转发，不新增公网中转。原厂远程连接继续承载设备管理和会话数据。

## 实现位置

- `apps/dsh-plugin/src/native-mentions.mjs` 和 `runtime/net.mjs` 负责 DSH 审批和 MCP 调用。批次最多 8 项，最多 4 项并发。
- `packages/core/src/remote-tools.ts` 按本轮点名限制目标、核对项目并发起审批。任务模型和推理强度由远端能力校验。
- `packages/core/src/kimi-mcp.ts` 核对实时调用。`packages/core/src/dispatch-journal.ts` 记录去重键和结果，重启后不自动重投未确认的任务。打断主对话不会自动撤回已提交的任务。

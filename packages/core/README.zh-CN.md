# @agento/core

[English](README.md) · **简体中文** · [Agento](../../README.zh-CN.md)

这个私有 TypeScript 包将不同 Agent 的事件转换为统一的对话、能力和任务。[AgentHub](src/hub.ts) 汇总设备与会话列表，[会话池](src/conversation-pool.ts)管理订阅，[调度记录](src/dispatch-journal.ts)在重连前后跟踪交接状态。

按需导入 `@agento/core/agent` 等子模块。部分适配器使用 Node API，手机端只应在运行时引用跨平台模块，适配器类型使用 `import type` 引用。DSH 服务、React 界面、存储和应用元数据由上层提供。在根目录运行 `npm test -w @agento/core`。

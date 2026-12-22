# toagent 0.1.28

- A shared Agent mentioned in a group outside a topic now replies in a new topic under that message. Each request gets its own conversation, and follow-ups in that topic continue it. Mentioning the Agent again in the main chat no longer reuses the previous conversation.
- Streaming reply cards show a status line with the current stage and elapsed time, refreshed every 15 seconds and marked done at the end. With Agento 0.4.130 the stage names the Agent's current step and tool.

Restart `dsh web` after updating.

## 简体中文

- 群里不在话题中 @ 共享 Agent 时，会在原消息下新开话题回复。每次请求对应一段独立对话，在该话题里追问会接着这段对话。在群主界面再次 @ 时，不会再接上一次的对话。
- 流式回复卡片新增状态行，显示当前阶段和已用时长，每 15 秒刷新一次，结束时显示「已完成」。配合 Agento 0.4.130，阶段会显示 Agent 当前在做的步骤和正在运行的工具。

更新后请重启 `dsh web`。

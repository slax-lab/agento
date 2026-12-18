# Kanban for DSH 0.1.7

- View Feishu task details, deadlines and discussions. Preview the handoff and add instructions for a new or existing conversation. Enable stage comments per task after granting write access.
- Add multiple shared Agents under Data sources. Each has its own Feishu bot, device, model, workspace, permissions and conversations. Existing settings are preserved. With Agento 0.4.100, new shares isolate conversations by sender and chat without requiring Git. Separate checkouts are optional for chat and mandatory for execution.
- Explicit requests enter the inbox directly when intent detection is enabled. Unclear messages continue the conversation. The bot can react while processing, update one group card or edit its private Markdown reply.

## 简体中文

- 同步飞书任务详情、截止时间和评论。新建、接续会话均可预览指派内容和补充要求。授权后按任务开启阶段评论。
- 数据源可添加多个共享 Agent，独立配置机器人、设备、模型、工作区和权限，分别保留对话。已有配置继续可用。配合 Agento 0.4.100，新共享按成员和聊天隔离会话，无需 Git。聊天可选独立工作目录，执行仍需新建 worktree。
- 语义识别开启后明确委托直接进收件箱，存疑继续沟通。支持处理表情，群内更新同一张卡片，私聊更新同一条 Markdown 富文本回复。

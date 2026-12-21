# toagent 0.1.23

- Shared Agents now handle Feishu group and topic mentions even when Feishu immediately marks the message as updated. Repeated deliveries of the same message still trigger one reply.
- Topic replies, fallback cards and task completion receipts stay in the original topic. Each topic has its own conversation context.
- When the CLI includes sender and mention IDs, the plugin can identify the bot directly. Older versions verify the original message.

## 简体中文

- 修复飞书群聊和话题里 @ 共享 Agent 没有回复的问题。飞书刚送达就标为已更新的消息也会处理，同一条消息重复投递只回复一次。
- 话题中的流式卡片、补发的最终回答和任务完成回执都回到原话题。不同话题的对话上下文相互独立。
- 飞书 CLI 提供发送者类型和被提及者 ID 时，直接核对机器人身份。旧版 CLI 仍可通过原消息核对。

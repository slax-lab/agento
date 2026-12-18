# Kanban for DSH 0.1.8

- Shared Agent settings refresh device availability while open. Select a reconnecting device and choose a workspace and model when it comes online. Install Agento 0.4.101 for pairing status and manual connection checks.
- Private replies and group mentions use Markdown cards. Enable streaming and grant `cardkit:card:write` for live updates in one card. If CardKit creation fails, the bot falls back to ordinary card edits.

## 简体中文

- 共享 Agent 设置打开后持续刷新设备状态。可先选择重连中的设备，上线后再选择工作区和模型。配合 Agento 0.4.101 可查看配对状态并手动刷新连接。
- 私聊和群内 @ 统一使用 Markdown 卡片。开启流式回复并授予「创建与更新卡片」权限后，答案会在同一张卡片中更新。创建卡片实体失败时回退到普通卡片编辑。

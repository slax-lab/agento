# toagent 0.1.26

- Add **Direct run** for shared Agents. Members with the execute grant talk to the Agent in a worktree dedicated to their conversation, so reviews, investigations and fixes start from the message without creating, assigning and approving a card. Follow-up messages continue the same conversation and worktree.
- Chat-only members in the same topic keep a separate conversation. 新对话 resets both. Direct runs use the selected runtime permission and allow up to an hour per message.

Requires Agento 0.4.122. Turn on Direct run in the shared Agent settings and grant execute only to trusted members.

## 简体中文

- 共享 Agent 新增「成员直接执行」。有执行权限的成员在专属工作树中与 Agent 对话，审查、排查和修复直接从消息开始，无需建卡、指派和放行。后续消息沿用同一对话和工作树。
- 同话题仅能对话的成员使用另一段上下文，「新对话」同时重置。直接执行使用所选运行权限，每条消息最长一小时。

需要 Agento 0.4.122。在共享 Agent 设置中开启「成员直接执行」，并只把执行权授予可信成员。

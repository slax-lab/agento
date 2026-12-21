# toagent 0.1.25

- Participants in a Feishu topic share one conversation. Messages are processed in order with separate sender identities and grants. DMs remain separate.
- Replace DSH intent classification with tool calls from the selected Agent. The board checks the message, grants and task owner. Final acceptance stays with the owner.
- Use temporary worktrees only for code reviews, running code, implementation and pull requests. Keep trees if safe cleanup cannot be confirmed.

Use Agento 0.4.122 on both desktops. For Kimi Web, saving a task-enabled share reuses or registers the host MCP service. Other sessions may see the tool name but cannot submit a task.

## 简体中文

- 同一飞书话题共用对话，按顺序处理每条消息，分别核对发言人和权限。私聊保持独立。
- 移除共享消息的 DSH 语义识别。由选定 Agent 调工具，看板核验消息、权限和任务归属，最终验收留给负责人。
- 仅审查、运行代码、改需求和提 PR 创建临时工作树。无法确认可安全清理时保留。

配对两端请使用 Agento 0.4.122。保存带任务权限的 Kimi Web 共享时复用或注册主机 MCP。其他会话可能看到工具名，无法提交任务。

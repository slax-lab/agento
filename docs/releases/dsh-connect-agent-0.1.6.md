## Kanban for DSH 0.1.6

- Open Shared Agent from Data sources. Feishu group monitoring now has separate keyword and reply controls. Existing bot settings carry over.
- Shared Agents reply to verified group mentions with Feishu cards and to DMs with text. Enable group mentions on existing shares.
- Choose a Skill, write an owner prompt, combine them or leave both blank.
- Each sender gets a separate worktree on the first question. Follow-up questions reuse it, including after a restart. Resetting a chat or running a task creates another checkout.
- Update dsh-agent-connect to 0.4.99 or later for shared chats. Existing source-directory conversations stay intact. The next question starts in a new checkout.

## 简体中文

- 共享 Agent 移入「数据源」，机器人私信和飞书群监控分别配置，保留已有群规则和授权。
- 群内 @ 机器人用飞书卡片回复，私聊用文字。旧共享需手动打开群内 @。不同群与私聊的上下文分开。
- Skill 和提示词都可选，支持单独使用或搭配使用。
- 每人首次提问自动创建独立 worktree，重启后仍可接续。重置对话后再次提问或执行任务时另建工作区。
- 共享聊天需要 dsh-agent-connect 0.4.99 或更高版本。旧对话保留，下次提问会在独立目录重新开始。

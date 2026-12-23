# toagent 0.1.32

- New `toagent_board` tool. Ask an Agent in DSH or Kimi Code to create, link, list or update board tasks; new cards link to the current conversation. Set `feishuTask` to `"new"` to also create a Feishu task, or pass an existing Feishu task link to link it. The Agent saves reply drafts and changes the stage only when you ask it to.
- New **任务** tab in the conversation's right sidebar. See the linked cards, change their stage, send the reply draft, and create or link a card without leaving the conversation.
- **新对话** on a card opens a new empty conversation in a suggested workspace and links it to the card.

Codex conversations cannot use `toagent_board` yet. Update toagent and Agento, then restart `dsh web`. Kimi Code may need a new conversation before the tool appears.

## 简体中文

- 新增 `toagent_board` 工具。在 DSH 或 Kimi Code 里让 Agent 新建、关联、查询或更新看板任务，新卡片自动关联当前对话。`feishuTask` 传 `"new"` 会同时新建飞书任务，传已有飞书任务链接则关联它。Agent 只写回复草稿，只有你要求时才改阶段。
- 对话右侧栏新增「任务」页签。可以查看关联的卡片、改阶段、发送回复草稿，也能新建或关联任务，不用离开对话。
- 任务卡上新增「新对话」：在推荐的工作区新建空对话，关联到这张卡并打开。

Codex 对话暂时不能使用 `toagent_board`。请更新 toagent 和 Agento，然后重启 `dsh web`。Kimi Code 可能要新开一个对话才会出现这个工具。

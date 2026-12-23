# toagent 0.1.29

- Shared Agent settings are capability cards: environment, member permissions, group mentions, direct run, board tasks and reply style. Turn a capability on, then open its card. Without board tasks, member permissions only show chat and execute. Saved settings are unchanged.
- Link a task to any conversation, including running ones and shared Agent conversations. The board follows it read-only. The card moves to In progress while the conversation works and to Review with each new answer, replying to the Feishu source when the card has replies on.
- A shared Agent conversation links itself to the open card it is about: a GitHub card whose link is in the request, or a Feishu card whose message it quotes. These cards only track progress; the Agent already answers in Feishu.
- Direct-run worktrees are removed automatically once the conversation has been idle for 30 minutes or was reset. Worktrees created by automatic assignment are removed after the task is accepted. Trees with uncommitted or unpushed work are kept and retried after six hours.

Use Agento 0.4.131 to follow remote conversations and to remove worktrees. Restart `dsh web` after updating.

## 简体中文

- 共享 Agent 的设置改为能力卡片：运行环境、成员权限、群里 @、直接执行、看板任务、回复体验。先打开某项能力，再展开它的卡片进行配置。未开启看板任务时，成员权限只显示「对话」和「执行」。已保存的设置不变。
- 任务可以关联任意对话，包括正在运行的对话和共享 Agent 的对话。关联后看板只读跟踪：对话处理期间，任务卡片移到「进行中」；对话每给出一次新结论，卡片就移到「待验收」并附上结论。卡片开启了回复时，结论也会回复到飞书来源。
- 共享 Agent 的对话会自动关联到它在处理的那张未完成卡片：请求中带有某张 GitHub 卡片的链接，或者引用了某张飞书卡片的原消息。这类卡片只跟踪进度，因为 Agent 已经在飞书里回复过了。
- 直接执行的工作树会在对话空闲 30 分钟或被重置后自动清理。自动处理任务创建的工作树，在任务验收后清理。有未提交或未推送改动的工作树会保留，6 小时后再试。

跟踪远程对话和清理工作树需要 Agento 0.4.131。更新后请重启 `dsh web`。

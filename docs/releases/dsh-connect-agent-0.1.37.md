# toagent 0.1.37

- Open **外部 Agent 接入** to give one credential up to 16 model names. Choose a shared Agent and conversation or execution access for each. Existing keys continue to work with `shared-agent`.
- New chats start separately even with identical opening messages. Pass the returned `X-Conversation-Id` to resume. A full chat history can resume an unambiguous matching conversation.
- Keep active API worktrees across turns. Follow tool progress via OpenAI streams and MCP task results. Copy a matching request example in settings.

Use with Agento 0.4.138. Reload both plugins after updating.

## 简体中文

- 在「外部 Agent 接入」中，每个凭证可自定义最多 16 个模型名，分别选择共享 Agent 和对话或执行权限。原凭证仍支持 `shared-agent`。
- 相同开场白也会新建独立对话。续聊可传回响应头中的 `X-Conversation-Id`，完整历史唯一匹配时也能自动续聊。
- 修复多轮对话间误清理 API 工作树的问题。OpenAI 流式响应和 MCP 任务结果可查看工具进度，设置页可直接复制对应的调用示例。

请配合 Agento 0.4.138 使用，升级后重新加载两个插件。

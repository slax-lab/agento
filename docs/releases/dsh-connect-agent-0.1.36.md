# toagent 0.1.36

- Let other people's Agents use your shared Agent. Turn on **外部 Agent 接入** in the shared Agent's settings and create a token for each caller. Connect over MCP (`ask`, `review_pr`, `query_ops`, `fix_pr`, `get_result`) or as an OpenAI-compatible model named `shared-agent`. Each token is chat-only or may run code in a separate worktree, can be revoked, and its calls are listed.

Requires Agento 0.4.137. Restart `dsh web` after updating.

## 简体中文

- 别人的 Agent 可以接入你的共享 Agent。在共享 Agent 设置里打开「外部 Agent 接入」，为每个调用方新建凭证。可以通过 MCP 接入（`ask`、`review_pr`、`query_ops`、`fix_pr`、`get_result`），也可以当作名为 `shared-agent` 的 OpenAI 兼容模型使用。每个凭证可设为仅对话或允许在独立工作树里执行，可以随时吊销，并能查看调用记录。

需要 Agento 0.4.137。更新后请重启 `dsh web`。

# Kanban for DeepSeek Harness

[简体中文](README.zh-CN.md)

Preview build. Install the **dsh-connect-agent** archive in the DSH plugin manager. Requires DSH 0.3.0-rc.3 or a compatible version with Node SQLite. No compilation or Agento installation is needed for the local board.

Open **Kanban** in the sidebar (or More). The initial board UI is in Chinese. Create a task, drag it between stages or use the stage selector. Search by title, workspace, agent or task number. A completion rule can create a follow-up and move an existing task each time a task enters Done, including on completion synced from Feishu. Cycles are rejected.

## Feishu

1. Install [lark-cli](https://github.com/larksuite/cli) on the DSH host. Configure your Feishu app and sign in with the CLI. Check the selected profile with lark-cli auth status. No keys go into Kanban.
2. For messages, enable the app bot, long connections and im.message.receive_v1. Grant direct messages and group mentions or full group message access as needed. Add the bot to the desired groups. Grant task read access to import assigned tasks.
3. Under 数据源 → 飞书, enable sync. Choose assigned tasks (polled every two minutes), bot DMs or groups with comma-separated keywords. Only text and post events visible to the bot while listening are imported. Offline messages are not backfilled.
4. Writeback is off by default. With the corresponding permissions, enable bot reactions and short progress replies, or task completion and reopening as yourself. This also applies to workflow transitions. Multi-assignee and custom completion tasks require manual confirmation in Feishu. Check the original before retrying an uncertain write.

## GitHub

Under 数据源 → GitHub, choose repositories (owner/repo, up to ten), assigned issues and/or PRs requesting your review. Sign in to the host GitHub CLI with gh auth login. Every five minutes the host queries GitHub.com via gh using GET requests. No webhooks or public endpoints are required. Search is limited to the first 1,000 matching items per query. Missing results are checked against the original resource. GitHub writes are not supported.

Optional state sync completes a card on issue closure or PR merge. A closed unmerged PR leaves the card open. Reopening is detected when the item matches your filters again. Completion can trigger local rules and authorized Feishu writes.

## Delegation and data

Review the title and description before selecting 保存并指派. Choose a local DSH workspace, optional preset and model. With dsh-agent-connect enabled, connected agents can also be selected. Confirm to send the task into a new conversation using the selected agent's permissions. Imported content is untrusted. No task starts execution on import. Successful turns await review. Stopping tracking leaves the conversation running.

Cards, matched message text, source IDs, settings and pending writes are stored locally in the DSH profile's .kanban/board.sqlite. Closing the board does not stop sync. Disable the connection to stop the listener.

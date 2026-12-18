# Kanban for DeepSeek Harness

[简体中文](README.zh-CN.md)

Preview build. Install the **dsh-connect-agent** archive in the DSH plugin manager. Requires DSH 0.3.0-rc.3 or a compatible version with Node SQLite. No compilation or Agento installation is needed for the local board.

Open **Kanban** in the sidebar (or More). The initial board UI is in Chinese. Create a task, drag it between stages or use the stage selector. Search by title, workspace, agent or task number. A completion rule can create a follow-up and move an existing task each time a task enters Done, including on completion synced from Feishu. Cycles are rejected.

## Feishu

1. Install [lark-cli](https://github.com/larksuite/cli) on the DSH host. In **Data sources**, connect **Feishu app**, **Personal inbox**, or both. Each can use its own CLI profile. Use a trusted DSH connection.
2. Choose a profile, add an existing application with its App ID and App Secret, or select **Quick create**. Confirm with the QR code or browser link. The CLI stores credentials on the host. Closing the dialog stops pending authorization and keeps any application already created.
3. On first setup, leave **Connect personal inbox** on to continue directly to Feishu sign-in. Confirm the requested permissions and save. Choose bot only to skip personal sign-in. For individual controls, open **Personal inbox** and select assigned tasks, direct group mentions, and/or incoming private messages. Valid grants are reused.
4. The personal inbox checks open assignments and direct group mentions every minute, and incoming private messages every two minutes. New messages are collected from activation onward. You do not need to add a bot to task lists. Personal messages become local cards with links back to Feishu. They do not invoke shared Agents or send replies. New inboxes enable completion sync by default. Moving an assignment to Done completes the original Feishu task. Moving it out reopens it. For an existing read-only inbox, enable sync and approve task access. Use the action in task details to sync an individual previously completed card. Multi-assignee and custom completion tasks need manual confirmation in Feishu.
5. For bot messages, enable the bot, long connections and im.message.receive_v1. Grant the relevant message permissions and add the bot to each target group. Choose bot DMs or groups with comma-separated keywords. The listener only processes visible text and post events while online. Optional bot feedback adds reactions or replies with status. Check uncertain writes before retrying.

## GitHub

Under 数据源 → GitHub, choose repositories (owner/repo, up to ten), assigned issues and/or PRs requesting your review. Sign in to the host GitHub CLI with gh auth login. Every five minutes the host queries GitHub.com via gh using GET requests. No webhooks or public endpoints are required. Search is limited to the first 1,000 matching items per query. Missing results are checked against the original resource. GitHub writes are not supported.

Optional state sync completes a card on issue closure or PR merge. A closed unmerged PR leaves the card open. Reopening is detected when the item matches your filters again. Completion can trigger local rules and authorized Feishu writes.

## Delegation and data

Review the title and description before selecting 保存并指派. Choose a local DSH workspace, optional preset and model. With dsh-agent-connect enabled, connected agents can also be selected. Confirm to send the task into a new conversation using the selected agent's permissions. Imported content is untrusted. No task starts execution on import. Successful turns await review. Stopping tracking leaves the conversation running.

Cards, matched message text, source IDs, settings and pending writes are stored locally in the DSH profile's .kanban/board.sqlite. Closing the board does not stop sync. Disable the connection to stop the listener.

## Shared Agent for Feishu (preview)

Drag empty board space horizontally. Open cards, assignment and settings in centered dialogs. Sharing requires the matching Agento plugin and bot send permissions. It is off by default.

Enable bot DMs under 数据源 → 飞书. In 共享 Agent select one device, workspace, model and Skill for the bot. Grant each app-scoped Open ID separate rights to chat, create, assign, execute and check items. Sharing handles only authorized plain-text DMs. Group and GitHub rules stay independent.

Send 帮助 for commands. 创建任务 uses the latest exchange, or specify a title and checklist lines such as `- [ ] Check layout`. 指派 K-12 binds the configured Agent without starting work. The owner can also assign from the card. 执行 K-12 runs an assigned task. 勾选 K-12 1 checks its first item. Members can only manage their own cards. Results go back to the requester and await owner review.

Codex uses read-only chat and workspace-write execution in a fresh detached checkout next to the main repository. Kimi requires an existing project session for discovery, uses manual approval and needs native worktree creation and Git status for execution. The new checkout must be ready before dispatch. Preview ports and verification belong to the Skill and remain subject to native permissions.

Use a dedicated project and account with trusted members. Workspace write limits do not isolate all reads, tools or credentials. Reconfiguring stops tracking and replies, leaving existing runs and checkouts on the device. The board stores grants, recent exchanges, results and delivery IDs locally.

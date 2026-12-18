# Kanban for DeepSeek Harness

[简体中文](README.zh-CN.md)

Preview build. Install the **dsh-connect-agent** archive in the DSH plugin manager. Requires DSH 0.3.0-rc.3 or a compatible version with Node SQLite. No compilation or Agento installation is needed for the local board.

Open **Kanban** in the sidebar (or More). The initial board UI is in Chinese. Create a task, drag it between stages or use the stage selector. Search by title, workspace, agent or task number. A completion rule can create a follow-up and move an existing task each time a task enters Done, including on completion synced from Feishu. Cycles are rejected.

## Feishu

1. Install [lark-cli](https://github.com/larksuite/cli) on the DSH host. In **Data sources**, use **Feishu group monitoring** for group keywords and **Shared Agent** for bot DMs. They share a bot and have independent subscription and reply switches. **Personal inbox** can use a different CLI profile. Use a trusted DSH connection.
2. Choose a profile, add an existing application with its App ID and App Secret, or select **Quick create**. Confirm with the QR code or browser link. The CLI stores credentials on the host. Closing the dialog stops pending authorization and keeps any application already created.
3. In **Personal inbox**, choose assigned tasks, direct group mentions and/or incoming private messages. Select **Save and sync** and confirm sign-in if prompted. Existing grants are reused.
4. The personal inbox checks open assignments and direct group mentions every minute, and incoming private messages every two minutes. New messages are collected from activation onward. You do not need to add a bot to task lists. Personal messages become local cards. To reply on completion, enable personal replies, authorize sending and turn on the link on that card. New inboxes enable completion sync by default. Moving an assignment to Done completes the original Feishu task. Moving it out reopens it. For an existing read-only inbox, enable sync and approve task access. Use the action in task details to sync an individual previously completed card. Multi-assignee and custom completion tasks need manual confirmation in Feishu.
5. For bot messages, enable the bot, long connections and im.message.receive_v1. Grant the relevant message permissions and add the bot to each target group. Choose bot DMs or groups with comma-separated keywords. The listener only processes visible text and post events while online. Enable bot replies and link individual cards to send completion updates. Additional progress replies are optional. Check uncertain writes before retrying.

## GitHub

Under 数据源 → GitHub, choose repositories (owner/repo, up to ten), assigned issues and/or PRs requesting your review. Sign in to the host GitHub CLI with gh auth login. Every five minutes the host queries GitHub.com via gh using GET requests. No webhooks or public endpoints are required. Search is limited to the first 1,000 matching items per query. Missing results are checked against the original resource. GitHub writes are not supported.

Optional state sync completes a card on issue closure or PR merge. A closed unmerged PR leaves the card open. Reopening is detected when the item matches your filters again. Completion can trigger local rules and authorized Feishu writes.

## Triage in the local inbox

Decide separately whether to delegate, reply to the original Feishu conversation or create a Feishu task. An assigned Feishu task keeps its original ID. Turn off status sync on a card to manage it locally. A new Feishu task uses the card title and assigns you. You can add the sender or original task creator as a follower, which may notify them. A follow-up can also create a Feishu task. Creating a task never starts a run.

Local suggestions use recent conversations and workspaces. **Agent 分析** sends the task, candidate titles, workspace names and timestamps to your selected DSH model. Apply individual suggestions before saving. Continuing an existing conversation requires a separate send confirmation and uses its permissions.

## Delegation and data

Review the title and description before selecting 保存并指派. Choose a local DSH workspace, optional preset and model. With dsh-agent-connect enabled, connected agents can also be selected. Confirm to send the task into a new conversation using the selected agent's permissions. Imported content is untrusted. No task starts execution on import. Successful turns await review. Stopping tracking leaves the conversation running.

Cards, matched message text, source IDs, settings and pending writes are stored locally in the DSH profile's .kanban/board.sqlite. Closing the board does not stop sync. Disable the connection to stop the listener.

## Shared Agent for Feishu (preview)

Drag empty board space horizontally. Open cards, assignment and settings in centered dialogs. Sharing requires dsh-agent-connect 0.4.99 or later and bot send permissions. It is off by default.

Go to **Data sources → Shared Agent**, configure bot DMs and select a device, Git project and model. The Skill and owner prompt are optional. Use either, both, or neither. The owner prompt is visible in the Agent conversation and included with every answer request and shared execution. Keep credentials out of it. New configurations default to read-only conversation for members who can contact the bot. Clear all global permissions for member-only access. An exception uses the member's app-scoped Open ID and replaces all global grants. Clear all of that person's permissions to block them. Remove the exception to restore inheritance. Existing installations retain their member list and command mode until you change the settings.

Private messages receive text replies. Enable **群内 @ 机器人** to reply to explicit mentions with a card visible to the group. This defaults on for new shares. Existing DM-only shares must opt in. Add the bot to the group and grant group mention, message read and bot send permissions. A displayed name alone cannot trigger the Agent. Group mentions use the same member permissions as DMs, with separate worktrees and task histories per sender and chat. Keyword monitoring is independent and skips handled mentions.

With **语义识别** enabled, the DSH default model classifies incoming requests from people with creation rights using the current and previous message. Questions go to the configured Agent for users with chat permission. Clear requests enter the owner's local inbox. For ambiguous requests or classifier failures, reply 创建任务 to file the message or 只回答 to ask for an answer. Classification cannot assign or execute work. Group filters and the personal inbox are separate.

Send 帮助 for commands. 创建任务 uses the latest exchange, or specify a title and checklist lines such as `- [ ] Check layout`. The owner must explicitly enable delegation on a card before a member can assign or execute it, even if they have both grants. 指派 K-12 binds the configured Agent without starting work. The owner can also assign from the card. 执行 K-12 runs an assigned task. 勾选 K-12 1 checks its first item. Members can only manage their own cards. Results go back to the originating chat and await owner review.

The first question creates a separate Git worktree for each sender. Follow-up questions reuse that conversation and checkout. Sending 新对话 starts fresh on the next question. Earlier chats in the source directory are never resumed. Execution always gets another checkout.

Codex uses read-only chat and workspace-write execution in a fresh detached checkout next to the main repository. Kimi requires an existing project session for discovery, uses manual approval and needs native worktree creation and Git status for sharing. The new checkout must be ready before dispatch. The optional prompt and Skill can describe preview and verification steps within native permissions.

Use a dedicated project and account with trusted members. Workspace write limits do not isolate all reads, tools or credentials. Reconfiguring stops tracking and replies, leaving existing runs and checkouts on the device. The board stores grants, recent exchanges, results and delivery IDs locally.

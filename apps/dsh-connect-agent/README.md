# Kanban for DeepSeek Harness

[简体中文](README.zh-CN.md)

Preview build. Install the **dsh-connect-agent** archive in the DSH plugin manager. Requires DSH 0.3 (from 0.3.0-rc.3) or 0.4 (from 0.4.0-rc.1) with Node SQLite. No compilation or Agento installation is needed for the local board.

Open **Kanban** in the sidebar (or More). The initial board UI is in Chinese. Create a task, drag it between stages or use the stage selector. Search by title, workspace, agent or task number. A completion rule can create a follow-up and move an existing task each time a task enters Done, including on completion synced from Feishu. Cycles are rejected.

## Feishu

1. Install [lark-cli](https://github.com/larksuite/cli) on the DSH host. Use **数据源 → 飞书群监控** for group keywords and **Agent 接入 → 共享 Agent** for bot DMs. Group monitoring and sharing can use the same bot with separate reply controls. **Personal inbox** can use a different CLI profile. Use a trusted DSH connection.
2. Choose a profile, add an existing application with its App ID and App Secret, or select **Quick create**. Confirm with the QR code or browser link. The CLI stores credentials on the host. Closing the dialog stops pending authorization and keeps any application already created.
3. In **Personal inbox**, choose assigned tasks, direct group mentions and/or incoming private messages. Select **Save and sync** and confirm sign-in if prompted. Existing grants are reused.
4. The personal inbox checks open assignments and direct group mentions every minute, and incoming private messages every two minutes. New messages are collected from activation onward. You do not need to add a bot to task lists. Personal messages become local cards. To reply on completion, enable personal replies, authorize sending and turn on the link on that card. New inboxes enable completion sync by default. Moving an assignment to Done completes the original Feishu task. Moving it out reopens it. For an existing read-only inbox, enable sync and approve task access. Use the action in task details to sync an individual previously completed card. Multi-assignee and custom completion tasks need manual confirmation in Feishu.
5. For bot messages, enable the bot, long connections and im.message.receive_v1. Grant the relevant message permissions and add the bot to each target group. Choose bot DMs or groups with comma-separated keywords. The listener only processes visible text and post events while online. Enable bot replies and link individual cards to send completion updates. Additional progress replies are optional. Check uncertain writes before retrying.

In the bot settings, select **检查权限** to check the published app’s bot permissions and message subscription. Setup runs this check automatically for new connections. The checklist follows the features you enable. If a check is unconfirmed, verify the published version in Feishu. No test message is sent.

## GitHub

Under 数据源 → GitHub, choose repositories (owner/repo, up to ten), assigned issues and/or PRs requesting your review. Sign in to the host GitHub CLI with gh auth login. Every five minutes the host queries GitHub.com via gh using GET requests. No webhooks or public endpoints are required. Search is limited to the first 1,000 matching items per query. Missing results are checked against the original resource. GitHub writes are not supported.

Optional state sync completes a card on issue closure or PR merge. A closed unmerged PR leaves the card open. Reopening is detected when the item matches your filters again. Completion can trigger local rules and authorized Feishu writes.

## Triage in the local inbox

Decide separately whether to delegate, reply to the original Feishu conversation or create a Feishu task. An assigned Feishu task keeps its original ID. Turn off status sync on a card to manage it locally. A new Feishu task uses the card title and assigns you. You can add the sender or original task creator as a follower, which may notify them. A follow-up can also create a Feishu task. Creating a task never starts a run.

Local suggestions use recent conversations and workspaces. **Agent 分析** sends the task, candidate titles, workspace names and timestamps to your selected DSH model. Apply individual suggestions before saving. Continuing an existing conversation requires a separate send confirmation and uses its permissions. A linked conversation is followed read-only: the board never writes to it. Each new answer is recorded on the card as a reply draft. The stage and the Feishu task stay as you left them. Running conversations and shared Agent conversations can be linked to follow only. A shared Agent conversation links itself to an open card when the request contains that card's GitHub link or quotes its Feishu message, and then only tracks progress.

## Tasks from any conversation

Ask the Agent in DSH or Kimi Code, for example “Turn this into a board task and create a Feishu task”. It calls `toagent_board`, which links the new card to the conversation it runs in. `action` is `list`, `create`, `link`, `update` or `draft`. `create` puts the card in Inbox or To do. Set `feishuTask` to `"new"` to create a Feishu task assigned to you, or to an existing Feishu task link or GUID to link it; both need task sync in the personal inbox. `draft` saves a reply for you to review. The Agent passes `stage` only when you ask for it in the conversation. Shared Agent conversations cannot use this tool. Codex is not supported yet.

Open **任务** in a conversation's right sidebar to see its linked cards. Change the stage, edit and send the reply draft, create a card for the conversation or link an existing one. On a card, **新对话** next to a suggested workspace opens a new empty conversation there and links it to the card.

In the Agento app, each open card can change its stage, send its reply to Feishu or start a new linked conversation. A conversation's info page lists its cards under **看板任务**, where you can create or link one.

## External Agents (MCP and OpenAI-compatible)

In Kanban, go to **Agent 接入 → 模型与权限** and choose **改名** beside a model. Save the new name and start a conversation with it in the calling client. The credential, shared Agent and grants stay the same. To set up access, add a shared Agent, turn on **外部接入** and issue a credential to each caller. Save it when it appears. The board stores its hash. Configure up to 16 model names per credential, each pointing to a shared Agent with its own access level. Edit the mapping without rotating the key. Old keys still use `shared-agent`. Choose a credential, protocol and model under **接入指南** to copy the URL and example. View recent requests under **调用记录**. Send `Authorization: Bearer <token>`.

- **OpenAI compatibility**. Use the Base URL ending in `/openai/v1`. List available models with `GET /models`. Send `model` and `messages` to `POST /chat/completions`. A first message without a conversation ID opens a fresh chat. Return the `X-Conversation-Id` response header or set `conversation_id` in the body to continue. Without an ID, only a unique match for the full history including the assistant reply resumes a chat. Changing model, access or workspace starts a separate session.
- **MCP**. Connect via Streamable HTTP at the URL ending in `/mcp`. The first model is the default. Pass `model` to select another. Use `conversation` to continue an `ask` call. Requests lasting over 40 seconds return a task ID for `get_result`.
- **Access and progress**. Chat grants expose `ask` and `get_result` using the device’s read-only, plan or manual approval mode. Execution grants also expose `review_pr`, `query_ops` and `fix_pr`, and can run commands with the shared Agent’s permissions in a separate worktree. Linked trees are eligible for safe cleanup after 30 idle minutes. Tool events appear in OpenAI streams as `delta.agent_tool` and `reasoning_content`, with the answer in `content`. For other responses see `agent_tools` or MCP `structuredContent.tools`. The host runs the tools. Clients should never replay them.

The relay can read requests and responses. Share keys only with trusted callers. Keep DSH and the relay connection online. Disabling the Agent or revoking a key blocks new requests. Work already submitted to a device may continue.

## Delegation and data

Review the title and description before selecting 保存并指派. Choose a local DSH workspace, optional preset and model. With dsh-agent-connect enabled, connected agents can also be selected. Confirm to send the task into a new conversation using the selected agent's permissions. Imported content is untrusted. No task starts execution on import. An Agent never changes a card's stage or its Feishu task status. When it answers, the card shows **Agent 已回复** with the answer as an editable draft. Select **回复到飞书** to send your reviewed text to the original message, or as a comment on the linked Feishu task. Sending does not change the stage. You move the card yourself. Stopping tracking leaves the conversation running.

Cards, matched message text, source IDs, settings and pending writes are stored locally in the DSH profile's .kanban/board.sqlite. Closing the board does not stop sync. Disable the connection to stop the listener.

## Shared Agent for Feishu (preview)

Drag empty board space horizontally. Open cards, assignment and settings in centered dialogs. Sharing requires dsh-agent-connect 0.4.122 or later and bot send permissions. It is off by default.

Go to **Agent 接入 → 共享 Agent → 添加共享 Agent**. Settings are grouped into capability cards: environment, member permissions, group mentions, direct run, board tasks and reply style. Turn a capability on, then open its card to configure it. Choose a Feishu bot, device, workspace and model. Repeat to add more shared Agents. Each active Agent needs its own Feishu app and has independent permissions, conversations and replies. Select a row to edit, pause or remove it. Removal preserves local tasks and the Feishu app. The Skill and owner prompt are optional. Use either, both, or neither. The owner prompt is visible in the Agent conversation and included with every answer request and shared execution. Keep credentials out of it. New configurations grant chat access to everyone who can contact the bot. Chat uses the selected runtime permission. Clear all global permissions for member-only access. An exception uses the member's app-scoped Open ID and replaces all global grants. Clear all of that person's permissions to block them. Remove the exception to restore inheritance. Existing installations retain their member list until you change the settings.

Private replies use Markdown cards. The device list refreshes while the editor is open. You can select a reconnecting Codex device and choose its workspace and model once it is ready. Enable **群内 @ 机器人** to reply to explicit mentions in the group or the originating topic. A mention outside a topic opens a new topic under that message, and each topic keeps its own conversation context. This defaults on for new shares. Existing DM-only shares must opt in. Add the bot to the group and grant group mention, message read and bot send permissions. A displayed name alone cannot trigger the Agent. Group mentions use the same member permissions as DMs, with one conversation per topic and one private conversation per sender. Keyword monitoring is independent and skips handled mentions. Replies include up to 6,000 characters of the referenced message as context for answers and tasks. If the bot cannot read the original, paste its text directly.

The selected Agent receives the current speaker’s Feishu Open ID, their name when available, and their permissions. Only a validated tool call for that message can change a card. A title, a quoted instruction or a model reply alone cannot create a task. Help, reset and task lookups remain available without a model call. Resetting a topic starts a new conversation for everyone in it.

Ask the bot to create a task or to-do. Wait for the board to reply with a K-number. The owner must allow delegation on that card before a member can assign or execute it. Members can manage only their own cards in the original chat or topic. The owner accepts the final result. Send 帮助 for details.

Turn on **Direct run** to let members with the execute grant work without cards. Their messages go to the Agent in a worktree dedicated to that conversation, so it can review, investigate or change code right away and continue in later messages. Chat-only members in the same topic keep a separate conversation. 新对话 resets both. Direct runs use the selected runtime permission and have up to an hour per message. Worktrees are kept for follow-ups and removed automatically once the conversation has been idle for 30 minutes or is reset. A tree with uncommitted or unpushed work is kept and retried later. A worktree created by automatic assignment is removed after the task is accepted. Grant execute only to trusted members.

Upgrade both ends of a desktop pairing to Agento 0.4.122 or later. With Kimi Web, saving a share with task rights verifies and reuses the Agento MCP service or registers it once per host. Other Kimi windows may see its name. Only the matching live Feishu turn can submit a task. The host must be able to reach the MCP callback. Chat-only shares do not install it. Existing shares can continue chatting. Save again to enable tools. New shares default to the highest available runtime permission. Existing shares keep their selected mode. Full access can let chat participants run commands outside the workspace.

Chat and non-code tasks use the selected directories. Reviews, code runs, implementation and pull requests use new temporary worktrees. After the run, the plugin keeps trees if changes are pending or safe removal cannot be verified. Check the execution receipt. Use trusted accounts and projects. Worktrees are not a security boundary.
Use a dedicated project and account with trusted members. Workspace write limits do not isolate all reads, tools or credentials. Reconfiguring stops tracking and replies, leaving existing runs and checkouts on the device. The board stores grants, recent exchanges, results and delivery IDs locally.

## Task context and replies

Enable comment sync in the personal inbox. Existing profiles require reauthorization. Each cycle checks up to 16 tasks, keeping the latest 100 comments per task. Refresh a card to see dates, assignees, attachment names and discussion. Local descriptions remain separate from the source. Preview assignments, optionally include up to 10,000 characters of recent discussion and add one-off instructions. Agent analysis also uses task context.

Grant comment write access, then opt in on individual cards to post predefined stage updates without sending private notes or discussions. Enable reactions and streaming in shared Agent settings with the corresponding bot permissions. Grant **Create and update cards** (`cardkit:card:write`) to stream Markdown into one CardKit card in DMs and group chats. If card creation fails, the bot tries ordinary card edits. With streaming disabled it sends a single final card.

## Automatic assignment

In **Kanban → 自动处理**, select a source, a trusted sender, creator or repository for external sources, an optional keyword and an execution target. Only newly added cards enter the queue. The first enabled match wins. A saved inbox or to-do card without a linked session can also be queued once. Shared bot cards retain their own permission flow. Remote execution requires dsh-agent-connect 0.4.108 or later.

Keep DSH running. The board starts one automatic assignment at a time using the selected Agent's permissions. A matching repository may contain untrusted issue text. Use restricted workspaces and trusted inputs. Review the result before marking the task done. Feishu replies and stage comments use the source permissions and the card's opt-ins. Only an explicitly reviewed reply or a status receipt goes back. GitHub remains read-only.

## Batch updates and Agent settings

On the Plugins page, choose **批量更新**, review the version changes and confirm the selection. DSH installs compatible stable registry packages one at a time, with toagent last. Git, local archives and built-in plugins stay under individual management. Use **隐藏入口** to hide the button or **插件 → 已安装 → toagent → 显示批量更新** to restore it.

In a main DSH chat, ask “Use toagent_config to set Kanban concurrency to 3”. Call `toagent_config` with `{}` to list settings, or with `{"key":"concurrency","value":"3"}` to change one. You can set concurrency from 1 to 6 or toggle the update button, configured GitHub monitoring, Feishu group monitoring and the personal inbox. Changes require one-time native approval. Connect accounts and authorize scopes in Data sources first.

## Automation rules

Choose **Kanban → 自动处理 → 新建规则**. Choose a trigger to match incoming tasks by source and conditions, or enter a schedule and the instructions to run in DSH. Both appear in the same list. Priority and concurrency apply to task matching. Editing a match cancels queued work under its old conditions. DSH keeps its native schedule history.

For another computer, enable automation management when pairing in Agento on the host, then select that computer in the rules list. Direct DSH Web connections support time triggers only. Use `{"action":"help"}` in `toagent_config` to manage rules and previously authorized Feishu bot profiles.

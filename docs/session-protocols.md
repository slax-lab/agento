# Native session features in DSH

**English** · [简体中文](session-protocols.zh-CN.md) · [Developer guide](README.md)

Checked on 2026-12-15 with Agent Connect 0.4.71, DSH 0.3.0-rc.2, Codex CLI 0.177.4 and Kimi Code Web 2.9.0. These features cover Codex app-server sessions and remote Kimi Code sessions. A local Kimi ACP session can have a different set of capabilities.

## Pin a session

Use **Pin session** in the DSH sidebar. DSH stores one pin order per profile. The same conversation stays pinned in the flat list and within its Agent, device and workspace groups. You can pin a cached conversation while the device is offline. Confirmed archiving removes its pin. Pinning does not open the conversation or change the provider's own client settings.

## Sidebar activity and titles

Select **Recently updated** to move a conversation up on a new user message. Pinned sessions keep their priority. Manual order keeps the positions you chose. Codex list refreshes use the thread recency time when available. Kimi Code can report a new prompt through the device feed even when the conversation is closed. After reconnecting, the plugin can also recover a missed send from dated user messages in Codex or Kimi Code history. Replies, title edits and tool events do not count as sends.

After a successful rename, the sidebar and the open session update together. DSH keeps the existing title and shows the failure in its rename dialog if the operation fails.

## Interactive previews

Codex `visualize` references display HTML diagrams and mockups where they appear in the reply, including earlier turns and forks. The preview loads as it approaches the viewport. Expand it, reload it, or open the file in the DSH sidebar. To return to the conversation, click **×**, press **Esc**, or click the dimmed area outside the expanded preview. Your selection stays in place.

Inline previews run in an isolated sandbox. Use self-contained files with embedded styles and scripts. External libraries, Codex host tools and paths outside the project are unavailable. Retry after reconnecting the device.

The DSH webview caches up to 24 small previews locally, scoped to the session and file path. Reopening one within five minutes reuses its HTML. Use **Reload preview** to read changes immediately. When a diagram calls `window.openai.setWidgetState`, the same version can restore that state after switching sessions or reloading the page. A changed file starts with a clean state. Storage availability and size limits apply. The plugin does not record arbitrary clicks or form input.

## Read the numbers below the input

DSH renders the readings through its own performance and context controls. Its compact layout displays fewer fields. A new or historical session may have no readings yet.

| Reading | How it is calculated |
| --- | --- |
| tok/s | Total measured output tokens divided by their generation time. Codex needs a live stream with multiple text chunks and the matching usage notification. Kimi prefers recorded step timing and can estimate from the first response item to step end. Time spent running tools is excluded. |
| Tokens | Codex provides cumulative input and output. Cached and reasoning tokens are already included. Kimi uses the turn total when present and otherwise sums the steps. |
| Cache hit | Cache reads divided by all input, including cache writes. |
| Context | The last known context size divided by capacity. A context size is independent of cumulative token spend. |

The [session stats adapter](../apps/dsh-plugin/src/session-stats.mjs) publishes `sessionStats`, `tokenUsage` and `contextPressure`. Historical counts depend on the provider, the cached session and previously recorded usage. Loading older pages can fill missing Kimi totals. Switching accounts never combines their usage records. A missing timing sample or unknown window size leaves the corresponding reading blank.

## Session controls

| Entry point | What it does |
| --- | --- |
| `/ac-progress` | Shows the current Codex plan or Kimi to-do list. The DSH Timeline plugin can also read plan snapshots as task trees. An empty list clears progress. |
| `/ac-agents` | Shows subagents and their individual steps, results and controls when available. |
| `/ac-jobs` | Shows background jobs and any available terminal controls. |
| `/ac-plan`, `/ac-swarm`, `/ac-goal` | Uses Codex collaboration modes or Kimi profile controls as advertised. Codex applies mode selection with the next message. Kimi confirms configuration through the session API. DSH can display submitted plan documents and provider goals. |
| Queue | The DSH inbox merges provider and local pending messages. Plain messages can use the provider queue. Attachments, handoffs and per-message settings stay in the desktop queue. Queue changes are checked against fresh state. |
| `/ac-native` | Opens provider tools on demand. Codex supports event and realtime history, attachment metadata, voice and plugin lists and search on supported hosts. Kimi offers wait, continue, context usage, per-turn file versions and worktree operations when available. Search is scoped to the device and visible sessions. Kimi servers may disable indexing. |
| `/ac-mcp` | Lists configured services. A service requesting login can return a browser authorization link. Kimi also supports completing or cancelling the pending flow. |
| Workspace | On remote Codex, an open file can use `fs/watch` until the viewer closes. A change triggers an updated stat. Other providers keep their existing file access. |

## Restart and ownership

Opening a Codex conversation does not resume it. Reading its goal, queue, skills, token usage or history does not require a writer. On reconnect the plugin reopens the read stream. It never replays a previous prompt.

If the host has `@deepseek-ai/dsh-session-auto-resume` enabled, the [recovery adapter](../apps/dsh-plugin/src/session-recovery.mjs) can add pending submissions to its decision list. It saves only accepted identifiers. A restart requires an exact match with the latest remote turn and no active work or queued prompts. Kimi can continue a failed or interrupted turn, excluding a known user cancellation. Codex offers an explicit follow-up for a failed turn only. A decision is required even when DSH automatically restores local work. The plugin cannot restart DSH itself.

## Boundaries and evidence

- The plugin projects remote tasks for display. Timeline annotations, editing and scheduled reports remain local to DSH. A provider can omit earlier plans, token samples or child events.
- Codex background process IDs do not supply an interactive terminal handle. Live audio, taking over an existing PTY and writing arbitrary attachment payloads are outside the adapter. Kimi diagnostic export and marketplace installation are also outside it.
- The adapters use the [Codex app-server protocol](https://developers.openai.com/codex/app-server/), the connected Kimi server's OpenAPI and AsyncAPI definitions, and [DSH session APIs](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.zh.md). See [protocol tests](../packages/core/tests/native-session.test.ts) and [DSH adapter tests](../apps/dsh-plugin/tests/dsh-native-session.test.ts).

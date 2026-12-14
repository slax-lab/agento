# Remote session progress and recovery

**English** · [简体中文](session-protocols.zh-CN.md) · [Developer guide](README.md)

Checked on 2026-12-14 with Agent Connect 0.4.66, DSH 0.3.0-rc.1, Codex CLI 0.177.4 and Kimi Code 2.9.0. This describes remote conversations imported into DSH. Availability depends on the host, account and model.

## Where to find a plan

| Feature | Current behavior | Limit |
| --- | --- | --- |
| Kimi Code tasks | Open `/ac-agents` to see the main agent’s latest `todo.items` snapshot. Reconnect and undo can replace or clear the list. | We fetch child histories on demand. We do not subscribe to separate child plans with `agent_ids`. |
| Codex steps | The same panel displays the latest `turn/plan/updated` list when received. | The plugin does not retain per-turn snapshots or show `explanation`. A `plan` item and its `item/plan/delta` text cannot restore step completion. |
| Plan mode | When Kimi advertises `plan_mode`, use `/ac-plan` for the next prompt. | Kimi mode changes are not synchronized in both directions. The Codex adapter can send `collaborationMode`, but its on-demand DSH path advertises `plan: false`. Neither uses DSH plan review. |
| DSH Timeline | The Timeline section in Context Insights shows events derived from the transcript. | Imported chats lack `plugin:timeline/*` records and the native `timeline` projection for task trees, annotations and periodic reports. |

The [phone information panel](../apps/mobile/src/mobile/info.tsx) uses the same list as the [DSH activity panel](../apps/dsh-plugin/src/tools.jsx). Step counts come from provider events.

## Recovery

DSH’s `@deepseek-ai/dsh-session-auto-resume` tracks native `session/event` events. On host startup it checks for interrupted work and either asks or sends a continuation according to policy. A user stop ends the turn. Recovery requires the DSH host to be running.

Agent Connect substitutes the session controller only at the [web gateway](../apps/dsh-plugin/cordis.patch.yml). The [host adapter](../apps/dsh-plugin/src/host.mjs) streams remote events to the UI without creating native recovery markers. A native DSH session that mentions an agent can qualify independently of its delegated tasks. While the host runs, the adapter retries runtime connections with backoff and restores read subscriptions without replaying writes. Codex can reattach to a still-running turn started here. Viewing a plan does not claim a writer.

## Selected gaps in native protocols

These methods or fields appear in the checked schemas. Experimental or local APIs may be unavailable remotely.

| Area | Codex | Kimi Code |
| --- | --- | --- |
| Queue and interruption | The DSH queue is maintained by the plugin. Missing `thread/queue/*` and `thread/queue/changed` synchronization. | Prompt submission and steering work. Missing `GET …/prompts` queue sync, `:wait` and `:continue`. |
| Planning and collaboration | DSH does not expose native plan mode, goal controls, skill discovery or `thread/prepareApprovedPlan`. | Missing `swarm_mode`, `goal_control` and child-specific live subscriptions. The plugin coordinates cross-device dispatch. |
| History and files | Missing native `thread/search`, `thread/attachment/*` management, `fs/watch` and `fs/changed`. Images use native image input. | Git diffs are available. Gaps include `file-history/changes`, `file-history/content`, `context/summary`, `context/items` and worktree retry and recreation. |
| Other | Realtime voice, experimental `thread/timeline/list` for ordinary and realtime history, interactive process input and terminal resizing. | MCP status is available. OAuth management, the plugin marketplace and session export are missing. |

## Evidence

- Inspected the installed [Timeline](https://www.npmjs.com/package/%40deepseek-ai/dsh-timeline), recovery and plan components alongside the [DSH session documentation](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.zh.md).
- Checked the experimental JSON Schema and [Codex app-server reference](https://developers.openai.com/codex/app-server/). The isolated server with a test model endpoint did not advertise `update_plan`. [Protocol fixtures](../packages/core/tests/codex-actions.test.ts) cover snapshot routing, replacement and clearing in the [Codex adapter](../packages/core/src/codex.ts). The UI test used simulated steps.
- Checked Kimi Web’s `/openapi.json` and `/asyncapi.json`. A test model invoked `TodoList` on an isolated Kimi server. A live subscription and a fresh subscription both received the two-step snapshot handled by the [Kimi adapter](../packages/core/src/kimi.ts).

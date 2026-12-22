# Agento for DeepSeek Harness

**English** · [简体中文](README.zh-CN.md)

Use the DSH sidebar and composer to work with local and remote coding agents on macOS. This plugin is the Mac component of [Agento](https://github.com/slax-lab/agento).

## Install in DSH

On macOS 14 or later, the same prebuilt plugin works on Apple Silicon and Intel. You only need DSH. No terminal, compiler or developer account is required.

1. Open **Plugins → Add plugin → Install a third-party plugin**.
2. Paste the name below into **Package name or address**. DSH also has an **Install guide and examples** section.
3. Review the package and confirm installation. After installing or updating, restart DSH (for the web profile, restart `dsh web`). The host keeps running the previous version until it restarts.

```text
dsh-agent-connect
```

**Updates** · Choose **Plugins → Refresh → Agento → Update** when a new version appears. Installing by name keeps this option available.

**Install a specific version** · On a fresh install, pnpm may skip recent releases during its waiting period. To request a particular release, copy the versioned package name from the [latest Release](https://github.com/slax-lab/agento/releases/latest), for example `dsh-agent-connect@0.4.98`. Paste it into **Package name or address** and check the version before confirming.

**Manual install** · Open the [latest Release](https://github.com/slax-lab/agento/releases/latest). Under **Assets**, download the `.tgz` file whose name starts with `dsh-agent-connect-`. Leave it compressed and paste its full local path into the same field. Skip the **Source code** downloads. For future updates, repeat with the new archive.

Open Agento Connections settings. Add a remote device or enable a configured local CLI such as Codex, Kimi Code, Claude Code or OpenCode. Check the launch permissions for each local agent before enabling it. Full access allows the CLI to change files and run commands. Turn it off to follow the CLI's own policy.

## Work in a project

- Right-click an offline device group or conversation and choose **Remove offline device** (移除离线设备). You can also remove it under **Settings → Agento Connections → Remote agents**. Remote conversations and pairing are preserved. Expand **Removed devices** to restore visibility.

- Choose the agent first in a new chat. For remote Codex and Kimi Code, browse directories on the selected machine or enter an absolute path there.
- Use the model picker or `/model`. Kimi models are grouped by provider. For local Kimi model discovery, the CLI must support `kimi provider list --json`.
- Hover over progress, agents or jobs for a preview. Choose **Details** for that item. Use `/ac-progress`, `/ac-agents` or `/ac-jobs` for separate lists and `/ac-native` for remote session tools. [Usage readings and protocol support](../../docs/session-protocols.md) depend on the selected agent.
- Choose permissions at the lower left of the composer in a new or existing chat. Codex offers read-only, workspace write or full access as allowed by the project. Kimi Code and Claude Code show their own approval modes. Your choice applies from the next turn and stays with this device, project and conversation.
- In a native DSH main conversation, hover over the first question of a turn and choose **Rewind from here** (从这里撤回), or select a question with `/ac-rollback`. DSH continues in the same workspace with earlier turns and archives the original conversation. Rewinding the first turn starts an empty conversation. Workspace files stay unchanged.
- In supported Codex and remote Kimi Code sessions, hover over your message and choose **Rewind from here** (从这里撤回), or open `/ac-rollback`. Confirming permanently removes that turn and all later turns from the same conversation. Workspace files stay unchanged.
- Open a conversation to see cached history and available attachments. Offline entries can show previously cached content. A file that is missing from both the source and cache may appear as a path.
- Right-click a conversation and choose **Move to folder** (移到文件夹) to create or select a folder. Right-click the folder to pin it independently, rename it or dissolve it. Folders stay visible across layouts. Dots to the left of the folder menu show unread completions (green), requests for your input (yellow) and unread failures (red), even when collapsed. Dissolving one returns its conversations to their original groups.
- Use **Copy Session ID** in the sidebar or conversation header to copy the original Codex thread ID or Kimi Code session ID for a remote conversation.
- Fork from a completed reply to retain the history through that turn. Use the sidebar action for the whole conversation. Some Kimi servers support only whole-conversation forks after a task ends.
- In a DSH conversation, type `@Agent` for automatic matching or name an agent such as `@Kimi Code`. Check the proposed device, project and task before approving. Agent suggestions require a lead conversation that can use the Agento MCP. Receiving tasks requires no MCP setup.
- For Codex and compatible local clients, mention an agent in the first message to register the tool. Remote Codex needs server support for dynamic tools. Existing threads without a tool binding cannot dispatch.
- To lead from Kimi Code Web, use **Agent connections → Permissions** to verify and enable the host-wide MCP. The Kimi host must reach this Mac’s MCP on loopback port 47823. If verification fails, use DSH as the lead. Use the same settings to remove the service.

## Agento enhancements

Choose **Fork** from the sidebar or a completed reply. Keep the current agent for a native fork. With **Agent handoff** enabled, choose another agent. On the same device, the original directory is selected by default. Click the path to change it. For remote Codex and Kimi Code, the folder picker browses the target device. When switching devices, select a project before confirming. DSH imports individual messages. Other agents receive the visible text through the selected turn as one message and may bill for the reply. Attachments, tools and workspace files stay behind.

Use **Settings → Agento 增强** to choose which conversation controls, file actions, sidebar features and tools to show. Hiding folders preserves their contents. Use **Agento 连接** for devices and pairing.

Use the native DSH workspace menu to attach extra directories. A +N badge shows how many are attached.

New conversations sync titles from the agent. Kimi Code uses the host title service. Until Codex supplies a name, the list shows a preview of the first message. Only a manual rename writes a Codex title.

When Codex, Kimi Code or Claude Code returns a suggestion, press Tab in the empty composer to insert it or Esc to dismiss it. Disable suggestions per agent in Agento Enhancements. If the host supplies no suggestion, Agento skips it without starting another inference.

## Shared conversations in Kanban

With dsh-connect-agent 0.1.7 and dsh-agent-connect 0.4.100, Skills and prompts are optional. New shares separate sessions by sender and chat in the selected directory. With Agento 0.4.121 and toagent 0.1.24, new shares default to the highest supported runtime permission for chat and execution. Existing shares retain their previous modes unless you change them. Full access can let anyone with chat access run commands and modify files outside the workspace. Check member access before enabling a share. Enable separate chat worktrees where supported. Existing shares retain checkout isolation. Execution requires a new checkout and explicit permission. Use trusted accounts and projects. Checkouts do not isolate credentials or all reads.

## Remote Hermes

In Agento Connections, open the remote Hermes entry. Choose Webapp and enter the Webapp base URL (including any reverse proxy prefix), username and password. Use HTTPS for remote hosts and forward WebSockets through your proxy. Agento stores the encrypted session and discards the password after login. Sign in again if the session expires. Webapp password login must be enabled. OAuth and OIDC are not supported.

Choose API Key for an existing Hermes API Server. Both modes support text conversations.

## Pair a phone

Open **Agento Connections → Device pairing** and scan the code in the companion app. The QR code includes a secret and expires after five minutes. Both endpoints must support `ac2`. Pair older devices again after upgrading. Keep the Mac online and remove lost devices from the pairing list.

## Local agents and desktop forwarding

Enable your configured tools in **Settings → Agento Connections → Local agents**. Codex uses app-server, Kimi Code and OpenCode run local web services, Claude Code uses streaming JSON, and Hermes uses its TUI gateway.

Update both computers. On the host, open **Device pairing → Share with another computer**. Choose local and directly connected remote agents. Set each to read-only or allow execution. Agents received through another computer cannot be forwarded again. You can also grant automation management independently, even with no agents selected. This grants control over all schedules and Kanban rules, including tasks that can run unshared agents. Only grant it to your own trusted computer. Paste the single-use code on the receiving computer. Choose **Manage** next to the paired computer on the host to change agents or permissions. Removing a pairing leaves original conversations intact.

Under **Remote agents**, **Connected computers** shows incoming pairings even if they only allow reading or automation. Disconnecting a computer removes all its forwarded agents from this Mac. A direct agent device can instead be removed from the list and restored later. On the sharing Mac, **Manage → Local DSH** adds native conversations to an existing pairing. Enable execution separately to create or continue conversations. Existing permissions stay unchanged until saved.

## Configure Agento from DSH

In a main DSH chat, ask “Use agento_config to group conversations by device”. The native tool accepts `{}` to inspect settings or `{"key":"sidebar","value":"devices"}` to change one setting. It covers enhancement switches, sidebar grouping and local Agent switches. Each write needs a one-time DSH approval. Use `{"action":"help"}` for operations including pairing management and DSH schedules. Sign in and exchange one-time codes in Settings. External MCP management is a separate opt-in. Anyone with the local MCP key can then make changes without individual approvals.

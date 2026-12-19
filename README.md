# Agento

**English** · [简体中文](README.zh-CN.md)

Use Codex, Kimi Code and other coding agents in DeepSeek Harness (DSH) on your Mac. Continue the same conversation from your phone with **Agento**.

[Download the latest plugin](https://github.com/slax-lab/agento/releases/latest) · [Android](https://www.pgyer.com/agentconnect) · [iPhone and pairing](apps/mobile/README.md)

[Kanban for DSH](apps/dsh-connect-agent/README.md) is a separate plugin for local tasks, Feishu and agent assignment.

## Install in DSH

On macOS 14 or later, the same prebuilt plugin works on Apple Silicon and Intel. You only need DSH. No terminal, compiler or developer account is required.

1. Open **Plugins → Add plugin → Install a third-party plugin**.
2. Paste the name below into **Package name or address**. DSH also has an **Install guide and examples** section.
3. Review the package and confirm installation. Restart only if DSH asks.

```text
dsh-agent-connect
```

**Updates** · Choose **Plugins → Refresh → Agento → Update** when a new version appears. Installing by name keeps this option available.

**Install a specific version** · On a fresh install, pnpm may skip recent releases during its waiting period. To request a particular release, copy the versioned package name from the [latest Release](https://github.com/slax-lab/agento/releases/latest), for example `dsh-agent-connect@0.4.95`. Paste it into **Package name or address** and check the version before confirming.

**Manual install** · Open the [latest Release](https://github.com/slax-lab/agento/releases/latest). Under **Assets**, download the `.tgz` file whose name starts with `dsh-agent-connect-`. Leave it compressed and paste its full local path into the same field. Skip the **Source code** downloads. For future updates, repeat with the new archive.

## Connect your first agent

Right-click an offline device group or conversation and choose **Remove offline device** (移除离线设备). You can also remove it under **Settings → Agento Connections → Remote agents**. Remote conversations and pairing are preserved. Expand **Removed devices** to restore visibility.

Open **Settings → Agento Connections**. Select your agent under **Remote agents** to sign in, or enable a configured CLI under **Local Agents**. Start a conversation, choose an agent and select its project and model.

Choose permissions at the lower left of the composer in a new or existing chat. Codex offers read-only, workspace write or full access as allowed by the project. Kimi Code and Claude Code show their own approval modes. Your choice applies from the next turn and stays with this device, project and conversation.

Right-click a conversation and choose **Move to folder** (移到文件夹) to create or select a folder. Right-click the folder to pin it independently, rename it or dissolve it. Folders stay visible across layouts. Dots to the left of the folder menu show unread completions (green), requests for your input (yellow) and unread failures (red), even when collapsed. Dissolving one returns its conversations to their original groups.

Use **Copy Session ID** in the sidebar or conversation header to copy the original Codex thread ID or Kimi Code session ID for a remote conversation.

In a native DSH main conversation, hover over the first question of a turn and choose **Rewind from here** (从这里撤回), or select a question with `/ac-rollback`. DSH continues in the same workspace with earlier turns and archives the original conversation. Rewinding the first turn starts an empty conversation. Workspace files stay unchanged.

In supported Codex and remote Kimi Code sessions, hover over your message and choose **Rewind from here** (从这里撤回), or open `/ac-rollback`. Confirming permanently removes that turn and all later turns from the same conversation. Workspace files stay unchanged.

To continue on your phone, open **Phone App** in the plugin settings. Scan the one-time code with Agento and keep the Mac online. The Mac manages your agent accounts. No separate relay setup is required.

[Using the plugin](apps/dsh-plugin/README.md) · [Phone pairing](apps/mobile/README.md) · [Developer guide](docs/README.md) · [License](LICENSE)

## Agento enhancements

Choose **Fork** from the sidebar or a completed reply. Keep the current agent for a native fork. With **Agent handoff** enabled, choose another agent. On the same device, the original directory is selected by default. Click the path to change it. For remote Codex and Kimi Code, the folder picker browses the target device. When switching devices, select a project before confirming. DSH imports individual messages. Other agents receive the visible text through the selected turn as one message and may bill for the reply. Attachments, tools and workspace files stay behind.

Use **Settings → Agento 增强** to choose which conversation controls, file actions, sidebar features and tools to show. Hiding folders preserves their contents. Use **Agento 连接** for devices and pairing.

Use the native DSH workspace menu to attach extra directories. A +N badge shows how many are attached.

New chats sync titles automatically and preserve existing names. Remote Kimi Code uses its host's title service with managed OAuth. If Codex returns no name, Agento requests a short inference in the original thread and saves the name there. Old chats are not retitled in bulk.

After a live reply, a suggestion may appear inside an empty composer. Press Tab to insert it for editing or Esc to dismiss it. Turn off prediction requests separately for Codex and remote Kimi Code under Agento Enhancements. If the Codex prediction method is unimplemented, a short inference in the same thread can use additional tokens. Turning off predictions does not affect titles. Agento Connections also exposes the native Kimi switch on supported hosts. It affects all sessions using that host profile.

[Compare client capabilities](docs/client-capabilities.md)

## Local ACP

Configure your CLI in a terminal, then enable it in **Settings → Agento Connections → Local agents**. If it is missing, expand the list of undetected agents and specify its executable path.

| Agent | Command |
| --- | --- |
| Kimi Code | `kimi acp` |
| OpenCode | `opencode acp` |
| Qwen Code | `qwen --acp` |
| Hermes | `hermes-acp` |

Kimi Code and OpenCode can list models before you create a conversation. If a CLI reports models only after creating a session, the first message uses its configured default. Permissions, commands, forking and deletion depend on the CLI. Automatic approval of single-use tool requests is off by default.

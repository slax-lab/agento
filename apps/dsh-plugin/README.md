# Agent Connect for DeepSeek Harness

**English** · [简体中文](README.zh-CN.md)

Use the DSH sidebar and composer to work with local and remote coding agents on macOS. This plugin is the Mac component of [Agento](https://github.com/slax-lab/agento).

## Install in DSH

On macOS 14 or later, the same prebuilt plugin works on Apple Silicon and Intel. You only need DSH. No terminal, compiler or developer account is required.

1. Open **Plugins → Add plugin → Install a third-party plugin**.
2. Paste the name below into **Package name or address**. DSH also has an **Install guide and examples** section.
3. Review the package and confirm installation. Restart only if DSH asks.

```text
dsh-agent-connect
```

**Updates** · Choose **Plugins → Refresh → Agent Connect → Update** when a new version appears. Installing by name keeps this option available.

**Install a specific version** · On a fresh install, pnpm may skip recent releases during its waiting period. To request a particular release, copy the versioned package name from the [latest Release](https://github.com/slax-lab/agento/releases/latest), for example `dsh-agent-connect@0.4.80`. Paste it into **Package name or address** and check the version before confirming.

**Manual install** · Open the [latest Release](https://github.com/slax-lab/agento/releases/latest). Under **Assets**, download the `.tgz` file whose name starts with `dsh-agent-connect-`. Leave it compressed and paste its full local path into the same field. Skip the **Source code** downloads. For future updates, repeat with the new archive.

Open Agent Connect settings. Add a remote device or enable a configured local CLI such as Codex, Kimi Code, Claude Code or OpenCode. Check the launch permissions for each local agent before enabling it. Full access allows the CLI to change files and run commands. Turn it off to follow the CLI's own policy.

## Work in a project

- Choose the agent first in a new chat. For remote Codex and Kimi Code, browse directories on the selected machine or enter an absolute path there.
- Use the model picker or `/model`. Kimi models are grouped by provider. For local Kimi model discovery, the CLI must support `kimi provider list --json`.
- Hover over progress, agents or jobs for a preview. Choose **Details** for that item. Use `/ac-progress`, `/ac-agents` or `/ac-jobs` for separate lists and `/ac-native` for remote session tools. [Usage readings and protocol support](../../docs/session-protocols.md) depend on the selected agent.
- Choose permissions at the lower left of the composer in a new or existing chat. Codex offers read-only, workspace write or full access as allowed by the project. Kimi Code and Claude Code show their own approval modes. Your choice applies from the next turn and stays with this device, project and conversation.
- In supported Codex and remote Kimi Code sessions, hover over your message and choose **Rewind from here** (从这里撤回), or open `/ac-rollback`. Confirming permanently removes that turn and all later turns from the same conversation. Workspace files stay unchanged.
- Open a conversation to see cached history and available attachments. Offline entries can show previously cached content. A file that is missing from both the source and cache may appear as a path.
- Fork from a completed reply to retain the history through that turn. Use the sidebar action for the whole conversation. Some Kimi servers and local ACP sessions support only whole-conversation forks after a task ends.
- In a DSH conversation, type `@Agent` for automatic matching or name an agent such as `@Kimi Code`. Check the proposed device, project and task before approving. Agent suggestions require a lead conversation that can use the Agent Connect MCP. Receiving tasks requires no MCP setup.
- For Codex and compatible local clients, mention an agent in the first message to register the tool. Remote Codex needs server support for dynamic tools. Existing threads without a tool binding cannot dispatch.
- To lead from Kimi Code Web, use **Agent connections → Permissions** to verify and enable the host-wide MCP. The Kimi host must reach this Mac’s MCP on loopback port 47823. If verification fails, use DSH as the lead. Use the same settings to remove the service.

## Pair a phone

Open the phone section of Agent Connect settings and scan the code in the companion app. The QR code includes a secret and expires after five minutes. Both endpoints must support `ac2`. Pair older devices again after upgrading. Keep the Mac online and remove lost devices from the pairing list.

## More agents

Open **Agent connections → Local agents** to enable Qwen Code (`qwen --acp`), Hermes (`hermes-acp`) or OpenCode (`opencode acp`). Sign in with the CLI first. These agents start only when enabled.

In **Agent connections → Remote agents**, expand an agent to see its connection options. Under **Codex**, select the account that owns the device and choose **Pair device**. For **Kimi Code**, sign in to see your devices. For **WorkBuddy**, choose the PC assistant or cloud tasks before connecting. Choose the destination in the DSH composer.

| Service | Connection |
| --- | --- |
| WorkBuddy | Use an OAuth access token from an authorized WorkBuddy application. Choose the account's PC assistant or cloud tasks. The PC assistant continues one conversation. Renew expired tokens by reconnecting. |
| OpenCode Server | Server URL and optional password for the default `opencode` user |
| Qwen Code Serve | HTTP bridge URL and server token. Select a trusted workspace. |
| Hermes API Server | API URL and server key. The server must expose the sessions API. |
| OpenClaw Gateway | WebSocket URL and gateway token. Approve the device in the gateway if requested. |
| Microsoft AHP | WebSocket URL, optional bearer token and provider ID when the host offers multiple agents |

Use HTTPS or WSS for remote hosts. Plain HTTP and WS work only on loopback. Service connections support text chats. File transfer, models, approvals and session actions vary by protocol.

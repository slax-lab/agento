# Agento

**English** · [简体中文](README.zh-CN.md)

Use Codex, Kimi Code and other coding agents in DeepSeek Harness (DSH) on your Mac. Continue the same conversation from your phone with **Agent Connect**.

[Download the latest plugin](https://github.com/slax-lab/agento/releases/latest) · [Android](https://www.pgyer.com/agentconnect) · [iPhone and pairing](apps/mobile/README.md)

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

## Connect your first agent

Open **Settings → Agent Connect**. Select your agent under **Remote agents** to sign in, or enable a configured CLI under **Local Agents**. Start a conversation, choose an agent and select its project and model.

Choose permissions at the lower left of the composer in a new or existing chat. Codex offers read-only, workspace write or full access as allowed by the project. Kimi Code and Claude Code show their own approval modes. Your choice applies from the next turn and stays with this device, project and conversation.

In supported Codex and remote Kimi Code sessions, hover over your message and choose **Rewind from here** (从这里撤回), or open `/ac-rollback`. Confirming permanently removes that turn and all later turns from the same conversation. Workspace files stay unchanged.

To continue on your phone, open **Phone App** in the plugin settings. Scan the one-time code with Agent Connect and keep the Mac online. The Mac manages your agent accounts. No separate relay setup is required.

[Using the plugin](apps/dsh-plugin/README.md) · [Phone pairing](apps/mobile/README.md) · [Developer guide](docs/README.md) · [License](LICENSE)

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

# Agento

**English** · [简体中文](README.zh-CN.md)

Agento brings coding agents into DeepSeek Harness (DSH) on the Mac. Pick an agent, project and model in DSH, then follow the same conversation on your phone. The plugin and companion app ship as **Agent Connect**.

## Start a conversation

1. On a Mac running macOS 14 or later, open the DSH plugin manager and install [`dsh-agent-connect`](https://www.npmjs.com/package/dsh-agent-connect) by name. DSH can then check for updates.
2. Open Agent Connect settings. Connect a remote account or enable a local CLI that you have already configured. For a new conversation, choose the agent first. The project picker and model menu follow that choice.
3. To switch devices, open **Phone App** in the plugin settings and scan the one-time code with the companion app. Keep the Mac online. The phone sends requests through the Mac and needs no provider login.

For example, start a remote Codex review in DSH, read the diff on your Mac, then answer a follow-up question from your phone. In a DSH conversation, mention `@Kimi Code` to ask another agent to help. Review the destination and task before approving the handoff. Available commands, files, Git changes and branching depend on the selected agent.

[Plugin guide](apps/dsh-plugin/README.md) · [Mobile guide](apps/mobile/README.md) · [Relay guide](apps/relay/README.md)

## How it fits together

```text
Phone  ←→  Go relay  ←→  DSH plugin on Mac  ←→  local CLIs and remote agents
```

The Mac owns the agent connections and conversation cache. The phone keeps a recent view and receives incremental updates. The endpoints compress eligible payloads and encrypt conversation data before it crosses the relay. The relay manages pairing and routing. A paired phone can act through the Mac, so treat the QR code as a secret and revoke lost devices in DSH.

| Directory | Responsibility |
| --- | --- |
| [apps/dsh-plugin](apps/dsh-plugin/) | DSH UI, session management, local storage and macOS integration |
| [apps/mobile](apps/mobile/) | Expo Router app for iOS and Android |
| [apps/relay](apps/relay/) | Go service for host registration, pairing and WebSocket routing |
| [packages/core](packages/core/) | Agent adapters, conversation state, tool events and dispatch |
| [packages/transport](packages/transport/) | Desktop and phone protocol, encryption and incremental sync |
| [tests/integration](tests/integration/) | Checks that cross application or package boundaries |

## Develop

Use Node.js 22.13 or later, npm and Go 1.26. Install once at the repository root. npm links the TypeScript workspaces from one lockfile. The Go service has its own module.

```sh
git clone https://github.com/slax-lab/agento
cd agento
npm ci
npm run lint
npm run typecheck
npm test
npm run relay:test
npm run relay:smoke
```

- `npm start` starts Metro for the phone. Run EAS commands from `apps/mobile`.
- `npm test -w @agento/core` runs the core tests in isolation.
- `npm run package:dsh` builds a universal macOS plugin under `apps/dsh-plugin/release/`. Building requires Xcode and Node headers. Installing a published plugin requires neither.
- `npm run release:dsh` verifies the package and runs a publishing dry run.

See the [developer guide](docs/README.md) for workspace boundaries, tests and release instructions. Agento is released under the [MIT license](LICENSE). Product logos belong to their respective owners.

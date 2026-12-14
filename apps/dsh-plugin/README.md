# Agent Connect for DeepSeek Harness

**English** · [简体中文](README.zh-CN.md)

Use the DSH sidebar and composer to work with local and remote coding agents on macOS. This plugin is the Mac component of [Agento](https://github.com/slax-lab/agento).

## Install and connect

Install `dsh-agent-connect` by name in the DSH plugin manager to receive updates. A downloaded archive also works, but must be replaced manually. The package includes a universal library for Apple Silicon and Intel Macs running macOS 14 or later. Codex hardware pairing requires a Secure Enclave.

Open Agent Connect settings. Add a remote device or enable a configured local CLI such as Codex, Kimi Code, Claude Code or OpenCode. Check the launch permissions for each local agent before enabling it. Full access allows the CLI to change files and run commands. Turn it off to follow the CLI's own policy.

## Work in a project

- Choose the agent first in a new chat. For remote Codex and Kimi Code, browse directories on the selected machine or enter an absolute path there.
- Use the model picker or `/model`. Kimi models are grouped by provider. For local Kimi model discovery, the CLI must support `kimi provider list --json`.
- Open a conversation to see cached history and available attachments. Offline entries can show previously cached content. A file that is missing from both the source and cache may appear as a path.
- Fork from a completed reply to retain the history through that turn. Use the sidebar action for the whole conversation. Some Kimi servers and local ACP sessions support only whole-conversation forks after a task ends.
- In a DSH conversation, type `@Agent` for automatic matching or name an agent such as `@Kimi Code`. Check the proposed device, project and task before approving. Remote Codex collaboration tools are experimental and require server support.

## Pair a phone

Open the phone section of Agent Connect settings and scan the code in the companion app. The QR code includes a secret and expires after five minutes. Both endpoints must support `ac2`. Pair older devices again after upgrading. Keep the Mac online and remove lost devices from the pairing list.

## Build from source

From the Agento repository root, run `npm ci`, then `npm run package:dsh` on a Mac with Xcode and Node headers. The private workspace manifest describes development dependencies. The build copies `manifest.json` into the archive as `package.json` and verifies the DSH bundle, client, runtime and native library.

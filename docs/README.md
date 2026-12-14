# Developing Agento

**English** · [简体中文](README.zh-CN.md) · [Project overview](../README.md)

## Choose where to work

| If you are changing… | Start here | Check with |
| --- | --- | --- |
| A device adapter, conversation history or handoff | [Core](../packages/core/) | `npm test -w @agento/core` |
| Pairing messages, encryption or history patches | [Transport](../packages/transport/) | `npm test -w @agento/transport` and `npm run relay:smoke` |
| The sidebar, model selector or session bindings | [DSH plugin](../apps/dsh-plugin/) | `npm test -w @agento/dsh-plugin` and `npm run package:dsh` |
| A phone screen or draft | [Mobile](../apps/mobile/) | `npm test -w @agento/mobile` and `npm start` |
| WebSocket routing or registration | [Relay](../apps/relay/) | `npm run relay:test` and `npm run relay:smoke` |

Run these commands at the repository root after `npm ci`. `npm test` also runs the [integration suite](../tests/integration/). Use `npm run lint` and `npm run typecheck` before committing.

## Dependency boundaries

Both apps import `@agento/core` and `@agento/transport` by module name. Transport can use core. Core receives host services through its adapters. Neither package imports application source. The Go service builds independently and communicates with the clients over the wire.

Keep Expo screens under `apps/mobile/src/app`. Run Expo dependency and EAS commands from `apps/mobile`, and commit the root lockfile when dependencies change. See [Expo's workspace guide](https://docs.expo.dev/guides/monorepos/).

## Further reading

- [Build and publish the DSH plugin](dsh-release.md)
- [Plugin release history](releases/) and [brand asset credits](brand-assets.md)
- [Chinese engineering notes](README.zh-CN.md#工程记录) cover protocol investigations, dispatch and relay operations. They record behavior observed at specific versions.

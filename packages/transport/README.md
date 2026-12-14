# @agento/transport

**English** · [简体中文](README.zh-CN.md) · [Agento](../../README.md)

This private TypeScript package implements both ends of the phone connection. [RelayHost](src/host.ts) manages pairing on the Mac. [RelayMobile](src/mobile.ts) maintains the phone's view. [Sync](src/sync.ts) applies incremental updates and [sealed channels](src/sealed.ts) protect payloads with the `ac2` protocol.

The library depends on `@agento/core`. The apps supply storage, sockets and platform services. Run `npm test -w @agento/transport` for protocol tests and `npm run relay:smoke` to exercise both endpoints through the Go relay.

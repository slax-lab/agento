# Agento relay

**English** · [简体中文](README.zh-CN.md) · [Agento](../../README.md)

The Go service registers Mac hosts, redeems one-time pairing tickets and routes WebSocket messages between paired endpoints. It stores pairing state. The [transport library](../../packages/transport/) on the Mac and phone handles conversation encryption. The relay still sees routing identifiers, traffic sizes and connection timing.

## Local checks

Run these commands from the repository root with Go 1.26 and npm dependencies installed.

```sh
npm run relay:test
npm run relay:smoke
npm run relay:dev
```

The smoke test starts a temporary service and two test clients, then exercises pairing, incremental history, attachments, approvals, revocation and reconnects. The development server listens on loopback port 8787 by default. It saves the local registration key in the ignored `build/relay-dev.private.json`. The shipping clients use a fixed production endpoint.

## Operate a relay

Build with `npm run relay:build` or use this directory as the [Docker build context](Dockerfile). Set `RELAY_REGISTRATION_KEY` to a private random value of at least 32 characters. Keep it on the server. Use `RELAY_STATE_FILE` for persistent pairing data and back up the file before changing deployments. Automatic host registration is opt-in with `RELAY_AUTO_REGISTER=1`. See the [deployment templates](deploy/).

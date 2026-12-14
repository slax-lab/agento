# Agent Connect mobile

**English** · [简体中文](README.zh-CN.md) · [Agento](../../README.md)

The iOS and Android app lets you follow an agent's progress, send attachments, answer questions and approve requests from your phone. The paired Mac runs the agent connections. Keep DSH and the plugin running while using the app.

## Run a development build

Install dependencies with `npm ci` at the repository root. Then run one of the following commands there.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the Metro development server |
| `npm run ios` or `npm run android` | Build and launch on the selected platform |
| `npm test -w @agento/mobile` | Check drafts, presentation and conversation updates |

Open **Phone App** in the Mac plugin settings and scan the QR code with this app. The code pairs the phone to the Mac. Local development of the Go relay uses a separate smoke test.

## Code and builds

[Routes](src/app/) use Expo Router. [Screens and controls](src/mobile/) subscribe to the [phone connection](src/relay/) for updates. The [transport package](../../packages/transport/) implements the wire protocol. Agent account credentials remain on the Mac.

Run EAS CLI commands inside `apps/mobile`, next to `app.json` and `eas.json`. The repository root owns `.easignore` and the lockfile. Keep the existing Expo project, application identifiers and URL scheme when building upgrades. See [Expo's monorepo build guide](https://docs.expo.dev/build-reference/build-with-monorepos/).

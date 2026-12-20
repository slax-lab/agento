Agento is an npm workspaces monorepo with a Go relay. Run `npm ci`, `npm run lint`, `npm run typecheck` and `npm test` from the repository root. For relay changes also run `npm run relay:test` and `npm run relay:smoke`. Keep shared code in `packages/core` and `packages/transport` independent of applications. The DSH distribution manifest is `apps/dsh-plugin/manifest.json`. Build it with `npm run package:dsh` from the root.

## DSH plugin releases

When the project owner requests a DSH plugin fix or feature, include publication in the task unless they ask to hold it. After verification passes, follow [the release guide](docs/dsh-release.md) without waiting for a separate release request. Push the tested commit and version tag, publish the same archive to GitHub Releases and npm, and verify the latest version and archive on npm and npmmirror. Test the upgrade in an isolated DSH profile. Report any channel still pending and the reason.

## Mobile app

The Expo instructions below apply to `apps/mobile`. Run Expo and EAS commands there. Paths in the mobile instructions are relative to that workspace. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Local mobile builds

Build only on the current Mac. Never start a cloud build or run iOS and Android in parallel. From the root use `npm run mobile:local -- all -- <delivery-command> {platform} {artifact}` or select just one platform. The command runs from apps/mobile, consumes the temporary artifact and must finish before cleanup. Use only an authorized delivery destination. The wrapper uses EAS CLI with `--local`, a user-wide lock, and separate temporary cache and output directories. Do not install simulator runtimes for physical-device builds. After each build check for new stray caches, archives or simulator resources and remove only those created for this build. Keep pre-existing developer data and signing credentials.

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

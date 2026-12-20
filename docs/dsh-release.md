# Releasing Agent Connect for DSH

**English** · [简体中文](dsh-release.zh-CN.md)

Use a Mac with Xcode, Node.js 22.13 or later, matching Node headers, npm and the GitHub CLI. Run all commands from the root of `slax-lab/agento`.

## Prepare

1. Set a **new** stable version in [the distribution manifest](../apps/dsh-plugin/manifest.json). Check `engines.dsh` and add `docs/releases/X.Y.Z.md` with English first and Simplified Chinese below. Refresh the client table with `npm run --silent capabilities >docs/client-capabilities.md` and check host requirements against any changed adapters.
2. Run `npm ci`, `npm run lint`, `npm run typecheck`, `npm test` and `npm run release:dsh`. The last command builds the archive, verifies both architectures and runs an npm dry run.
3. Inspect the archive under `apps/dsh-plugin/release/`. The build bundles the workspace code, includes the two user guides and uses the distribution manifest as the published package.json. Never publish a workspace directory directly.
4. Commit the changes and push the commit and matching `vX.Y.Z` tag to `origin`. Publication requires a clean checkout at that exact tag.

## Publish and verify

Authenticate `gh` for the repository and npm for `dsh-agent-connect`. The repository is private and the npm package is public. Review the files and release notes with that distinction in mind.

- `npm run release:dsh -- --github-only` creates a GitHub release with the archive and SHA256SUMS.
- `npm run release:dsh -- --publish` creates or reuses that release, publishes the exact archive to npm and verifies the mirror. A retry downloads the original release asset and checks its digest. A conflicting npm version stops the release.
- `npm run release:dsh -- --warm` rechecks the mirror after npm has made the new version available. Verify the package listing, the latest tag and the downloaded archive.

In a separate DSH profile, install the previous plugin by name, check for updates and upgrade. Confirm that the components start and that the model picker works in new and existing conversations.

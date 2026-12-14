# @agento/core

**English** · [简体中文](README.zh-CN.md) · [Agento](../../README.md)

This private TypeScript package translates agent-specific events into conversations, capabilities and tasks. [AgentHub](src/hub.ts) brings device and session lists together. The [conversation pool](src/conversation-pool.ts) manages subscriptions, while the [dispatch journal](src/dispatch-journal.ts) tracks handoffs across reconnects.

Import individual modules such as `@agento/core/agent`. Some adapters use Node APIs. Mobile code should import portable helpers and use type-only imports for adapter types. Keep DSH services, React views, storage and application metadata outside this package. Run `npm test -w @agento/core` from the root.

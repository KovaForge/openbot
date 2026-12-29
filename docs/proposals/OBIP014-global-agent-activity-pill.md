# OBIP014: Global agent activity status pill with active feed

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (new UI + optional Team API capability) |
| Author | KovaForge |
| Date | 2026-12-29 |
| Sources | Fork commit `03f6003368`; `packages/ui/src/features/sidebar/SidebarActivityStatus.tsx`, `src/backend/channel-store.ts` |

## Summary

Adds a compact, event-driven activity status pill pinned to the bottom of the sidebar across Desktop (expanded, collapsed rail, and narrow 390px layouts) and Web so users can see at a glance whether any agent is currently working and jump directly to that conversation.

## Scope and behavior

- Displays **All caught up** immediately when zero agents are active.
- Shows `Agent · Location` directly when one agent is working (for example a direct chat, side thread, or channel).
- Rotates cleanly every 3.8 seconds with a `current/total` indicator when multiple agents are active, pausing on hover, focus, open popover, hidden tab, or `prefers-reduced-motion`.
- Clicking opens a compact popover listing every active agent and location to jump directly to that chat, side thread, or channel.
- Strictly event-driven with zero polling and zero extra IPC/HTTP calls: reuses `createAgentActivity()` and adds optional V10 capability `channel-working-agents-v1` piggybacking `workingAgentIds` onto `ChannelStore`'s existing `TASK_COUNTS_SQL` query (preserving hidden-agent SQL filtering).
- Translated across all 18 locales.

## Key files and tests

- `packages/contracts/src/ipc-chat-channels.ts`
- `packages/contracts/src/team-protocol/channel-working-agents-v1.ts`
- `packages/contracts/src/team-protocol/current.ts`
- `packages/contracts/src/team-protocol/side-routes.ts`
- `src/backend/channel-store.ts`
- `src/main/team-api-server.ts`
- `src/main/team-webrtc-host-peer.ts`
- `packages/ui/src/features/sidebar/sidebar-activity-status.ts`
- `packages/ui/src/features/sidebar/SidebarActivityStatus.tsx`
- `packages/ui/src/features/sidebar/sidebar-activity-status.css`
- `src/renderer/src/features/sidebar/sidebar-activity-status.test.tsx`
- `src/backend/channel-working-agents.test.ts`

## Upstream PR readiness

**Issue first.** Strong, self-contained candidate with zero polling and full 18-locale coverage, but it adds a new sidebar UI widget and an optional Team API capability (`channel-working-agents-v1`), which requires an `approved` issue under `CONTRIBUTING.md`.

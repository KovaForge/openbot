# OBIP018: Manage channel routines from direct chats

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (new agent tool scope across direct chat and channels) |
| Author | KovaForge |
| Date | 2026-12-26 |
| Sources | Fork commit `69fa5496ae`; `src/backend/channel-tools.ts`, `src/backend/agent/openbot-tool-router.ts`, `src/backend/dm-channel-routines.test.ts` |

## Summary

Allows an agent in a direct chat to list, create, update, and delete a channel's routines on a user's request by passing an explicit `channelId`, instead of requiring the user to switch into that channel first.

## Scope and behavior

- Extends `channel_list_routines`, `channel_create_routine`, `channel_update_routine`, and `channel_delete_routine` so they can be called from direct chats when `channelId` is explicitly supplied on a person's request.
- Keeps existing channel access checks and routine-safety rules enforced before reading or mutating any channel routine.
- Updates tool guidance and developer instructions so agents know when `channelId` is required.

## Key files and tests

- `src/backend/channel-tools.ts`
- `src/backend/channel-service.ts`
- `src/backend/channel-management.ts`
- `src/backend/agent/openbot-tool-router.ts`
- `src/backend/agent/tool-guidance.ts`
- `src/backend/agent-service.ts`
- `src/backend/dm-channel-routines.test.ts`

## Upstream PR readiness

**Issue first.** Clean, small backend capability with comprehensive tests (`dm-channel-routines.test.ts`), but widens agent tool reach across direct chat and channel boundaries, which requires an `approved` issue under `CONTRIBUTING.md`.

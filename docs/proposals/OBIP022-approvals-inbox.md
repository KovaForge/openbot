# OBIP022: Top-level Approvals inbox page, rail badge, and approval_items tool

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group C: Already open upstream PRs |
| Upstream PR | Already open: [openbot-hub/openbot#44453](https://github.com/openbot-hub/openbot/pull/44453) |
| Author | KovaForge |
| Date | 2026-12-29 |
| Sources | Branch `KovaForge:feat/approvals-inbox-upstream`; fork commits `e2529cc277`, `2c6a1c57e3`, `9a2efd723f` |

## Summary

Adds a top-level **Approvals** inbox page pinned in the sidebar rail across Desktop and Web with a live numeric pending badge (`99+` cap), aggregating live interactive decision cards from every agent and channel alongside persistent approval cards created by agents and routines via `openbot.approval_items`.

## Scope and behavior

- Adds V10 capability `approvals-inbox-v1`, zero-payload member-scoped `approvals-inbox-changed` event, and atomic `0o600` store (`openbot-approvals-inbox-v1.json`, 200-item / 100-resolved cap, no-op `dedupeKey` upsert skip).
- Adds `openbot.approval_items` tool (`create`, `list`, `resolve`, `dismiss` with turn-derived `targetMemberId` and strict `http:`/`https:` URL validation).
- Surfaces untruncated live attention (`listApprovalsLiveAttention`, up to 64 per category, respecting hidden-agent and private-thread visibility) directly from complete `runtime-snapshot` payloads with zero extra IPC/HTTP round-trips.
- Includes `Pending`, `Approvals`, `Decisions`, and `Resolved` filters, inline Approve/Decline/Mark done actions, Open chat jump links, secondary-window suppression, and translations across all 18 locales.

## Key files and tests

- `packages/contracts/src/ipc-approvals-inbox.ts`
- `packages/contracts/src/team-protocol/approvals-inbox-v1.ts`
- `src/backend/approvals/service.ts`
- `src/backend/approvals/service.test.ts`
- `src/backend/agent/approval-items-tools.ts`
- `src/main/team-api/route-approvals-inbox.ts`
- `src/main/team-api/route-approvals-inbox.test.ts`
- `packages/ui/src/features/approvals/ApprovalsPanel.tsx`
- `src/renderer/src/features/approvals/`
- `packages/i18n/src/messages/*/approvals.ts`

## Upstream PR readiness

**Already open as [openbot-hub/openbot#44453](https://github.com/openbot-hub/openbot/pull/44453).** No new PR needed.

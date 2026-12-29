# OBIP009: Hide empty sidebar categories from non-admin members

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (server-side privacy fix, no issue required under `CONTRIBUTING.md`) |
| Author | KovaForge |
| Date | 2026-12-28 |
| Sources | Fork commit `8fc0ac7ca7`; `src/main/team-api/member-sidebar.ts`, `src/backend/sidebar-layout-store.ts`, `scripts/member-sidebar-e2e.ts` |

## Summary

Non-admin members received sidebar category names and IDs even when every chat inside a category was hidden from them, leaking internal folder structure and cluttering their sidebar with empty groups. Filtering now runs on the server before any layout leaves the host.

## Scope and behavior

- Non-admin members receive a sidebar category only when it contains at least one visible agent or channel (directly or nested beneath it), or when that member created the category and it holds no hidden chat.
- Creator IDs are stored in an optional `creators` map in `sidebar-layout.json` version 2 and never leave the host.
- Server-side filtering applies uniformly across folder reads, folder and legacy action replies, legacy layout reads, profile save/duplicate replies, `sidebar-layout.v1` sync, `sidebar-folders-changed` and `sidebar-layout-changed` events, and watch relay snapshots.
- Access changes, hidden-agent changes, and channel membership or archive changes automatically resend the filtered layout.
- Member layout mutations (`move`, `nest`, `assign`, `move-agent`, `delete`) are validated and translated against the full server layout so hidden categories and hidden chats stay intact.

## Key files and tests

- `src/main/team-api/member-sidebar.ts`
- `src/backend/sidebar-layout-store.ts`
- `src/main/team-api-server.ts`
- `src/main/team-api/route-sidebar-folders.ts`
- `src/main/team-api/route-agents.ts`
- `src/main/team-api/sync-collections.ts`
- `src/main/watch-relay-commands.ts`
- `scripts/member-sidebar-e2e.ts`

## Upstream PR readiness

**Direct PR.** Self-contained server-side privacy bug fix that automatically works across desktop, web, mobile, and watch clients without requiring mobile or protocol changes.

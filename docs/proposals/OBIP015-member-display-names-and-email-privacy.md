# OBIP015: Member server display names and email sender privacy

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (new member-name feature + Team API/audit log; drop `openbot-cli` piece for upstream) |
| Author | KovaForge |
| Date | 2026-12-28 |
| Sources | Fork commit `906c5974ce`; `src/main/team-api/route-member-display-name.ts`, `src/main/team-api/member-display-name.test.ts` |

## Summary

Members without an account display name previously appeared in chats, pins, previews, and Board cards with their full sign-in email address. This change introduces one shared display-name resolver that hides raw emails everywhere in chat while letting owners and admins set a server-specific display name for any non-owner member.

## Scope and behavior

- Shared `memberDisplayName` helper picks: (1) admin-set `serverDisplayName`, (2) account display name, (3) a readable name derived from the local part before `@` (dropping a leading `op_` prefix, replacing separators with spaces, capitalizing words), or (4) `"Team member"`.
- Stores optional `serverDisplayName` alongside the account name in `openbot-team-server-v2.json` so account sync never overwrites it and older builds still open the file.
- Owners and admins can set, change, or clear a non-owner member's server name in Server settings > Members (validated with `validateProfileName` and logged as `member-renamed` in the server audit log).
- Existing messages, search results, references, pins, channel previews, Board cards, presence, sync logs, and agent prompts resolve the current name by member ID on read without rewriting stored messages.
- Returns the effective name in the existing `name` field so stock mobile clients pick it up automatically, while keeping email addresses visible in owner/admin member management screens.
- Also adds `openbot-cli member list` and `openbot-cli member set-name` behind the fork's CLI settings switch (omit this CLI addition if upstreaming).

## Key files and tests

- `packages/contracts/src/ipc-member-name.ts`
- `packages/contracts/src/team-protocol/member-display-name-v1.ts`
- `src/main/team-api/route-member-display-name.ts`
- `src/main/team-api/member-display-name.test.ts`
- `src/main/team-store.ts`
- `src/renderer/src/features/servers/ServerMembersSection.tsx`
- `packages/ui/src/features/settings/SettingsProfileTab.tsx`

## Upstream PR readiness

**Issue first.** High privacy and UX value and already mobile-compatible through the existing `name` field, but adds a new Team API capability (`member-display-name-v1`), admin UI, and audit event, so `CONTRIBUTING.md` requires an `approved` issue first.

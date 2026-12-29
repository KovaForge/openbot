# OBIP005 | One Team chart across desktops

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates (wait on existing issue [#27047](https://github.com/openbot-hub/openbot/issues/27047)) |
| Upstream PR | Issue first (wait for `approved` on `#27047`; upstream will likely want web and mobile parity) |
| Author | KovaForge |
| Date | 2026-12-12 (updated 2026-12-29) |
| Sources | Fork commits `12dfa00378`, `f46ac8b85c`, `ecdcc19ce`, `98d07e639`, `5e1f512c9`, `75b92bc4e6`, `f272c06681`, `1e941c3ecd` |

## Decision

Two desktops that connect to the same server should agree on who reports to whom. A local setting
would let those charts drift apart. Keep the links on the server. Each desktop can still choose
Chart or List. The chart uses the current agent names and titles. See
`src/renderer/src/features/team/TeamPage.tsx:24-58` and `packages/ui/src/features/team/TeamChart.tsx:23-36`.

## Access and editing

- Offer the optional fork capability `agent-reporting` on V10. Keep the list on older hosts.
  See `packages/contracts/src/team-protocol/current.ts:1049` and `src/main/remote-server-manager.ts:1039-1048`.
- A member can read the visible chart. Only the owner or an admin can save. Check the role before
  reading the save body. A reporting line gives no authority. See
  `src/main/team-api/route-agent-reporting.ts:18-41` and `src/backend/agent-service.ts:2793-2811`.
- Keep a top seat, a link to a manager and an unplaced agent distinct. Reject invalid batches.
  Compare the proposed changes with the chart that the caller can see. A stale edit returns that
  chart so the editor can show the conflict. See `packages/contracts/src/ipc-agent-reporting.ts:4-28,65-86`
  and `src/backend/agent/reporting-lines.ts:59-108`.
- Save the batch together. Keep links out of agent summaries and ordinary profile edits.
  See `src/backend/agent-store.ts:307-316,1659-1695`. Refresh on page open, focus, reconnect and
  server change. Use the chart returned by a save. See `src/renderer/src/features/team/team-reporting.ts:37-110`.

## Accepted limits

**Demotion can take effect later for account sessions.** The server can keep the previous role until
the next directory sync closes the session. Local membership changes take effect on the next request.
See `src/main/team-store.ts:897-912` and `scripts/agent-reporting-api-e2e.ts:679-703`.

**Restore can reconnect both sides of a link.** When a manager disappears, direct reports show as
Unplaced. The server keeps their links. Restoring the same ID with its saved placement reconnects
the agent to its former manager and brings back reports that still point to that ID. A replacement
with the same name gets a new ID. See `src/backend/agent-store.ts:386,426,1088-1099,1602-1621`
and `src/backend/agent/reporting-lines.ts:28-33`.

## Shipped Team page and chart extensions

This OBIP groups the full Team page family shipped in the fork:

1. **Team page in the sidebar (`12dfa00378`, `f46ac8b85c`):** Pinned above Usage and in global search. Shows every agent's model, provider account, effort, per-window quota, live state, return/next-turn model, and admin-visible backup models with quota (`packages/ui/src/features/team/`, `src/renderer/src/features/team/TeamPage.tsx`).
2. **One Team chart across desktops (`ecdcc19ce`, `98d07e639`, `5e1f512c9`):** Shared host-stored reporting links over V10 capability `agent-reporting`, with owner/admin editing and conflict detection.
3. **Horizontal row layout and list controls (`75b92bc4e6`, `f272c06681`):** Managers arranged above direct reports with reporting arrows, branch folding, narrow-pane indented fallback, and List view sort/column controls.
4. **Dotted-line reporting connections (`1e941c3ecd`):** Optional `style: "dotted"` on `AgentPlacement` (`kind: "under"`), stored as `reportsToStyle: "dotted"` with zero migration. Solid reports sort ahead of dotted reports, dashed connectors and cards show `Dotted line to <Name>`, and loop detection covers mixed links.

## Upstream PR readiness

**Wait on existing upstream issue [#27047](https://github.com/openbot-hub/openbot/issues/27047).** `#27047` is open (`tier: B`, not yet `approved`), while the earlier org-chart issue `#16679` was closed as a duplicate of `#4996` and `#19014`. Wait for maintainer approval before opening a PR; upstream will likely expect web client and mobile app parity alongside desktop.

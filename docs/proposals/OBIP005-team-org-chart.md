# OBIP005 | One Team chart across desktops

| Field | Value |
| --- | --- |
| Status | Accepted scope, implementation in review |
| Author | KovaForge |
| Date | 2026-12-12 |
| Sources | Fork base `b3a4050370`, storage `ecdcc19ce`, joined server `98d07e639`, desktop `5e1f512c9` |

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

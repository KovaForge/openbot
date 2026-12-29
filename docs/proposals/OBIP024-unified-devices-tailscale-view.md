# OBIP024: Unified Devices page with merged Tailscale peers

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group D: Fork-only product features (keep in fork) |
| Upstream PR | Keep in fork (depends on local `tailscale status --json`; non-Tailscale policies live in [OBIP017](OBIP017-channel-computer-handoff-and-sharing-policies.md)) |
| Author | KovaForge |
| Date | 2026-12-29 |
| Sources | Fork commits `770391db73`, `b0205bae24`, `dc89625fe7`, `6c154722c2`, `e4320577f7`; `src/main/team-computers-service.ts`, `src/main/tailscale-status.ts`, `packages/ui/src/features/computers/ComputersPanel.tsx` |

## Summary

Adds a one-click **Devices** (formerly **Computers**) page in the desktop and web sidebar rail that shows shared computers, the host server itself, and Tailscale network peers merged into a single filterable card grid with owner-scoped network privacy.

## Scope and behavior

### 24.1 Read-only Computers page and offline persistence (`770391db73`)

- Adds V10 capability `team-computers-v1` and a sidebar page on Desktop and Web.
- Persists recently seen shared computers in a bounded seen-computer store (`src/main/client-computer-seen-store.ts`) so disconnected machines remain listed as offline across server restarts without storing home paths or making them reachable.
- Merges a client running on the server host into a single server card via a non-persisted SHA-256 hash of the OS machine ID (`isServerMachine: true` only).
- Enforces visibility on the server: owners see all shared computers and Tailscale peers; members and non-owner admins see only their own shared computers and never network peers, `home`, `shell`, or other members' `computerUse` flags.

### 24.2 Unified Devices grid and Tailscale peer deduplication (`b0205bae24`, `dc89625fe7`, `6c154722c2`, `e4320577f7`)

- Queries local `tailscale status --json` (cached and omitted cleanly when Tailscale is unavailable) and merges matching peers directly onto server and shared-computer cards by Tailscale IP, normalized OS `hostName` + platform, or normalized display name + platform (prioritizing server-observed `remoteAddress` first under the 8-IP cap).
- Replaces split sections with a single **Devices** grid and live-count filter pills (**All**, **Shared with agents**, **Network only**), monospace Tailscale addresses (owner-only), per-card **Shared with agents** status, and a collapsed-by-default **Keep working on my request** drawer containing the **All agents** master switch and inline rollback on save errors.

## Key files and tests

- `packages/contracts/src/ipc-computers.ts`
- `packages/contracts/src/team-protocol/team-computers-v1.ts`
- `src/main/tailscale-status.ts`
- `src/main/team-computers-service.ts`
- `src/main/client-computer-seen-store.ts`
- `src/main/machine-identity.ts`
- `packages/ui/src/features/computers/ComputersPanel.tsx`
- `src/main/team-computers.test.ts`
- `src/renderer/src/features/computers/ComputersPage.test.tsx`

## Upstream PR readiness

**Keep in fork.** Core UI value depends on Tailscale CLI discovery, which upstream avoids baking into first-class pages. The reusable server-side sharing and wake-continuation policies are separated into [OBIP017](OBIP017-channel-computer-handoff-and-sharing-policies.md) for independent upstream proposals.

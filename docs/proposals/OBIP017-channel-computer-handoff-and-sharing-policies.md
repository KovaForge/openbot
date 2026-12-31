# OBIP017: Private channel computer handoffs and shared-computer policies

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (2 separate issues: 17.1 private handoff + persistence; 17.2 sharing/wake policies decoupled from Tailscale UI) |
| Author | KovaForge |
| Date | 2026-12-28 |
| Sources | Fork commits `1010307eac`, `3bdf85df51`, `4ea1bdb6be`, `93e900c6ee`, `0a725b8125`; `src/backend/agent/channel-computer-handoff.ts`, `src/backend/agent/computer-requester-origin.ts`, `src/main/client-computer-policy-store.ts` |

## Summary

Extends OpenBot's shared-computer (`user_computer`) system so requests made in channels can continue safely in a private direct thread without exposing personal files to channel peers, offline requests survive restarts for 7 days, and computer owners can opt in to owner sharing and post-wake continuation with strict provenance verification.

## Scope and behavior

### 17.1 Private direct-chat handoff for channel computer requests + 7-day persistence

- Since 2026-12-31 the requester's own computer runs in the channel task when that requester allows it (Keep working on my request). `IN_CHANNEL` still refuses other members, mixed requesters, and agent work. An offline computer resumes the work in the same channel. The private thread below is the second choice on the card.
- A `user_computer` call alone never moves a request. When a single person's channel request calls it for an agent they can chat with, OpenBot shows an approval card in the channel that only that person can answer. It names no computer, path, or command. A task shows one card at a time and does not ask again after a decline; an unanswered card moves nothing.
- After the requester approves, OpenBot checks their chat access again and continues the original request in a private side thread (`private_member_id`, migration `0096-private-agent-threads.ts`) visible only to that requester.
- Non-user deliveries, scripts, reminders, routines, messaging turns, multi-member work, and outside-board authors never trigger a handoff.
- The channel shows only one short line with a link only the requester can open, plus a detail-free completion/failure note later; computer names, paths, output, and files never enter the channel.
- Private threads, attachments, storage usage, waits, pins, approvals, runtime snapshots, Watch commands, and notifications are strictly scoped to the owner.
- Persists waiting and started offline handoffs in `openbot-channel-computer-handoffs-v1.json` (mode `0o600`, atomic writes) across restarts for up to 7 days, re-checking chat access when the computer reconnects, executing in FIFO order once only, and posting expiry notices in both thread and channel after 7 days.

### 17.2 Opt-in owner sharing and keep-working-after-wakes policies

- **Opt-in share with server owner (`shareWithOwner`, default off):** Stored per computer in `openbot-computer-sharing-v1.json` (capability `team-computer-sharing-policy-v1`). Only the computer's owner can toggle it or view its recent activity log (requester, agent, action kind, mode, timestamp; no command text or output). When on, the computer appears in the server owner's direct chats (never admins or other members); `ask` mode still prompts on the computer's own screen; turning it off cancels in-flight owner calls immediately.
- **Opt-in keep working after wakes (`continueAgentIds`, default off + All agents toggle):** Fail-closed provenance resolver (`computer-requester-origin.ts`) allows explicitly listed agents to keep using the requester's computer after teammate replies, wait wakes (refusing external webhooks), `test_routine` wakes tied to a single direct requester, and self-started background job wakes, including inside private handoff threads. Removing an agent cancels in-flight continued calls immediately.

## Key files and tests

- `src/backend/migrations/0096-private-agent-threads.ts`
- `src/backend/agent/channel-computer-handoff.ts`
- `src/backend/agent/channel-computer-handoff.test.ts`
- `src/backend/agent/computer-handoff-card.ts`
- `src/backend/agent/channel-computer-consent.test.ts`
- `src/backend/agent-threads/private-thread-visibility.ts`
- `src/backend/agent/computer-requester-origin.ts`
- `src/backend/agent/computer-requester-origin.test.ts`
- `src/main/client-computer-policy-store.ts`
- `scripts/client-computer-e2e.ts`
- `src/main/team-computers.test.ts`

## Upstream PR readiness

**Issue first (2 separate feature requests).**
- **17.1** adds a database migration (`private_member_id`) and a new privacy boundary across threads, snapshots, and push relays.
- **17.2** introduces new host-side security/provenance policies and Team API routes; for upstream, propose the policy toggles inside existing computer-sharing settings rather than coupling them to the fork's Tailscale Devices page ([OBIP024](OBIP024-unified-devices-tailscale-view.md)).

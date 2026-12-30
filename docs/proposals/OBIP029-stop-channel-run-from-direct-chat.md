# OBIP029: Stop a stuck channel run from direct chat

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (widens direct-chat agent tool reach to pause a channel run) |
| Author | KovaForge |
| Date | 2026-12-30 |
| Sources | `src/backend/channel-tools.ts`, `src/backend/channel-service.ts`, `src/backend/agent/openbot-tool-router.ts`, `src/backend/agent/tool-guidance.ts`, `src/backend/agent/developer-instructions.ts`, `src/backend/dm-channel-stop.test.ts` |

## Summary

Previously, `channel_cancel` only worked inside the channel for an earlier run owned by the same
agent, and `interrupt_agent` refused channel runs. When a channel run stalled, a person could not
ask an agent in a direct chat to pause that run without switching into the channel controls.

This change adds `openbot.channel_stop` so a person's direct message to a channel member agent can
pause an active run in that channel by reusing the Stop button command (`type: "stop"` in
`ChannelService`), leaving **Continue** working and posting a system note naming both the agent and
the person.

## Scope and behavior

- **Direct-chat stop tool (`src/backend/channel-tools.ts`, `src/backend/agent/openbot-tool-router.ts`):**
  - Adds `channel_stop` taking strict `{ channelId, taskId? }` arguments while keeping existing
    `channel_cancel` and `interrupt_agent` contracts unchanged.
  - Routes `channel_stop` from direct chat only after verifying `#requestedDirectlyByPerson` (which
    enforces `#requestedByPerson` plus rejects external chats, hidden trigger deliveries via
    `isHiddenTriggerDelivery` covering welcome messages, reminders, and late browser takeovers,
    script deliveries, workflow run reports, channel/task deliveries, and multi-sender turns).
  - Refuses routine runs, agent-started turns (including relayed approvals), and in-channel calls.
  - Uses the person's own direct message as the authority, with no special "2IC" setting.
- **Channel stop and active-run discovery (`src/backend/channel-service.ts`):**
  - Adds `stopChannelRunFromDirectChat`, verifying that the target channel exists and is not
    archived, the calling agent is a member of the channel, and the requesting person has channel
    and `"chat"`-level access to the calling agent before returning any run list or stopping work.
  - When `taskId` is omitted or unknown, stops nothing and returns up to 10 active stoppable runs
    (`taskId`, `owner`, `state`, and `firstLine`), omitting any run whose branch includes a hidden
    or inaccessible owner.
  - When `taskId` matches an existing task, verifies `"chat"`-level access to all owners in the
    stopped task branch and verifies the run has active (`queued`, `running`, or `waiting`) work
    (refusing `completed`, `cancelled`, or already-stopped runs).
  - Reuses `ChannelService.apply` with `type: "stop"` so the run and its active descendants pause
    with `error.backend.channelTaskStopped` (not cancelled), active turns are interrupted,
    self-started work is stopped, and **Continue** (`type: "resume"`) works afterwards.
  - Atomically records a system note (`CHANNEL_CHANGE_ITEM_TYPE`, `source: "system"`,
    `status.agent.channelTaskStopped`) in the target channel naming both the agent and the person.
- **Guidance and translations:**
  - Updates `src/backend/agent/tool-guidance.ts`, `src/backend/agent/developer-instructions.ts`, and
    `packages/i18n/src/messages/*/status/agent.ts` with `status.agent.channelTaskStopped`.

## Key files and tests

- `src/backend/channel-tools.ts`
- `src/backend/channel-service.ts`
- `src/backend/agent/openbot-tool-router.ts`
- `src/backend/agent/tool-guidance.ts`
- `src/backend/agent/developer-instructions.ts`
- `packages/i18n/src/messages/*/status/agent.ts`
- `src/backend/dm-channel-stop.test.ts`

## Upstream PR readiness

**Issue first.** Small, clean backend capability following OBIP018's direct-chat pattern, but widens
who can pause channel work across direct chat and channel boundaries, which requires an `approved`
issue under `CONTRIBUTING.md`.

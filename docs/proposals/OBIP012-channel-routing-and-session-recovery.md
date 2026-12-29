# OBIP012: Channel routing, stale-session recovery, and failed-task handling

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A (12.1 Direct PR delta) / Group D (12.2-12.3 Keep in fork) |
| Upstream PR | Partial: Direct PR for 12.1 delta only; keep 12.2 and 12.3 in fork |
| Author | KovaForge |
| Date | 2026-12-14 |
| Sources | Fork commits `8d32f2ebe5`, `e4394a32ae`, `89b3c9b287`, `18de16178b`, `e9d077c2d4`; `src/backend/channel-service.ts`, `src/backend/agent-service.ts` |

## Summary

Multi-agent channels used to stall permanently on stale provider sessions (`404 NOT_FOUND`), exhausted channel leads, silent opening-line stops, or single-model failures. This group collects all channel task recovery improvements in the fork and separates what still adds value upstream from what stays fork-specific.

## Scope and behavior

### 12.1 Channel routing queue guard and stale-404 session rotation (Direct PR delta)

- Keeps the `routingReady` hook so a channel task stays queued when no routing model is ready instead of pausing permanently.
- Channel deliveries failing start with `ProviderModelNotOfferedError` or `ProviderModelLimitedError` fail over in place when a backup model is ready.
- Stale provider sessions returning `NOT_FOUND (404)` rotate the broken session once (`resetSession` -> `ThreadLifecycle.dropRefusedProviderSession`) before spending backup-model budget, and start failures rotate and retry up to twice automatically.

### 12.2 Failed channel task recovery setting, ordered backup chain, and no-connection guard (Keep in fork)

- Adds the **When a channel task fails** server setting (rides on optional `channelTaskRecovery` in `host-turn-limits-v1`, shown on desktop and web; ignored by stock mobile apps): continue through each automatic backup model in order, then reassign only to ready members (`memberReady`), then ask.
- Marks a failed model unavailable for 10 minutes (`UsageLimitGate.failed`) and keeps an agent on its chosen backup chain (`#backupChains`) for 10 minutes so it does not bounce back mid-chain.
- Stops automatic recovery from restarting a scheduled channel task that failed with a service-unreachable error (`18de16178b`).

### 12.3 Announce-only channel turn stall detection (Keep in fork)

- Detects short channel turns (at most 600 characters) that only announce future work (`leavesWorkUndone` or, when no tool ran, `announcesAStart` such as `"I'm taking over ..."`), with no `channel_result` and no subtask.
- Continues the task once automatically with a note that the prior turn stopped before doing the work; a second empty-promise turn marks the task as stalled (and reports `"blocked"` to `send_to_channel` callers instead of echoing the opening line).

## Key files and tests

- `src/backend/channel-service.ts`
- `src/backend/agent-service.ts`
- `src/backend/agent/drain-scheduler.ts`
- `src/backend/channel-history.ts`
- `scripts/channel-task-recovery-e2e.ts`
- `scripts/backup-model-failover-e2e.ts`

## Upstream PR readiness

- **12.1 (Direct PR, trimmed delta):** Upstream merged several failover improvements since `v0.96.9` (`#30743`, `#44070`, `#44009`, `#43544`, `#43376`). Rebase onto `upstream/main` and submit only the remaining stale-404 session rotation and `routingReady` queue-instead-of-pause fix.
- **12.2 (Keep in fork for now):** Upstream has evolved its own failover heuristics and has no mobile UI for the `channelTaskRecovery` setting.
- **12.3 (Keep in fork):** Relies on English-only wording heuristics, which upstream avoids in core routing.

# OBIP011: Restart continuation and automatic workflow retry

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (split into 2 backend resilience PRs) |
| Author | KovaForge |
| Date | 2026-12-07 |
| Sources | Fork commits `b044353b71`, `d80cf6f389`, `852d3c9b37`, `f5ef25d91f`, `9b7f4e85d2`; `src/backend/agent/boot-recovery.ts`, `src/backend/workflows/workflow-retry.ts` |

## Summary

When OpenBot restarts mid-turn or a workflow hits a transient provider outage, active work previously stopped dead and required manual intervention. This pair of backend resilience changes automatically resumes interrupted work safely and retries transient workflow failures with exponential backoff.

## Scope and behavior

### 11.1 Work cut off by a restart continues

- When a restart interrupts an in-flight turn in an agent's own chat, a side task, a teammate request, or a channel task, `BootRecovery` re-queues the delivery (at most 3 times in 5 minutes) with captured work steps and a warning telling the agent to verify state-changing commands first.
- Explicitly excluded from automatic continuation: routine runs, external messaging turns, closed or modified tasks, turns waiting on a question or UI card, and turns with an in-flight or uncertain NEAR payment.

### 11.2 Workflows survive a restart and retry transient failures

- After a restart, a running `llm` or `condition` workflow step runs again (once per process), and a running `agent` step inside a running workflow continues through restart continuation.
- A step that fails for a transient reason (`llm` and `condition`: provider busy, offline, usage limit, timeout, model failure, or interruption; `agent`: hand-off failure) schedules a retry with request ID `auto-retry:<failed step id>` after 5, 20, and 80 minutes (maximum 3 consecutive attempts).
- Zero database migration: retry depth is counted from request IDs.
- Image, output, and already-started agent steps are never retried automatically.
- Exposes optional `retryAt` on `WorkflowStep` and the `workflows-v1` step codec.

## Key files and tests

- `src/backend/agent/boot-recovery.ts`
- `src/backend/mailbox-store.ts`
- `src/backend/channel-service.ts`
- `src/backend/agent/delivery-content.ts`
- `src/backend/workflows/workflows.ts`
- `src/backend/workflows/workflow-retry.ts`
- `src/backend/agent/routine-scheduler.ts`
- `scripts/restart-continuation-e2e.ts`
- `scripts/workflow-resume-retry-e2e.ts`

## Upstream PR readiness

**Direct PR (2 separate PRs).**
- **Workflow restart & retry:** Still missing on `upstream/main` (`src/backend/workflows/workflow-retry.ts` does not exist upstream), zero schema changes, cleanly self-contained.
- **Restart continuation:** `upstream/main`'s `boot-recovery.ts` already added own-chat person-message continuation (`#personMessageInOwnChat` + `#continuesAfterRestart`); rebase this PR cleanly as an extension covering side tasks, teammate requests, and channel tasks while keeping all safety exclusions intact.

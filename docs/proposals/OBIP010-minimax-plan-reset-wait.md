# OBIP010: MiniMax Token Plan reset wait

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (small provider quota fix, no issue required under `CONTRIBUTING.md`) |
| Author | KovaForge |
| Date | 2026-12-06 |
| Sources | Fork commit `2134de9b84`; `src/backend/minimax-usage.ts` |

## Summary

A Pi agent running on `minimax/*` failed hard when its MiniMax Token Plan reached its quota limit instead of waiting for the plan reset window. OpenBot now reads the reset time from MiniMax using Pi's configured key and holds the agent until the plan resets.

## Scope and behavior

- Reads MiniMax Token Plan reset timestamps via Pi's existing key when a `minimax/*` agent hits a plan limit.
- Feeds the reset time into the existing usage-limit gate so the agent pauses and resumes cleanly after the reset instead of failing the turn.
- Uses a 60-second grace window past the reported reset time (upstream's default grace is 30 seconds).

## Key files and tests

- `src/backend/minimax-usage.ts`
- Usage-limit gate integration tests in `src/backend/`

## Upstream PR readiness

**Direct PR.** Small, isolated provider fix. Checked against `upstream/main`: no `minimax-usage.ts` exists upstream. When preparing the upstream PR, align the reset grace period with upstream's 30-second convention unless upstream prefers 60 seconds.

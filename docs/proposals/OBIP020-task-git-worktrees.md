# OBIP020: Isolated git worktrees for agent side tasks

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates (low priority) |
| Upstream PR | Issue first (large security-sensitive sandbox surface; no Windows sandbox yet) |
| Author | KovaForge |
| Date | 2026-12-07 |
| Sources | Fork commits `7abd0dcb4e`, `a0ee4ad56a`, `39656cb9fb`, `e9768ae1ff`; `src/backend/agent-tasks/task-worktrees.ts`, `src/backend/command-sandbox.ts`, `scripts/task-worktrees-e2e.ts` |

## Summary

Allows `start_task` to take an optional `repository` parameter so parallel side tasks each get an isolated git worktree and branch (`openbot/task-<id>`) instead of colliding in the same working copy, with host-level git sandboxing for folder-restricted agents.

## Scope and behavior

- Runs `git worktree add -b openbot/task-<id> <workspace>/worktrees/<task id>` with hooks, `fsmonitor`, protocol transports, pager, auto-gc, and relative worktree paths disabled.
- For agents restricted to specific folders, runs every git invocation inside `command-sandbox.ts` (`bwrap` on Linux with read-only root, empty `/tmp` and `/run`, isolated net/pid/ipc/user namespaces, excluded folders hidden, read-only repo, writable only real git common dir and `<workspace>/worktrees`; `sandbox-exec` profile on macOS; refused on unsupported platforms).
- Validates real paths (no symlinks, refuses redirected `.git` files outside writable folders).
- On task close or delete, removes the worktree and branch only if `git status` is clean and no commit on the branch is unmerged across all branches, remote branches, and tags; never forces removal.
- Zero database schema change; channel tasks do not create worktrees yet.

## Key files and tests

- `src/backend/agent-tasks/task-worktrees.ts`
- `src/backend/command-sandbox.ts`
- `src/backend/agent-tasks/agent-tasks.ts`
- `src/backend/agent/delivery-content.ts`
- `scripts/task-worktrees-e2e.ts`

## Upstream PR readiness

**Issue first (lower priority).** Useful for parallel coding agents, but introduces a substantial security boundary (`bwrap` / `sandbox-exec`) without Windows sandbox support yet, so it will require close maintainer security review after an `approved` issue.

# OBIP026: Fork governance settings, CLI settings, and superseded upstream backports

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group D: Fork-only product features (keep in fork) & Group C (already upstream backports) |
| Upstream PR | Keep 26.1-26.3 in fork; 26.4-26.5 are already upstream |
| Author | KovaForge |
| Date | 2026-12-28 |
| Sources | Fork commits `9eda159e2b`, `9b334c8715`, `470ccb8807`, `60fa6397ec`, `904dab1d34`, `0fe93b384e`, `0943965bda`, `58d8a527f9` |

## Summary

Collects the fork's remaining house-governance settings, CLI automation wrapper, agent-screen instruction tweak, and temporary upstream backports that have since been superseded by `upstream/main`.

## Scope and behavior

### 26.1 Atomic commits server setting (`9eda159e2b`, `9b334c8715`, keep in fork)

- Admin-only server setting (`atomic-commits-v1`, `openbot-atomic-commits-v1.json`) listing GitHub owners whose repositories require atomic commits.
- Default list is empty; when populated, injects an `<openbot_commit_rules>` block via `TurnContext` and unloads agent threads so the next turn picks it up. Validated on both write and read; included in settings backup.

### 26.2 Server settings from `openbot-cli` (`470ccb8807`, `60fa6397ec`, keep in fork)

- Adds `openbot-cli setting` behind an admin toggle (**Command line settings**, on by default, fails closed if unreadable, capability `cli-settings-v1`) and its own token.
- Exposes a strict allowlist of server preferences (including fork settings) with server audit logging while keeping passwords, keys, member roles/invites/access, permissions, and spending limits out of reach.

### 26.3 Default agent-screen UI check instruction (`904dab1d34`, `0fe93b384e`, keep in fork)

- Instructs agents to use the private agent screen (`hypr-computer`) by default for UI checks and to pass a short `project` name on their first screen call.

### 26.4 Backport Claude Opus 5.6 and Sonnet 5.6 medium default and pricing (`0943965bda`, already upstream)

- Backported upstream `#36541` (`63f181cd25`) ahead of release; already present in upstream `v0.96.x` and drops cleanly on release merges.

### 26.5 Computer Use driver Hyprland restart fix (`58d8a527f9`, already upstream)

- Pinned Linux x64 to a fork build of CUA driver `0.84.1` with `trycua/cua#10135` (`native-runtime.fork.json`, `scripts/cua-driver-fork.ts`). Upstream OpenBot has since updated to CUA `0.87.0` (`#43666`), which includes the fix; remove the fork pin once merged onto that release.

## Key files and tests

- `src/main/atomic-commits-preference-store.ts`, `src/main/team-api/route-atomic-commits.test.ts`, `src/backend/agent/atomic-commit-rule.test.ts`
- `src/main/automation-settings.ts`, `src/main/automation-settings.test.ts`, `src/main/cli-settings-preference-store.ts`, `resources/cli/openbot-cli.mjs`
- `src/backend/agent/developer-instructions.ts`, `src/backend/agent/agent-screen-instructions.test.ts`
- `native-runtime.fork.json`, `scripts/cua-driver-fork.ts`

## Upstream PR readiness

**No upstream PR needed.** 26.1-26.3 are specific to this fork's team conventions and custom settings; 26.4 and 26.5 are already solved upstream.

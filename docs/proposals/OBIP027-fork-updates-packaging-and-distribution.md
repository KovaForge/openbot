# OBIP027: Fork updates, A/B slot switching, packaging, and distribution infrastructure

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group E: Fork operations and packaging infrastructure (never PR) |
| Upstream PR | Never PR (fork-specific operations, updater, versioning, and self-signed packaging) |
| Author | KovaForge |
| Date | 2026-12-05 (updated 2026-12-29) |
| Sources | `FORK.md`, `scripts/hosting/openbot-fork-update`, `scripts/hosting/openbot-fork-switch`, `scripts/fork-version-suffix.ts`, `electron-builder.kovaforge.cjs`, `packages/contracts/src/team-protocol/current.ts` |

## Summary

Documents the complete operational and packaging layer that keeps this fork synced with upstream releases, safely deployed via atomic A/B slots with automatic rollback, compatible with stock OpenBot peers, and distributable to Windows clients.

## Scope and behavior

1. **Fork updates instead of stock updates:** Disables stock auto-updates (`publish: null` in `electron-builder.yml`), tracks upstream release tags (`v0.96.9`), appends new upstream SQLite migrations after fork migration numbers, and packs fork V10 capabilities into one `kovaforge-caps-<hex>` bitmask (falling back to the `absent` list when upstream fills all 256 baseline capability slots so stock peers stay compatible).
2. **Safe A/B slot switching, rollback, and login recovery (`openbot-fork-switch`):** Stages builds into alternating A/B AppImage slots, snapshots config before switching, validates health (version response, 2-minute uptime without restart, online/signed-in parity), rolls back automatically on failure, and recovers interrupted switches at login after waiting for data mounts (`openbot-fork-update-recover.service`).
3. **Pre-reload countdown with delay and reload-now actions (`e14f34cdc8`, `b0dc3226ef`, `37b700aec8`):** Shows a 1-minute desktop notification countdown before stopping OpenBot with **Delay 5 min** (`openbot-fork-switch delay`) and **Reload now** (`openbot-fork-switch proceed`), pausing if new agent turns start.
4. **Idle check ignores aged unanswered cards (`13ed50b279`, `8a22c23c6c`, `c51f7f7834`):** Turns waiting only on unanswered question cards older than the grace window (`10` min) do not block nightly updates; active side-effect cards, approvals, and browser takeovers still count as busy.
5. **Desktop app automatically reopens after an update:** Stops the separate desktop client cleanly before switching and relaunches it from the active slot after pass, rollback, or recovery.
6. **Sandboxed merge-conflict resolver (`openbot-fork-update`):** Runs upstream tag merges in a detached worktree, invokes a bubblewrap-sandboxed resolver when conflicts occur, runs static type checks, and stages unresolved/resolved conflict merges on a local `fork-update/<tag>` branch for human review before deployment.
7. **Nightly update window and one-year Claude token helper (`aa560f8040`):** Runs daily at 23:00 with a 23:00-03:00 switch window when idle, enforces migration-order preservation, and adds `scripts/hosting/openbot-claude-token` for storing a mode-`0600` setup token.
8. **Display-only `+kovaforge.<N>` version suffix (`2b8426dc9d`):** Injects `+kovaforge.<N>` at build time for UI version labels while keeping `package.json` on upstream's plain `X.Y.Z` so SemVer, updater checks, and upstream merges stay conflict-free.
9. **Separate self-signed Windows client (`e31a4400eb`, `e64e156c55`):** Packages signed Windows installers (`electron-builder.kovaforge.cjs` with `win.signExts: [".dll", ".node"]`, `kf-win-X.Y.Z` releases, pinned SHA-256 code-signing certificate verification in a desktop trust context via `scripts/verify-windows-package.ts --kovaforge`, clean `OpenBot.exe` exit before upgrade launch via `scripts/kovaforge-windows-upgrade.ts`, and `scripts/kovaforge-windows-update-e2e.ts`) that replace a stock Windows install in place while preserving sign-in and profile data.
10. **Improvement proposals directory (`docs/proposals/`):** Houses numbered OBIP specifications and this grouped fork feature catalog.

## Key files and tests

- `scripts/hosting/openbot-fork-update`, `scripts/hosting/openbot-fork-update-test.sh`
- `scripts/hosting/openbot-fork-switch`, `scripts/hosting/openbot-fork-switch-test.sh`
- `scripts/hosting/openbot-claude-token`
- `scripts/fork-version-suffix.ts`, `scripts/fork-version-suffix-e2e.ts`
- `electron-builder.kovaforge.cjs`, `scripts/verify-windows-package.ts`, `scripts/kovaforge-windows-verification.ts`, `scripts/kovaforge-windows-upgrade.ts`, `scripts/kovaforge-windows-update-e2e.ts`
- `src/backend/team-fork-capabilities.test.ts`

## Upstream PR readiness

**Never PR.** Strictly fork maintenance, host operations, and custom distribution tooling.

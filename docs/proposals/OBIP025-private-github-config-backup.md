# OBIP025: Private GitHub backup of OpenBot settings

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group D: Fork-only product features (keep in fork) |
| Upstream PR | Keep in fork (fork-only subsystem; upstream uses instance transfer) |
| Author | KovaForge |
| Date | 2026-12-19 (updated 2026-12-29) |
| Sources | Fork commits `e5389be9bd`, `430d775aa4`, `6eb5757cdc`, `3b49229c8d`, `9c3d0a8824`, `4a66a7ae6f`; `src/main/config-sync-*.ts`, `scripts/config-sync-e2e.ts` |

## Summary

Lets the server owner opt into deterministic, secret-scanned plain-text backups of OpenBot's shareable configuration to a user-nominated private GitHub repository, with conflict protection, 24-hour failure alerts, and tuned secret scanning that avoids false positives on token-limit numbers, code examples, and short Vault entries.

## Scope and behavior

### 25.1 Private GitHub configuration backup (`e5389be9bd`, `430d775aa4`)

- Off by default with no hardcoded repo; configured by the owner in Server settings > General (**Configuration backup**) over owner-only routes (`/v1/admin/host/config-sync`, `/update`, `/sync`, capability `config-sync-v1`, state in `openbot-config-sync-v1.json`).
- Builds a deterministic allowlisted snapshot (server preferences, agent and channel settings, reporting lines, folder lists, provider account references, skills, workflows, instructions, webhook definitions without URL/secret, and scrubbed owner preferences) with zero timestamps, passwords, tokens, API keys, chat history, or databases.
- Enforces `private: true` and `visibility: "private"`, pins repository ID before first write, guards against target changes across async runs, commits atomically (`force: false`, up to 3 retries before `conflict`), and touches only `<folder>/settings/` files listed in its manifest.

### 25.2 24-hour owner failure and recovery notifications (`9c3d0a8824`)

- Emits a plain-language failure notice (never including the suspected secret) through existing owner notification channels when backup stays failed or blocked for over 24 hours, repeating at most once per 24 hours and sending one recovery notice once healthy again.

### 25.3 Secret-scanner false-positive fixes (`6eb5757cdc`, `3b49229c8d`, `4a66a7ae6f`)

- Allows compaction `tokens` sizes and non-JSON brace code examples (such as `{"cardId": card.id}`) unless a secret rule or secret key/header matches.
- Allows plain numeric values after token-limit names (such as `max_tokens: 128000`) while continuing to block numeric secrets.
- Ignores short (`< 8`-char) `allowShort` saved Vault values during naked substring scanning (`toSecretSafeValueIgnoringShortSavedValues`) so folder paths and identifiers do not false-block backups, while preserving all labeled secret checks and all `>= 8`-char saved secrets.

## Key files and tests

- `src/main/config-sync-*.ts`
- `src/main/team-api/route-config-sync.ts`
- `packages/contracts/src/ipc-config-sync.ts`
- `packages/contracts/src/team-protocol/config-sync-v1.ts`
- `src/renderer/src/features/servers/ServerConfigSyncSetting.tsx`
- `packages/logging/src/index.ts`, `packages/logging/src/redaction.test.ts`
- `scripts/config-sync-e2e.ts`

## Upstream PR readiness

**Keep in fork.** All five entries belong to one fork-only backup subsystem (`config-sync-v1`); `4a66a7ae6f` only added an opt-in logging helper called exclusively by `config-sync-snapshot.ts`, so it is not a standalone upstream fix.

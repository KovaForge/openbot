# OBIP016: Post GitHub activity as the connected user account

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (new GitHub connector setting; check overlap with upstream `merge-as`) |
| Author | KovaForge |
| Date | 2026-12-25 |
| Sources | Fork commit `45bebcf385`; `src/main/github-connector-service.ts`, `src/main/github-connector-store.ts`, `src/backend/workflows/github-matching.ts` |

## Summary

Adds a `postAs` setting (`"account"` or `"app"`, defaulting to `"account"`) in the GitHub connector settings so comments, pull requests, workflow actions, and new commits use the connected user's GitHub identity instead of `openbotgit[bot]`.

## Scope and behavior

- Adds optional V10 capability `github-post-as-v1` and a toggle in GitHub connection settings.
- In `"account"` mode, writes use the connected user's GitHub token, new commits use the account name and noreply address, and agents omit the OpenBot co-author trailer.
- In `"app"` mode, behavior matches stock OpenBot (`openbotgit[bot]`).

## Key files and tests

- `src/main/github-connector-service.ts`
- `src/main/github-connector-store.ts`
- `src/backend/workflows/github-matching.ts`
- `packages/contracts/src/team-protocol/current.ts`

## Upstream PR readiness

**Issue first.** Verified still absent on `upstream/main`, and very useful for individual developers and maintainers who want their own GitHub account as author. However, upstream has been investing heavily in `merge-as` PRs (`#41071`, `#44319`), so confirm via a feature request issue whether upstream wants a connector-level `postAs` toggle alongside `merge-as` before writing an upstream PR.

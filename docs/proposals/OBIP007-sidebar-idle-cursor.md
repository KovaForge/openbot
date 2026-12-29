# OBIP007: Normal arrow cursor when hovering over the sidebar

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (small UI polish, no issue required under `CONTRIBUTING.md`) |
| Author | KovaForge |
| Date | 2026-12-26 |
| Sources | `src/renderer/src/styles/app-shell.css`, `src/renderer/src/features/sidebar/sidebar-idle-cursor.test.ts` |

## Summary

Hovering over channels, agents, people, pinned items, section headers, and servers in the left panel showed an open-hand `cursor: grab` icon while idle, making ordinary click navigation look like a drag handle. This change restores normal hover cursors while keeping `cursor: grabbing` during active drags.

## Scope and behavior

- Remove idle `cursor: grab;` from `.server-rail-server-item .server-rail-button` so server rail buttons fall back to `.server-rail-button`'s `cursor: pointer;`.
- Change `.sidebar-section-drag-handle`, `.sidebar-agent-item .agent-row`, `.sidebar-person-item .person-row`, and `.agent-row.sidebar-pinned-row` from `cursor: grab;` to `cursor: default;` while preserving `touch-action: pan-y;`.
- Keep `cursor: grabbing;` on active drag selectors unchanged.

## Key files and tests

- `src/renderer/src/styles/app-shell.css`
- `src/renderer/src/features/sidebar/sidebar-idle-cursor.test.ts`

## Upstream PR readiness

**Direct PR.** Zero schema, IPC, or Team API changes; verified still present on `upstream/main` (`src/renderer/src/styles/app-shell.css:624,1832,2386`). Fits `CONTRIBUTING.md` as a small alignment/cleanup that does not alter feature behavior.

# OBIP021: Unified Linux user daemon and local-daemon Mobile Connect

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group C: Already open upstream PRs |
| Upstream PR | Already open: [openbot-hub/openbot#20658](https://github.com/openbot-hub/openbot/pull/20658) (closes `#20630`) |
| Author | KovaForge |
| Date | 2026-12-02 (updated 2026-12-29) |
| Sources | Branch `KovaForge:feat/linux-unified-daemon` (`c6307badb8`); fork commits `4db3089ba7`, `699b1ca719`, `99a918a83c` |

## Summary

Unifies the Linux OpenBot server and desktop app on one shared configuration by running OpenBot as a `systemd --user` background service and having the desktop window connect over loopback HTTP as a client, so agents keep running after the window closes and Mobile Connect pairing continues to work cleanly.

## Scope and behavior

### 21.1 One Linux background service on shared configuration

- Runs the OpenBot host as a `systemd --user` service (`scripts/hosting/openbot-user-daemon`, with `--ozone-platform=x11` under `xvfb-run`).
- Desktop app launches as a local-daemon client attaching over loopback HTTP so closing the GUI never stops running agents, routines, or remote connections.

### 21.2 Enable Mobile Connect (+ Add phone) for the Linux local daemon client

- Updates `mobileConnectHost()` (`src/main/remote-server-manager.ts`) to accept `server.id === this.#localDaemonServerId` alongside `webrtc-v2` and `#registeredThisComputerServers`, keeping owner-role, binding, and public-key fingerprint checks intact.
- Ensures `selectedMobileHost` returns `null` rather than falling back to an embedded local host in `localDaemonClient` mode, and clears `#localDaemonServerId` when the daemon server is removed.

## Key files and tests

- `scripts/hosting/openbot-user-daemon`
- `src/main/remote-server-manager.ts`
- `src/main/index.ts`
- `scripts/default-server-e2e.ts`

## Upstream PR readiness

**Already open as [openbot-hub/openbot#20658](https://github.com/openbot-hub/openbot/pull/20658).** Rebased cleanly onto current `upstream/main` with both 21.1 and 21.2 combined (`1` commit, `15` files, `mergeable: true`). No separate PR needed.

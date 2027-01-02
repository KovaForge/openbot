# OBIP033: Hold new work so that a staged build can be installed

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group C: Fork-only (the A/B switch scripts of this fork) |
| Upstream PR | No (`openbot-fork-switch` is fork tooling) |
| Author | KovaForge |
| Date | 2027-01-02 |
| Sources | `scripts/hosting/openbot-fork-switch`, `src/backend/agent/install-hold.ts`, `src/backend/agent/drain-scheduler.ts`, `src/main/server-mode.ts`, `packages/ui/src/features/install-hold/` |

## Summary

`openbot-fork-switch switch` waits for a moment with no running turn. On a busy day that moment does
not come. After a staged build has waited 2 hours, OpenBot stops starting agent and routine turns,
lets the running turns end, switches, and starts the held work.

## Behavior

- The script asks the daemon for a hold over the control socket (`openbot-daemon hold <lease> <limit>`)
  and renews it. The daemon drops the hold when the 3-minute lease ends (the script died), at the
  45-minute limit, on release (the switch gave up), or on cancel in the app.
- Messages from people start at once and pass held work in the same chat. Agent messages, channel tasks
  that agents started, reminders and routine runs wait. The switch also waits for the person's turn.
- Queued Board cards wait too, also a card that a person started.
- A held routine run is kept when late: it is not skipped or failed. A later occurrence of the same
  routine is skipped while the held run waits, as for any queued run, and says why.
- A channel task that a person did not ask for gets no assignment during a hold, so it never keeps a
  person's request waiting. An assignment made before the hold runs as usual.
- The hold lives in memory. A restart clears it and the queue on disk starts as usual. Order within a
  chat stays as it was.
- A switch that held work keeps it held until the new version passed its health check. The script writes
  `install-hold.json` into the data folder after its data copy, removes it after the check and releases
  the hold. A rollback restores the copy, which has no such file. The file expires after 10 minutes.
- A running turn that waits for a held turn waits until the limit. Then the held turn starts.
- After a hold that did not end in a switch, the next one waits 1 hour.
- The app shows a line to owners and admins of the server, with **Cancel hold**.

Settings: `OPENBOT_FORK_HOLD_AFTER` (7200 s), `OPENBOT_FORK_HOLD_MAX` (2700 s, `0` turns the hold off),
`OPENBOT_FORK_HOLD_COOLDOWN` (3600 s).

## Limits

The first install of the build that adds this still needs an idle moment, because the daemon that runs
then cannot hold work. The phone app and the web client do not show the line.

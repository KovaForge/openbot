# KovaForge fork rules

The developer (McoreD) asked on 2026-12-04: Claude does the updates of this fork.

- Branch: `feat/linux-unified-daemon`. Merge upstream release tags. Do not rebase. Do not force-push.
- Update with `scripts/hosting/openbot-fork-update [--now] [vX.Y.Z]`. It merges, builds into the spare
  A/B slot, switches, and pushes. It waits up to 6 h until no agent turn runs (`--now` skips the wait),
  then stops OpenBot for about a minute. If agents stay busy, the build stays staged for the next run.
- A/B slots (`scripts/hosting/openbot-fork-switch`): `~/Applications/OpenBot-kovaforge-A.AppImage` and
  `-B.AppImage`; `OpenBot-kovaforge.AppImage` links to the current one. Before the switch the script saves
  a copy of `~/.config/OpenBot` (instant on btrfs) in `~/.local/state/openbot-fork-update/data-prev`.
  The new slot passes when it answers with its version, stays up 2 minutes without a restart, and is
  online if the old one was. Otherwise the old slot, the launcher and the saved data go back; the data of
  the failed start stays in `data-failed-*`. There is no automatic way back after a pass: newer data does
  not open in an older version.
- `openbot-fork-update-recover.service` (user unit, at login) runs `openbot-fork-switch recover`: it keeps
  or undoes a switch that a reboot cut off. `openbot-fork-switch status` shows the slots.
- Test the switch with `scripts/hosting/openbot-fork-switch-test.sh` (fake OpenBot, touches nothing real).
- The saved data copies hold the saved logins. Keep `~/.local/state/openbot-fork-update` at mode 0700.
- `openbot-fork-update.timer` (user unit, every 2 days at 04:30 on odd days of the month) runs the script.
- If the script fails, find the cause with `journalctl --user -u openbot-fork-update`. Correct it, then
  run the script again. Resolve merge conflicts so that the fork behaviour stays.
- Keep `publish: null` in `electron-builder.yml`. Never install a stock OpenBot build on this host.
- Keep `--ozone-platform=x11` in `scripts/hosting/openbot-user-daemon`.
- Update at least each 60 days (Team API support window).
- After an update, check: the daemon is active; no OpenBot window shows when the app is closed; the
  desktop app connects as a client.
- Push without a per-agent wrapper as McoreD over HTTPS.

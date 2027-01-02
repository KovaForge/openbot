# KovaForge fork rules

The developer (McoreD) asked on 2026-12-04: Claude does the updates of this fork.

- Branch: `main`. Merge upstream release tags. Do not rebase. Do not force-push.
- Standing rule (2026-12-26): pull/sync with the latest `upstream` release tag (`nightly-labs/openbot`)
  via `scripts/hosting/openbot-fork-update` before building or shipping a fork release, keeping
  upstream database migrations appended after the fork's own numbers.
- `feat/linux-unified-daemon` is only the branch of the upstream pull request nightly-labs/openbot#20658
  (the daemon change). Do not merge fork work into it, and do not build from it.
- Update with `scripts/hosting/openbot-fork-update [--now] [vX.Y.Z]`. It merges, checks, builds into the
  spare A/B slot, switches, and pushes. It waits up to 6 h until no agent turn runs (`--now` skips the wait),
  then stops OpenBot for about a minute. If agents stay busy, the build stays staged for the next run.
- A/B slots (`scripts/hosting/openbot-fork-switch`): `~/Applications/OpenBot-kovaforge-A.AppImage` and
  `-B.AppImage`; `OpenBot-kovaforge.AppImage` links to the current one. Before the switch the script saves
  a copy of `~/.config/OpenBot` (instant on btrfs) in `~/.local/state/openbot-fork-update/data-prev`.
  The new slot passes when it answers with its version, stays up 2 minutes without a restart, and is
  online and signed in if the old one was. Otherwise the old slot, the launcher and the saved data go
  back; the data of the failed start stays in `data-failed-*` (the newest 2 are kept). The rollback
  stops OpenBot first, with SIGKILL if needed; if it still runs, the data is not touched and a
  notification asks for a person. There is no automatic way back after a pass: newer data does not
  open in an older version.
- The switch also stops the desktop app (a client with its own data in `~/.config/OpenBot-client`).
  If it was open, the script opens it again from `OpenBot-kovaforge.AppImage` when OpenBot runs
  again, after a pass, a rollback or a recover.
- A rolled-back revision is written to `rejected`. The timer skips it until a newer release, or a run
  with `--now`.
- One run at a time: the scripts hold a lock on `~/.local/state/openbot-fork-update/lock`.
- `openbot-fork-switch switch` exits 0 (switched), 2 (rolled back), 3 (agents busy, build stays staged)
  or 1 (error). Before stopping OpenBot, it shows a 1-minute in-place Omarchy countdown toast
  (`OPENBOT_FORK_COUNTDOWN=60`, `OPENBOT_FORK_COUNTDOWN_TICK=1`, `0` disables) with **Delay 5 min**
  (`openbot-fork-switch delay [seconds]`, default `OPENBOT_FORK_DELAY_SECONDS=300`) and **Reload now**
  (`openbot-fork-switch proceed`) actions. New agent activity during the countdown pauses the reload
  and waits for idle again; `--now` skips both the idle wait and the countdown.
- **Board rows-read guard.** `src/backend/channel-board-rows-read.test.ts` fails when a Board read returns
  more rows as the channel history grows, or when its query plan walks the messages, tasks, assignments or
  events of a channel. A new narrow index for those tables must be added to `NARROW_SEARCH` in the test.
  The task state index counts as narrow only for a read of unfinished tasks, and for the Board only for the
  reconcile read of stopped tasks, so a count of completed tasks fails the test.
- **Narrow task reads.** `ChannelStore.relatedTasks` reads the task trees and dependencies that a caller needs
  (index `channel_tasks_root`, migration 103). Do not add a caller of `ChannelStore.tasks` on a path that runs
  per message, turn or channel change. It stays only for filtered history (`channel_history` and the history
  packet of a run with a history scope), the shown channel page, and `ChannelRequestReturns.restore` at start.
  `ChannelRequestReturns` takes the tasks written since its last run from `ChannelStore.takeWrittenTasks`.
  Known limit: the names of the other owners of one request (`#peerTasks`) leave out a finished task that a
  later message continued alone.
- **Side threads setting (OBIP034).** `sideThreads` preference, on by default. Off: `AgentTasks` refuses
  create, prepare and branch, `sendMessage` refuses typing into an ordinary thread, agents lose `start_task`,
  and the server drops `agent-queue-task-v1` and the branch capability, which other clients read as off
  (`sideThreadsOffByCapabilities`).
  Routine, channel and meeting sessions are not touched. `src/main/side-threads.test.ts` checks both states.
- **Install hold (OBIP033).** After a staged build has waited `OPENBOT_FORK_HOLD_AFTER` (2 h), `switch`
  asks the daemon to hold new agent and routine turns (`openbot-daemon hold`), for at most
  `OPENBOT_FORK_HOLD_MAX` (45 min, `0` turns it off). Running turns end, messages from people still start,
  and the app shows a line with **Cancel hold**. The hold ends by itself when the script stops renewing it,
  and a restart clears it. The first install of this change still needs an idle moment.
- A turn that only waits for an answer does not count as working: it has unanswered cards, all older than
  `OPENBOT_FORK_CARD_GRACE_MINUTES` (10), with no agent message after them, nothing streaming and no running
  subagent. A switch may close such a card. A card that OpenBot acts on itself (send email, archive threads,
  save a secret) always counts, and so do approval and browser takeover cards, which are not in the database.
- `openbot-fork-update-recover.service` (user unit, at login, before the update unit) runs
  `openbot-fork-switch recover`: it keeps or undoes a switch that a reboot cut off. It does not replace
  the data by itself when the cut-off switch is older than 15 minutes; it notifies a person.
  `openbot-fork-switch status` shows the slots. The unit waits up to 10 minutes for the data drive,
  because `~/Work` can mount after login.
- `openbot-fork-update` installs the changed update units from the repository and enables the
  recover unit, then runs it before the merge. A new time limit of the update unit applies from the
  next run.
- Test the switch with `scripts/hosting/openbot-fork-switch-test.sh` (fake OpenBot, touches nothing real).
- The saved data copies hold the saved logins. Keep `~/.local/state/openbot-fork-update` at mode 0700.
- `openbot-fork-update.timer` (user unit, every day at 23:00) runs the script. The unit sets
  `OPENBOT_FORK_WINDOW=23:00-03:00`: a switch starts only between those hours and only when no agent turn
  runs. A build that is ready outside them stays staged for the next run. A run by hand has no window.
- After each switch the script saves the order of the database migrations in
  `~/.local/state/openbot-fork-update/migrations`. The live database skips a migration whose number already
  ran, so a merge that changes the number or place of a saved migration does not deploy. Put new upstream
  migrations after the fork's own in `src/backend/migrations/registry.ts`.
- `scripts/hosting/openbot-claude-token` saves a one-year `claude setup-token` token in the `settings.json` of
  the Claude account folder (mode 0600). OpenBot and the resolver use it before the normal sign-in.
  `--remove` goes back to the normal sign-in.
- Before the merge, the script fetches `origin main` and fast-forwards the local `main` to it. When the two
  have diverged, it stops and asks a person.
- The merge runs in its own worktree (`~/.cache/openbot-fork-update/merge`, detached), never in the
  shared checkout. A clean merge whose checks pass moves `main` forward (fast-forward only) and deploys.
  Checks: `typecheck:node`, `typecheck:renderer`, `typecheck:storybook`, the fork e2e scripts
  (backup-model-failover, restart-continuation, workflow-resume-retry, task-worktrees,
  channel-task-recovery; each gets one second try) and `test:team-page`. A commit on `main` that the
  script did not merge itself gets the same checks before its build.
- A merge with conflicts goes to the resolver: `/usr/bin/claude -p --restricted --safe-mode
  --permission-prompts none`, only the Read, Edit, Write, Glob and Grep tools, no MCP servers, a 1 h
  limit, inside `bwrap`: the home folder, `/mnt`, `/run` and `/tmp` are empty, and only the merge worktree
  and the Claude account folder (`~/.config/OpenBot/claude-home`, `OPENBOT_FORK_CLAUDE_HOME`) are
  writable. In the worktree, `.git` and every untracked or ignored path that was there before the run
  (such as each `node_modules/`) are read-only. In the account folder, `projects`, `sessions`,
  `session-env`, `shell-snapshots` and `backups` are empty, and `plugins` and `skills` are read-only. The network stays open for the Claude API. That folder holds the one Claude account of this
  machine; the script refuses the default `~/.claude` account and a folder that is not signed in. `OPENBOT_FORK_RESOLVER` replaces the whole command (tests). Recorded resolutions (rerere) are
  not used. The script's own commits skip the git hooks (`--no-verify`): the pre-commit hook needs
  `bun` on the path and lints the whole merge, and the checks below are the gate. `bun install` runs before the resolver. The resolver may not change files that the checks
  run or read as configuration (`package.json`, `bun.lock`, `bunfig.toml`, `.npmrc`, `tsconfig*.json`,
  `.env*`, `mise.toml`, `.tool-versions`, `scripts/type-checker.ts`, `.githooks/`, `.claude/`,
  `scripts/hosting/`) or links: a conflict there
  needs a person. The script refuses the result when a marker stays, another file changed or a new file
  appeared. When a type check fails after a merge, the resolver gets one try at the files that the
  errors name, in a separate commit.
- Code that the resolver changed does not run before a review: only the static type checks run. The
  merge goes to the local branch `fork-update/<tag>` in the shared repository (not pushed), and
  `~/.local/state/openbot-fork-update/review` has the tag, the branch, the commit and the check result
  (`types-passed` or `failed`). A clean merge whose checks fail goes there too. A notification asks for
  a review; while the branch exists and the tag is not in `main`, runs only remind. Review it like any
  fork change (Declan; Nadia too when it touches security), then merge the branch into `main`. The next
  run runs all checks on `main`, then deploys and pushes. When the resolver cannot finish, the run fails
  and the merge waits in the merge worktree for a person; the shared checkout does not change.
- After each upstream merge, keep the fork's stylesheets reachable from the app. `src/renderer/src/styles.css`
  only feeds the previews: the browser and desktop apps load `styles/workspace.css`. Put a new fork
  stylesheet there, or import it in its page. `src/renderer/src/stylesheet-reach.test.ts` fails when a
  stylesheet of `styles.css` reaches neither app; a preview that looks right does not prove it.
- If the script fails, find the cause with `journalctl --user -u openbot-fork-update`. Correct it, then
  run the script again. Resolve merge conflicts so that the fork behaviour stays.
- Test the update script with `scripts/hosting/openbot-fork-update-test.sh` (fake repositories, resolver
  and switch; touches nothing real).
- Keep `publish: null` in `electron-builder.yml`. Never install a stock OpenBot build on this host.
- Keep `--ozone-platform=x11` in `scripts/hosting/openbot-user-daemon`.
- Update at least each 60 days (Team API support window).
- After an update, check: the daemon is active; no OpenBot window shows when the app is closed; the
  desktop app connects as a client.
- Push without a per-agent wrapper as McoreD over HTTPS.

## Waiting cards stand out

A card that waits for an answer has a high-visibility yellow border and a "Needs your answer" strip, or dark red
for a confirm card marked as dangerous. An answered, skipped or closed card looks as before. The strip is
`ui-blocks/CardAttention.tsx`, the colors are in `styles/card-attention.css`, and each card that asks sets
`attention` on `UiBlockCard`. The agent's chat color does not change these colors. The bar that leads to a waiting
card uses the same yellow and counts a card as out of view while its buttons are.

## Routine questions in the main chat

A chat routine's waiting card shows in the main chat (`RoutineRequestCards.tsx`), and a message typed in a routine
thread goes to the main chat (`conversationThreads`, `sendTyped`). After an upstream merge, check that the
controller still passes `onSendMain` and `onAnswerThreadPrompt` on desktop and web, and that the message box still
sends through `onSendTyped`. See OBIP032.

## Optional Windows client

For external users or a wider fleet, use a dedicated Windows x64 signing host and a separate
disposable Windows VM. Keep the non-exportable private key only in `Cert:\CurrentUser\My` on
the signing host. Use a TPM key provider if available. Keep the key out of Git, environment
files, cloud storage and clients.

- **SHAREX-NB1 personal-rollout exception (approved 2026-12-13):** For Mike's single personal
  Windows 11 Pro ARM64 laptop (`SHAREX-NB1`), signing and isolated verification run under two
  separate standard (non-admin, `Users`-only) local accounts:
  - `KovaForgeSign` holds the non-exportable TPM-backed (`Microsoft Platform Crypto Provider`)
    `CN=KovaForge` certificate in `Cert:\CurrentUser\My` only (never `CurrentUser\Root` or
    `LocalMachine`). It runs Windows x64 Bun under ARM64 x64 emulation because
    `scripts/prepare-voice.ts` requires `win32-x64`.
  - Actual TPM key algorithm used: TPM-backed ECDSA P-384, SHA-256, `CA=false`, Key Usage
    `DigitalSignature` only, exclusive Code Signing EKU (`1.3.6.1.5.5.7.3.3`), valid
    2026-12-13 to 2029-12-13, SHA-256 fingerprint
    `06D2D92F21E367289E62AC21926AE3DB66CC3DBA0CC3B26C30419E67F5E4C64F`, thumbprint
    `DC18345BBD873392EF659BD2100B1EFED521E627`, with online DigiCert RFC 3161 timestamping.
  - Disposable `kovaforge-test` (zero private keys; public `.cer` in its own `CurrentUser\Root`
    only) runs `verify:package:win --kovaforge` and the full non-elevated install, refusal,
    coexistence, live signature rejection, signed `v1 -> v2` upgrade, locked-file recovery,
    uninstall, and rollback suite, and is deleted with its profile after testing.
  - Accepted residual risk: co-residency signing-oracle risk on `SHAREX-NB1` (any local
    Administrator, SYSTEM, or kernel compromise on `SHAREX-NB1` could invoke the TPM key even
    though raw key export is blocked). Blast radius is limited to accounts trusting this `.cer`.
    If `SHAREX-NB1` is ever suspected compromised, halt releases, remove `CN=KovaForge` from
    every user's `Cert:\CurrentUser\Root`, withdraw affected releases, and rekey on a clean host.
  - External-rollout trigger: distributing to external users or a wider fleet requires moving
    signing to a dedicated Windows x64 signing host and testing in a separate disposable Windows VM.
- Use a self-signed end-entity certificate with subject `CN=KovaForge`, CA set to false,
  RSA of at least 3072 bits or verified TPM-backed ECDSA (P-256 or P-384), SHA-256 and a
  lifetime of 2 to 3 years. Permit digital signature only. Do not permit certificate or
  revocation-list signing. The only extended key usage must be Code Signing
  (`1.3.6.1.5.5.7.3.3`). Check these settings on the signing host. Leave
  `ELECTRON_BUILDER_OFFLINE` unset and verify the RFC 3161 timestamp on the signed files.
- Set `KOVAFORGE_PUBLIC_CERT` to the public certificate file. The packager and verifier check
  its subject, CA flag, extended key usage and validity dates. The app stores its SHA-256
  fingerprint. Compare it with the fingerprint from the signing host through a separate channel.
- Test trust on a separate disposable Windows VM. With approval, install only the public
  `.cer` in `Cert:\CurrentUser\Root` on the test machine or client. Never use
  `Cert:\LocalMachine\Root`. The signing tool searches certificate stores and can select
  a public copy before the one with the private key. Avoid a second copy on the signing host.
  Verify the store and key selection if that host also has a public copy.
- For rotation, verify the new public certificate and the first installer signed with it
  independently. Install both manually with approval, then remove the old trust entry.
  The existing app refuses a new signer. If the key is compromised, stop releases, remove the
  compromised certificate from each user's trusted roots and withdraw affected releases.
  Create a new key on a clean host and repeat the verified manual installation.
- Build from a reviewed release tree with an increased numeric `package.json` version.
  `electron-builder.kovaforge.cjs` sets `win.signExts: [".dll", ".node"]` (matching
  `electron-builder.windows-signing.yml`) so all bundled native `.dll` and `.node` binaries are
  signed alongside `OpenBot.exe`, helper executables, and the NSIS installer.
  Run `bun run dist:win --config electron-builder.kovaforge.cjs` under the signing account, then
  run `bun run verify:package:win --kovaforge` under a desktop or standard user context that trusts
  only the public `.cer` in `Cert:\CurrentUser\Root` (for example the desktop user account or
  disposable `kovaforge-test`, never under `KovaForgeSign`, where the private key lives in
  `Cert:\CurrentUser\My` and Authenticode root trust fails). `verify-windows-package.ts --kovaforge`
  enforces this desktop trust context check before verifying signatures. Neither command publishes a
  release.
- On Windows upgrades, close any running `OpenBot.exe` process and confirm it actually exits within
  a short grace timeout (5 to 10 seconds, default 8 seconds), force-stopping remaining process trees
  if the grace timeout expires, before installing or launching the upgraded binary (otherwise
  Electron's single-instance lock routes launch requests back to the old binary). Use
  `bun scripts/kovaforge-windows-upgrade.ts --installer <path>` (or the same stop-wait-force-verify
  sequence) and refuse to launch if a previous `OpenBot.exe` process still remains.
- Run `bun scripts/kovaforge-windows-update-e2e.ts` for the offline feed, builder `signExts`,
  desktop trust-context, clean process-exit, and signature refusal tests.
  On disposable Windows, check the replacement of a stock install, rejected signatures, a signed upgrade, reconnection
  and recovery with a profile backup before rollout. Windows must report a valid signature.
- The stable tag is `kf-win-X.Y.Z`. The KovaForge/openbot latest release needs
  `OpenBot-KovaForge-X.Y.Z-x64.exe`, its `.blockmap` and `latest.yml` from the same build.
  Do not mark unrelated releases as latest. A feed failure must leave the existing client installed.
- The client is called `OpenBot` and takes the upstream identity (Mike, 23 Dec 2026): app id
  `app.openbot.desktop`, install folder `%LOCALAPPDATA%\Programs\OpenBot`, profile
  `%APPDATA%\OpenBot`, cache `%LOCALAPPDATA%\openbot-updater` and `openbot://` links. It replaces
  a stock install in place and keeps its sign-in. Back up the profile first. Only the signing pin
  and the KovaForge/openbot feed tell the two apart. Keep default packaging unchanged.

## Fork features

A new fork setting comes with its `openbot-cli setting` support in `src/main/automation-settings.ts`, or
with a stated reason why not. A new server preference does not compile until it has an entry there.

Each fork change also gets a plain-language entry in `docs/fork/CHANGELOG.md` (what it does, status, and
whether it could go upstream as a pull request). Update its status when it merges and when it goes live.


- Header mode labels (`packages/ui/src/features/conversation/ConversationModeBadges.tsx`, `conversation-modes.ts`,
  `src/renderer/src/features/conversation/stores/conversation-modes-store.ts`, `conversation-modes-source.ts`):
  optional V10 capability `channel-model-families-status-v1` adds `/v1/channels/model-families`, readable by
  anyone who sees the channel, and the `free-reset-mode-changed` event. The server computes family availability;
  the UI never does. `ConversationModeBadges.test.tsx` checks each state.
- Free-reset mode and persistent settings (`src/backend/free-reset-mode.ts`,
  `src/main/free-reset-mode-preference-store.ts`, `src/main/team-api/route-free-reset-mode.ts`,
  `packages/contracts/src/ipc-free-reset-mode.ts`,
  `packages/contracts/src/team-protocol/free-reset-mode-v1.ts`,
  `src/renderer/src/features/servers/ServerFreeResetModeSetting.tsx`): optional V10 capability
  `free-reset-mode-v1` exposes live status, a Stop action (admin-gated), and two persistent server
  settings stored in `openbot-free-reset-mode-settings-v1.json` (no database migration, both default
  `true`): `overrideMixedModelFamilies` gates suspending `requireMixedModelFamilies` across
  `channelModelFamilyAvailability`, `ChannelHistory`, and `ChannelBoardService` while free-reset
  mode is active; `autoScheduleCrossModelReview` parks deduplicated `post-free-reset-review` Board
  cards (tagged `awaiting-mixed-models` and `free-reset-family:<family>`) for completed root tasks
  in channels with saved `requireMixedModelFamilies: true` and releases them once free-reset mode
  is `idle` and a different model family is available. `src/backend/free-reset-mode.test.ts` and
  `src/main/team-api/route-free-reset-mode.test.ts` check it.
- Board card notifications (`src/backend/channel-board-notices.ts`,
  `packages/contracts/src/team-protocol/board-notices-v1.ts`, `packages/team-client/src/board-notifications.ts`,
  `src/main/push-notifications.ts`, `src/main/renderer-forwarders.ts`, `src/main/team-api-server.ts`,
  `src/main/team-api/route-channel-board.ts`, `src/backend/agent-service.ts`): with no model turn, the host
  sends one `board-notice` event when a card starts, finishes, or moves to Needs you (failure, stopped,
  channel unavailable). `BoardNotices` compares snapshot phases in memory, so there is no migration: the
  first read after a start is a silent baseline, repeated reconcile passes add nothing, subtasks are not
  reported, and backlog or cancelled cards reset. Board and channel changes are checked as they happen.
  A confirmed cancellation does not send a notice for its temporary stopped state. Clients need the `board-notices-v1` capability, and each connection gets only cards of channels
  its member can see. The desktop shows the notice and a click opens the channel. Phone push uses the
  existing push path, so a tap only opens the app. The `boardNotifications` setting (default on) is in
  Settings > Notifications > This computer. It controls that computer only. Phone notices use the
  existing phone notification rules.
- Mobile Connect pairing for the Linux local daemon client (`src/main/remote-server-manager.ts`,
  `src/main/index.ts`, `scripts/default-server-e2e.ts`): `mobileConnectHost()` now accepts `server.id === this.#localDaemonServerId`
  alongside `webrtc-v2` and `#registeredThisComputerServers`, while keeping the owner-role, binding, and
  public-key fingerprint checks, and `selectedMobileHost` returns `null` rather than falling back to an
  embedded local host when no pairing host is available in `localDaemonClient` mode. This enables Settings >
  Mobile Connect > "+ Add phone" when the Linux desktop window connects over loopback HTTP to the background
  daemon (`includeLocalServer: false`). Removing the daemon server clears `#localDaemonServerId`.
  `scripts/default-server-e2e.ts` checks it.
- Linux local daemon auto-reconnection (`src/main/remote-server-manager.ts`,
  `src/main/remote-server-event-stream.ts`, `src/main/remote-server-store.ts`,
  `src/main/application-services.ts`, `scripts/default-server-e2e.ts`): `RemoteServerManager` accepts an
  optional `refreshLocalDaemonConnection` hook wired to `requestLocalDaemonConnection(localDaemonClient.socketPath)`.
  When the loopback event stream or `retryConnection` fails before opening (including stale ephemeral port
  `network/fetch`, port reuse protocol errors, or rotated-token `401`), it re-queries `POST /v1/local-connect`
  over the private `control.sock`, verifies `serverId`, `fingerprint`, `publicKey`, loopback `apiUrl`, and the
  signed `/v1/identity` proof, persists the updated `apiUrl` and sealed session token, and reconnects with a
  5-second max backoff cap. `scripts/default-server-e2e.ts` checks port change, token rotation, mismatched-key
  rejection, and startup-reload retry recovery.
- Linux desktop start beside the background service (`src/main/start.ts`, `src/main/start.test.ts`): After an update, `scripts/hosting/openbot-fork-switch` reports the desktop app as opened only when it stays up with a window.
  upstream's early hand-over to an open app exits when a live process holds `SingletonLock`. The fork's
  background service holds that lock without a window, so a start first asks the control socket. When a server
  answers for the same data folder, or `--connect-daemon` asks for it, the start goes on as a client. Keep this
  check when upstream changes `handOverToOpenApp`.
- Fork capabilities travel in one protocol 10 list entry
  (`packages/contracts/src/team-protocol/current.ts`). `kovaforge-caps-<hex>` is a bit mask over
  `TEAM_FORK_CAPABILITIES`, and stock peers ignore it. The capability list holds 256 entries and stock
  clients reject a longer one. Upstream v0.96.7 already uses all 256, so the entry then goes into the
  `absent` list, where stock peers ignore an unknown name too. A fork build from before this merge does not
  look there: it shows no fork features of a newer host until it is updated. Append a new fork capability at
  the end of that list and never reorder it. `src/backend/team-fork-capabilities.test.ts` checks the limit.
- Database migration numbers: the fork ships versions through 100. Version 94 is `board-outside-cards` and
  version 95 is upstream's `0091-thread-context-usage`. Version 100 is upstream's
  `0095-browser-proxy-every-profile`. Upstream file names keep their own number, so the
  number in a file name and its `version` can differ. `scripts/check-frozen-migrations.ts` therefore always
  reports the fork's numbers. A test that takes a migrated database back below version 94 must also drop
  `board_cards.external`, because that migration cannot run twice.
- The Team page texts of the fork are in `packages/i18n/src/messages/<language>/teamPage.ts` (keys
  `teamPage.*`), because upstream removed its own `team.ts` files.
- Optional Board `startAt` and quota-aware auto-scheduling (`src/backend/channel-board-scheduler.ts`,
  `src/backend/channel-board-store.ts`, `src/backend/channel-board-service.ts`,
  `src/backend/channel-management.ts`, `src/backend/channel-tools.ts`,
  `src/backend/agent/board-agent-tools.ts`, `src/main/automation-board.ts`,
  `src/main/automation-board-openapi.ts`, `packages/contracts/src/ipc-channel-board.ts`,
  `packages/ui/src/features/board/BoardPage.tsx`, `packages/i18n/src/messages/en/board.ts`,
  `packages/i18n/untranslated.json`, `src/renderer/src/preview/mock-openbot.ts`): zero-migration
  optional `startAt` (encoded as `""` in SQLite `start_at TEXT NOT NULL`, decoded to `null`). Never
  defaults omitted `startAt` to `now` in the Board form, agent tools, or imports; Backlog cards stay
  unscheduled (`startAt: null`, Start line hidden) until released. On release without an explicit
  `startAt` (or parent `startAt`), `computeAutoScheduleStartAt` starts immediately when idle, pushes
  past active channel quota holds (`quotaResetAt + 5m`), staggers 90 minutes same-channel and 30
  minutes cross-channel snapped up to 5-minute boundaries, pulls back inside `dueAt - 30m` when set
  (clamped `<= dueAt`), and staggers multi-card `awaiting-mixed-models` auto-release batches.
- Always-visible local message timestamps (`packages/ui/src/features/conversation/AgentSteps.tsx`,
  `packages/ui/src/features/conversation/styles/agent-steps.css`,
  `packages/ui/src/features/conversation/ChatMessageRow.tsx`,
  `packages/ui/src/features/conversation/styles/messages.css`,
  `packages/ui/src/features/conversation/threads/AgentThreadView.tsx`,
  `src/renderer/src/features/conversation/ConversationTimeline.tsx`,
  `src/renderer/stories/TraceWaterfall.stories.tsx`): shows local `message.time` (`opacity: 1`, muted,
  `font-variant-numeric: tabular-nums`, `datetime={message.createdAt}`) on every chat message regardless
  of `compactMessageActions`. Places the timestamp to the left of `AgentStepsDisclosure` when steps appear
  above the bubble (including standalone turn-steps rows and side threads), above the bubble for 1-on-1
  replies without steps and right-aligned above your own messages (outside `.message-action-row`), to the
  left of the author name for both agents and members in channels, and aligned in the message column on
  channel continuations, with no duplicate timestamps on hover or in `.message-action-row`.
- Idle cursor in the left panel (`src/renderer/src/styles/app-shell.css`,
  `src/renderer/src/features/sidebar/sidebar-idle-cursor.test.ts`): removes idle `cursor: grab;` from
  `.server-rail-server-item .server-rail-button` (falls back to `.server-rail-button`'s `cursor: pointer;`),
  changes `.sidebar-section-drag-handle, .sidebar-agent-item .agent-row, .sidebar-person-item .person-row`
  and `.agent-row.sidebar-pinned-row` from `cursor: grab;` to `cursor: default;` (keeping
  `touch-action: pan-y;`), and leaves `cursor: grabbing;` on active drag selectors.
- Dotted-line reporting links in the Team org chart (`packages/contracts/src/ipc-agent-reporting.ts`,
  `packages/contracts/src/team-protocol/agent-reporting-v1.ts`,
  `packages/team-client/src/team-admin-requests.ts`, `src/backend/agent/reporting-lines.ts`,
  `src/backend/agent-store.ts`, `src/backend/agent-service.ts`,
  `packages/ui/src/features/team/`): optional `style?: "dotted"` on `AgentPlacement` (`kind: "under"`
  only), omitted for solid links so existing records and older clients stay compatible. Persisted as
  optional `reportsToStyle: "dotted"` alongside `reportsToAgentId` with no SQLite migration; loop
  detection covers mixed solid and dotted links. `TeamChartEditor` offers both `Under <Name>` and
  `Dotted line to <Name>`; `TeamChart` orders solid reports before dotted reports under each manager,
  styles dotted trunks/branches/cards dashed with `data-branch-style` (`solid` | `dotted` | `mixed`),
  and shows `Dotted line to <Name>` on dotted cards.
- Post GitHub activity as the connected account, on by default
  (`src/main/github-connector-service.ts`, `src/main/github-connector-store.ts`,
  `src/backend/workflows/github-matching.ts`): the setting `postAs` is `account` or `app`. In `account`
  mode, writes use the user token, new commits use the account name and noreply address, and agents do
  not add the OpenBot co-author trailer.
- Board feed for outside tools (`src/main/automation-board.ts`, `automation-board-openapi.ts`,
  `automation-http.ts`, `automation-server.ts`, `src/backend/channel-board-service.ts`,
  `channel-board-store.ts`, `migrations/0090-board-card-sources.ts`): Board routes and a Board-only token
  in the Local scripts server. The dedupe keys, sources and activity are in side tables, so the migration
  can run again when upstream uses version 90. `src/main/automation-board.test.ts` checks it.
- Mirror stopped channel tasks on the Board, allow routine Backlog parking, and raise handoff cap
  (`packages/contracts/src/ipc-chat-channels.ts`, `src/backend/channel-service.ts`,
  `src/backend/channel-tools.ts`, `src/backend/channel-board-store.ts`,
  `src/backend/channel-board-service.ts`, `src/backend/agent-service.ts`): raises
  `CHANNEL_ASSIGNMENT_LIMIT` from `8` to `20`; lets scheduled routine runs call `channel_board_create`
  for unreleased Backlog cards only while rejecting `released: true` for all non-person tasks on both
  create and update; auto-mirrors paused/failed channel and routine tasks into `Needs you` on the Board
  with `submission_id = NULL` (no duplicate dispatch); deduplicates retry/cancel to top-most tasks with
  unique `operationId`s on `board-retry`; and syncs terminal `done`/`cancelled` outcomes by root task
  state across channel and Board. `src/backend/channel-mixed-models.test.ts` and
  `src/backend/channel-board-service.test.ts` check it.
- Send to channel with a message (`src/renderer/src/features/conversation/SendToChannelDialog.tsx`,
  `send-to-channel.ts`, `ConversationTimeline.tsx`,
  `src/renderer/src/features/channels/send-to-channel-targets.ts`, and the `chat.sendToChannel.*` i18n keys):
  renderer only. It sends the normal channel `send` command. `SendToChannelDialog.test.tsx` checks it.
- Mixed model family deferral and agent Board tools (`packages/contracts/src/ipc-chat-channels.ts`,
  `packages/contracts/src/team-protocol/channel-mixed-models-v1.ts`,
  `src/backend/channel-model-families.ts`, `src/backend/channel-tools.ts`,
  `src/backend/channel-management.ts`, `src/backend/channel-board-service.ts`,
  `src/backend/channel-service.ts`, `src/backend/channel-history.ts`,
  `src/renderer/src/features/channels/ChannelEditor.tsx`,
  `src/renderer/src/features/channels/channels-controller.ts`,
  `src/renderer/src/features/channels/channels-context.tsx`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `src/renderer/src/features/servers/server-capabilities.ts`): optional V10 capability
  `channel-mixed-models-v1` carries `requireMixedModelFamilies?: boolean` (default `true` when
  omitted via `channelRequiresMixedModelFamilies`) across local, desktop remote, and web clients.
  Adds channel-scoped tools `channel_board_status`, `channel_board_create` (person-started tasks
  and routine Backlog parking), and `channel_board_update` (edits unreleased Backlog cards in this
  channel, or marks unreleased Backlog and not-yet-dispatched Scheduled cards complete with
  `completed: true`). Unreleased Backlog cards
  tagged `awaiting-mixed-models` automatically release when at least two model families are available
  or when the setting is turned off (reconciled on `processDue`, setting change, usage-limit release,
  and account/credential changes); manual Backlog cards without that tag are untouched.
  `UsageLimitGate.quotaHold` decides availability: a quota limit or quota failure on one Antigravity
  Gemini model also holds idle agents on the models that share its quota. A return model stays held
  until `ModelRecovery` reads its quota.
  `src/backend/channel-mixed-models.test.ts` checks the family helper, setting, tools, and auto-release.

- Computer Use driver: retired on v0.97.0. Upstream now pins `cua-driver` 0.87.0 in
  `native-runtime.lock.json`, which includes `trycua/cua#10135` (Hyprland session lookup after a
  compositor restart), so the fork's `native-runtime.fork.json` override and `scripts/cua-driver-fork.ts`
  hook were removed. All targets use the upstream pin directly.

- Atomic commits rule (`src/main/atomic-commits-preference-store.ts`, `src/main/team-api/route-atomic-commits.ts`,
  `packages/contracts/src/ipc-atomic-commits.ts`, `packages/contracts/src/team-protocol/atomic-commits-v1.ts`,
  `src/renderer/src/features/servers/ServerAtomicCommitsSetting.tsx`): a server setting that lists GitHub
  owners whose repositories need atomic commits. The default list is empty, and then nothing is added. When it
  is not empty, every agent receives one rule in an `<openbot_commit_rules>` block (`commitRuleUpdate` in
  `developer-instructions.ts`, delivered by `TurnContext`). A change unloads the agent threads, so the next
  turn receives it without a new provider session. Set it in Server settings > Agents > Atomic commits.
  Optional capability `atomic-commits-v1`; only an admin can read or change it. Owner names are checked on
  write and on read of `openbot-atomic-commits-v1.json`, because they go into agent instructions. It tells
  agents what to do and does not block a commit. It is part of the server preferences in the configuration
  backup.

- Server settings in `openbot-cli` (`src/main/automation-settings.ts`, `src/main/automation-server.ts`,
  `src/main/cli-settings-preference-store.ts`, `src/main/team-api/route-cli-settings.ts`,
  `packages/contracts/src/team-protocol/cli-settings-v1.ts`,
  `src/renderer/src/features/servers/ServerCliSettingsSetting.tsx`, `resources/cli/openbot-cli.mjs`): an
  allow-list behind its own server switch (on by default, stays off if the saved file cannot be read,
  capability `cli-settings-v1`) and its own token. Left out on purpose: `boardNotifications` (kept by
  each computer's app, not by the server; Board
  notices and Board auto-scheduling have no server setting), GitHub "Post as" and Mobile Connect
  (sign-in), Team reporting lines (per agent), Ballast mode (`openbot-ballast-settings-v1.json`,
  managed via Server settings while Auto rolls out), and everything that `docs/automation.md` lists
  as never changed. `src/main/automation-settings.test.ts` checks it.
- Private GitHub configuration backup (`src/main/config-sync-*.ts`, `src/main/team-api/route-config-sync.ts`,
  `packages/contracts/src/ipc-config-sync.ts`, `packages/contracts/src/team-protocol/config-sync-v1.ts`,
  `src/renderer/src/features/servers/ServerConfigSyncSetting.tsx`, `scripts/config-sync-e2e.ts`): optional
  capability `config-sync-v1` (fork only, like `agent-reporting`). The owner nominates a repository URL, a
  folder and a branch in Server settings; nothing is hardcoded and it is off by default. The service
  builds a deterministic allowlisted snapshot (server preferences, agent and channel settings including
  reporting line, extra and excluded folders, provider account references, skill ids, flow positions,
  workspace instructions and webhook definitions without URL or secret; integration and plugin settings,
  sidebar, workflows, and allowlisted policy and owner desktop preference files in
  `config-sync-preferences.ts`, scrubbed of secret-named keys, volatile timestamps and every member but
  `owner`) with no timestamps, refuses any file in which `toSecretSafeValueIgnoringShortSavedValues` finds a secret (`tokens` in a context compaction size is a size, numbers are checked as
  text, a plain number after a token limit name such as `max_tokens` is not a secret, short `< 8`-char `allowShort` saved Vault values do not cause substring collisions on paths or prose while labeled short secrets and all `>= 8`-char saved secrets still block, and text in braces that is not JSON counts only when a rule finds a secret in it or it names a header
  or a secret pair), and pushes through the
  GitHub REST Git Data API with the GitHub connector's token (`repositoryTokens`). It requires
  `private: true` and `visibility: "private"`, pins the repository id before the first write and keeps it
  across retries, drops a result that finishes after the target changed (generation guard, checked before
  the tree, commit and ref writes), commits atomically with `force: false` (3 attempts, then `conflict`), and only creates, updates
  or deletes files under `<folder>/settings/` listed in its own manifest. Changes settle for 2 minutes
  (15 maximum, 10 minutes between commits); an identical hash is skipped. Team API routes
  `/v1/admin/host/config-sync`, `/update` and `/sync` are owner only. State lives in
  `openbot-config-sync-v1.json`. Run `bun run test:config-sync`.
  When a backup stays failed or blocked for more than 24 hours, the service emits a failure notice
  to the server owner through the existing owner notification channels and level/rule settings
  (`src/main/config-sync-notifications.ts`, `src/main/push-notifications.ts`,
  `packages/i18n/src/messages/*/notification.ts`), with the plain reason and where to fix it
  (never the suspected secret itself). It repeats at most once every 24 hours while failing and
  sends one recovery notice when the backup works again. Failure timestamps (`failingSince`,
  `lastFailureNotifiedAt`, `failureNotified`) are persisted in `openbot-config-sync-v1.json`.

- Failed channel tasks (`src/backend/channel-service.ts`, `src/backend/agent-service.ts`,
  `src/backend/agent/drain-scheduler.ts`, setting "When a channel task fails" in Server settings):
  continue on each automatic backup model of the agent in order (an agent with no backups continues
  once), then reassign only to ready members (`memberReady`), then ask. Each continue marks the failed
  model as failed for 10 minutes (`UsageLimitGate.failed`) when the turn did not already mark it; other
  agents with automatic backups on that model skip it too. `AgentService` keeps the chosen backup for
  10 minutes (`#backupChains`): the move goes to it before any pool account move, and the agent does not
  go back to its own model while the chain runs. The next backup is always after the current one in the
  order. Since v0.96.5 channel routing uses upstream's failover: a limited or failed lead moves to its
  automatic backup, and a ready member's model routes when the lead has none. The fork keeps the
  `routingReady` hook, so the task stays queued instead of permanently paused when no model is ready. Channel deliveries that fail start with
  `ProviderModelNotOfferedError` or `ProviderModelLimitedError` fail over in place when a backup is
  ready. Stale-session `NOT_FOUND (code 404)` rotates the broken provider session once
  (`resetSession` -> `ThreadLifecycle.dropRefusedProviderSession`) before failing over to automatic
  backups without consuming backup budget, and start failures rotate the session and retry up to
  twice automatically.
  `channel-task-recovery-e2e.ts` and `backup-model-failover-e2e.ts` check this. The setting rides on the
  optional `channelTaskRecovery` field of `host-turn-limits-v1`. The desktop and web clients show it.
  The mobile app does not: this fork ships no mobile build, and a store app ignores the field.
- Announce-only channel turns (`src/backend/channel-service.ts`, `src/backend/channel-history.ts`): a
  channel turn that completes with a short answer (600 characters at most) that only promises work
  (`leavesWorkUndone`), with no `channel_result` and no subtask, continues the task once with the same
  agent instead of completing it. The next assignment says the last turn stopped before its work. Some
  models (seen with Gemini Helium on Antigravity) send the opening line without its tool call, and the
  provider ends the turn. When the turn trace shows that no tool ran, a last sentence that says work is
  starting (`announcesAStart`: "I'm taking over ...", "I am picking this up ...", with no reason given) counts too. Once per task and
  request. The second such turn fails the task as stalled: the channel shows it, and a `send_to_channel`
  sender gets "blocked", not the opening line. `channel-task-recovery-e2e.ts` checks this.
- MiniMax Token Plan limits (`src/backend/minimax-usage.ts`): a Pi agent on `minimax/*` waits for the
  plan reset, which OpenBot reads from MiniMax with Pi's key. The usage limit gate waits 60 s past a
  reset (upstream 30 s).
- Restart continuation (`src/backend/agent/boot-recovery.ts`, `src/backend/mailbox-store.ts`,
  `src/backend/channel-service.ts`, `src/backend/agent/delivery-content.ts`): when an OpenBot restart
  stops a turn in an agent's own chat, a side task, a teammate request, or a channel task,
  `BootRecovery` queues the delivery again (at most 3 times in 5 minutes) with captured work steps and
  a warning to check state-changing commands first. Routine runs, external messaging turns, closed or
  changed tasks, turns that wait on a question or UI card, and turns with an in-flight or uncertain
  NEAR payment do not continue. `scripts/restart-continuation-e2e.ts` checks this.
- Workflow resume and automatic retry (`src/backend/workflows/workflows.ts`,
  `src/backend/workflows/workflow-retry.ts`, `src/backend/agent/routine-scheduler.ts`): after a restart,
  a running `llm` or `condition` step runs again (once in each process), and a running agent step of a
  running workflow run continues through restart continuation. A step that fails for a passing reason
  (`llm` and `condition`: provider busy, offline, usage limit, time-out, model failed or interrupted;
  `agent`: hand-off failed) gets a new attempt with request id `auto-retry:<failed step id>` after 5,
  20 and 80 minutes, at most 3 in a row. No schema change: the chain is counted from the request ids.
  Picture, output and agent steps that ran are not retried by themselves. The step shows `retryAt`
  (optional on `WorkflowStep` and on the `workflows-v1` step codec). `scripts/workflow-resume-retry-e2e.ts`
  and `scripts/restart-continuation-e2e.ts` check this.
- Task worktrees (`src/backend/agent-tasks/task-worktrees.ts`, `src/backend/command-sandbox.ts`,
  `src/backend/agent-tasks/agent-tasks.ts`, `src/backend/agent/delivery-content.ts`): `start_task` takes an
  optional `repository`. OpenBot runs `git worktree add -b openbot/task-<id> <workspace>/worktrees/<task id>`
  with the hooks folder, config hooks of the events these commands fire (`hook.<event>.enabled=false`),
  fsmonitor, protocol transports, pager, auto gc and relative worktree paths turned off. For an agent limited
  to its folders every git call runs in a command sandbox (`command-sandbox.ts`: bubblewrap on Linux, the
  `sandbox-exec` profile on macOS, refused elsewhere). On Linux: read-only root, empty `/tmp` and `/run` (no
  host sockets such as the D-Bus bus), new net, pid, ipc and user namespaces with nested ones disabled,
  excluded folders hidden by their real path, the repository re-bound read-only, and
  writable only the repository's real git common dir and `<workspace>/worktrees`, both refused if a link. The repository top level
  and its git common dir must both be inside the agent's writable folders and outside excluded ones, so a
  `.git` file that points elsewhere is refused. The `worktrees` and task folders must be real folders (no
  links) at the expected real path, `.git` a small regular file whose `gitdir` points back to it. On close
  or delete the worktree and branch go only when `git status` is clean and no commit of the branch is
  missing from every other branch, remote branch and tag (refs on stdin); removal never forces. No schema
  change. Channel tasks do not get worktrees yet. `scripts/task-worktrees-e2e.ts` checks this.
- Team page (`packages/ui/src/features/team/`, `src/renderer/src/features/team/TeamPage.tsx`): a Team entry in
  the side rail just above Usage, pinned by default, also in global search. It lists every agent of the
  server with its model, provider account and effort, the quota left on that account for that model (the
  model's own pool where a provider has several), whether it is working, idle, at a usage limit or on a backup
  model (and the model it returns to), the model of its next turn, and its backup models with their quota.
  Desktop only: the web client rail does not wire it yet, and the phone app's drawer is built into the App
  Store app. The list reads the agent list, provider accounts, account usage, turn
  state, and per-agent backup settings on joined servers (`getAgentBackupModels`) when the viewer administers
  the server, hiding backups and account quota when those admin reads are unavailable. `bun run test:team-page`
  checks this.
- [Team org chart](docs/proposals/OBIP005-team-org-chart.md) (live). Each server stores its own
  chart in the existing agent records. Owners and admins can edit it. Reporting lines grant no access.
  A desktop on a joined server uses the fork-only, optional V10 capability `agent-reporting`. Without
  it, the Team page keeps the list. With it, the chart refreshes on open, focus, reconnect and server
  changes. Each desktop keeps its own Chart or List choice.
  Two accepted limits apply. After demotion, an account session can retain its former role until the
  next directory sync. A missing manager leaves direct reports in Unplaced. Restoring the same agent
  with its saved link reconnects it to its former manager. Reports that still point to its ID reappear
  under it. A new agent with the same name has a different ID.
  Run `bun run test:agent-reporting` and `bun run test:agent-reporting-api` for the host checks.
  Run the desktop checks on Linux. Choose unused instance IDs (the examples use 8153 and 8154).
  The fixture launcher prepares a local account database and separate desktop profiles. It uses the
  repository's fake Codex.
  In one terminal, prepare and start the standalone fixture:

  ```sh
  bun scripts/team-org-chart-e2e-support.ts --instance=8153 --prepare
  bun scripts/team-org-chart-e2e-support.ts --instance=8153 --launch=app
  ```

  When the desktop opens, run `bun run test:team-org-chart --instance=8153 --allow-mutations`
  in another terminal. Stop the fixture launcher with Ctrl+C when the check finishes.

  For the joined check, prepare a different fixture in the first terminal and start both desktops:

  ```sh
  bun scripts/team-org-chart-e2e-support.ts --instance=8154 --prepare
  bun scripts/team-org-chart-e2e-support.ts --instance=8154 --launch=test-client
  ```

  Run the sync phase when both windows open:

  ```sh
  bun run test:team-org-chart-joined --host=8154 --client=8154 --phase=sync --allow-mutations
  ```

  Stop the launcher with Ctrl+C and wait for it to exit. Start it again with the same
  `--instance=8154 --launch=test-client` arguments and wait for both windows. Keep the same fixture
  data. Then run the second phase:

  ```sh
  bun run test:team-org-chart-joined --host=8154 --client=8154 --phase=after-restart --allow-mutations
  ```

  The second phase checks both fresh desktop processes, reads the saved chart and removes the eight
  synthetic agents. Stop the launcher after it finishes. The two phase reports are in separate
  directories under `.openbot-build/obip005/slice4/8154/`.
- Display-only fork version suffix (`scripts/fork-version-suffix.ts`, `src/main/fork-version.ts`,
  `electron.vite.config.ts`, `packages/contracts/src/release-version.ts`): `electron-vite` injects
  `__OPENBOT_FORK_VERSION_SUFFIX__` at build time as `+kovaforge.<N>`, where `<N>` is the first-parent
  commit count from the merged upstream tag `v<package.json version>` to `HEAD` (`""` on a stock tag, or
  overridable via `OPENBOT_FORK_VERSION_SUFFIX`). `package.json` stays on upstream's plain `X.Y.Z` so
  automatic merges, Windows auto-updater SemVer checks, PE `ProductVersion` verification, minimum-version
  checks and analytics stay unchanged. The optional `versionSuffix` field rides on `AppInfo`,
  `UpdateStatus`, and `HostUpdateStatus` (`host-update-v1`) so Settings -> Updates, Server Settings ->
  Updates, update status details and the macOS menu bar show `X.Y.Z+kovaforge.<N>`. Run
  `bun scripts/fork-version-suffix-e2e.ts`.
- Never-disabled Send during reconnect and `server-scope` self-healing
  (`src/renderer/src/features/servers/server-scope.tsx`,
  `src/renderer/src/features/servers/server-scope-state.ts`,
  `src/renderer/src/features/conversation/composer-send-readiness.ts`,
  `src/renderer/src/features/conversation/conversation-scope.ts`,
  `src/renderer/src/features/conversation/ConversationComposer.tsx`,
  `src/renderer/src/features/conversation/ConversationView.tsx`,
  `src/renderer/src/features/conversation/WorkspaceConversation.tsx`,
  `src/renderer/src/features/conversation/WorkspaceDirectConversation.tsx`,
  `src/renderer/src/features/conversation/stores/composer-actions.ts`,
  `src/renderer/src/features/channels/channel-send.ts`,
  `src/renderer/src/features/channels/channel-conversation.tsx`,
  `src/renderer/src/features/channels/WorkspaceChannelConversation.tsx`,
  `packages/ui/src/features/conversation/DirectConversation.tsx`):
  `readWorkspace` tracks active load ownership via `createWorkspaceLoadCoordinator`, clears stale
  `connection.loading` on early exits or superseded loads, triggers a bounded refresh when
  `connectionSequence` advances mid-flight, and self-heals if recovery settles `online` with an
  unloaded sequence. Across Channel, Agent, and Direct chats, the Send button and submit shortcuts
  stay enabled during `starting`/`restarting` and when `connectionReady` is false (while keeping real
  guards such as archived channels, active uploads/submits, voice capture, and required provider
  updates); sending while unloaded nudges a non-blocking reconnect alongside the real send call.
- Pop-out channel windows (`packages/contracts/src/ipc-app-auth.ts`, `src/main/main-window.ts`,
  `src/main/renderer-forwarders.ts`, `src/preload/index.ts`,
  `packages/ui/src/features/sidebar/SidebarChannelContextMenu.tsx`,
  `src/renderer/src/WorkspaceShell.tsx`, `src/renderer/src/features/channels/`): Right-clicking a
  channel in the sidebar offers **Open in new window** and shows an open-in-window badge while that
  channel window is open. The main process opens or focuses a secondary window
  (`?window=channel&server=<serverId>&channel=<channelId>`) and registers its server ID alongside chat
  windows so remote live sync continues when the main window switches servers. The renderer pins the
  middle pane to that channel, syncs `document.title` to the channel name, closes the window if the
  channel is deleted or archived, keeps main-window `localStorage` selection separate, skips unrelated
  channel prefetching, and opens clicked agents in their own chat window.
- The new English strings are listed in `packages/i18n/untranslated.json`; keep them there on merges.
- Agent Board autopilot tools (`board_list`, `board_create`, `board_update`, `src/backend/agent/board-agent-tools.ts`,
  `src/backend/agent/openbot-tool-router.ts`, `src/backend/routine-store.ts`,
  `src/backend/channel-routine-scheduler.ts`, `src/backend/channel-service.ts`, `src/backend/agent-service.ts`):
  Zero-migration agent tools reusing `board_card_sources` (`dedupeKey` idempotency) so channel leads can list and
  schedule Board cards during a local person turn or a genuine scheduled routine run (or a test run of a
  schedule-triggered routine). Excludes webhook routines, script runs, workflow/routine-flow handoffs, woken waits,
  and delegated channel-routine subtasks (`part="member"`). Rejects `released: true` with `awaiting-mixed-models`
  and rejects `board_update` on cancelled, completed, or already-dispatched cards. Both `board_update` and
  `channel_board_update` accept `completed: true` to atomically mark a non-cancelled, not-yet-dispatched Backlog
  or Scheduled leaf card complete (`status: "done"`), clearing `released`, `startAt`, and `awaiting-mixed-models`
  and rolling up parent completion when all required subtasks are done; scheduled cards require a local person
  turn or the channel lead's scheduled routine, and `external: true` cards require a local person turn only.
  One dispatched case is allowed: the channel lead, in any turn that is not external, completes a
  `channel-stopped` card with only stopped, completed or cancelled tasks, and nothing queued, running or waiting
  anywhere in their task trees, because the cancel reaches the whole tree (`canLeadCloseStopped`). The
  `lead-closed` tag stops reconciliation from deriving the card's status from its cancelled tasks.
- Waiting cards stay open after a message (Mike, 2026-12-28). `ask_ui` cards, `ask_user` and Claude
  `AskUserQuestion` questions and API key forms are no longer closed by a new message
  (`staysOpenAfterMessage` in `src/backend/agent/attention-registry.ts`). The agent is told that the
  message is no answer and no approval. A card with the same title or header replaces it. Cards that do
  their action on the press (email sends, thread archive), timed cards, location and health cards, plan
  approvals, permission choices and questions of providers that cannot receive a note still close as
  upstream does. A bar above the composer shows a card that is out of view
  (`packages/ui/src/features/conversation/WaitingCards.tsx`), and typed text then stays a message.
- Cards that are done go away (Mike, 2027-01-01, OBIP030). An API key form has "Get it for me", which
  closes it and asks the agent to get the key (`RespondToPromptInput.handOver`, refused for teammates and
  automatic responders). `openbot.close_card` lets an agent close its own card of the kinds that stay open,
  and never counts as an answer. A key form closes when the asking agent can read a new value for that name
  (`closeSavedKeyForms`, fed by `VaultService.onPersonSavedApiKey`, `save_api_key` and other forms).
- Typed text that answers a card says so (Mike, 2026-12-28). While the text in the composer would be
  the answer to a question card, a notice above the composer says which question it answers and, on
  the last one, that the card is sent (`ConversationComposer.tsx`).
- Hide empty sidebar categories per member (`src/main/team-api/member-sidebar.ts`,
  `src/backend/sidebar-layout-store.ts`, `src/main/team-api-server.ts`,
  `src/main/team-api/route-sidebar-folders.ts`, `src/main/team-api/route-agents.ts`,
  `src/main/team-api/sync-collections.ts`, `src/main/watch-relay-commands.ts`):
  Non-admin members receive a sidebar category only when the sidebar lists a visible agent or channel
  in it or nested beneath it, or when the member created it and it holds no hidden chat (creator IDs
  are stored in an optional `creators` map in `sidebar-layout.json` version 2 and never leave the
  host). Filtering runs on the server for folder reads, folder and legacy action replies, legacy
  layout reads, profile save/duplicate replies, sync (`sidebar-layout.v1`), `sidebar-folders-changed`
  and `sidebar-layout-changed` events, and watch relay snapshots. Access changes, hidden-agent changes,
  and assigned channel membership or archive changes resend the layout. Member mutations are checked
  and translated (`move` steps, `nest`, `assign`, `move-agent`, `delete`) against the full layout so
  hidden categories and chats stay intact. E2E test: `scripts/member-sidebar-e2e.ts`.
- Never show a full email address as a message sender name, and let admins set a member's server name
  (`packages/contracts/src/ipc-member-name.ts`, `packages/contracts/src/validation.ts`,
  `packages/contracts/src/ipc-team-host.ts`, `packages/contracts/src/ipc-server-audit.ts`,
  `packages/contracts/src/team-protocol/member-display-name-v1.ts`,
  `packages/contracts/src/team-protocol/server-audit-v1.ts`,
  `packages/contracts/src/team-protocol/v8-base-adapter.ts`,
  `packages/contracts/src/team-protocol/v8-adapter.ts`,
  `packages/contracts/src/team-protocol/v8-webrtc-adapter.ts`,
  `packages/contracts/src/team-protocol/http-codecs.ts`, `src/main/team-webrtc-host-peer.ts`,
  `packages/contracts/src/team-protocol/current.ts`,
  `packages/contracts/src/team-protocol/optional-routes.ts`,
  `packages/ui/src/features/team/TeamPersonAvatar.tsx`,
  `packages/ui/src/features/servers/ServerAuditLog.tsx`,
  `packages/ui/src/features/settings/SettingsProfileTab.tsx`,
  `src/main/team-store.ts`, `src/main/server-audit-store.ts`,
  `src/main/host-service.ts`, `src/main/team-api/request-helpers.ts`,
  `src/main/team-api/route-team.ts`, `src/main/team-api/route-member-display-name.ts`,
  `src/main/team-api/sync-logs.ts`, `src/main/team-api-server.ts`,
  `src/main/remote-team-decoding.ts`, `src/main/remote-team-directory.ts`,
  `src/main/ipc/server-inputs.ts`, `src/main/automation-server.ts`,
  `src/preload/team-decoding.ts`, `resources/cli/openbot-cli.mjs`,
  `src/renderer/src/features/servers/ServerMembersSection.tsx`,
  `src/renderer/src/features/servers/server-settings.tsx`,
  `src/renderer/src/features/servers/server-capabilities.ts`,
  `src/renderer/src/features/settings/SettingsModal.tsx`,
  `src/renderer/src/features/web-client/web-runtime.ts`,
  `src/renderer/src/features/web-client/web-server-settings.ts`,
  `src/renderer/src/features/web-client/WebAccountSettings.tsx`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `src/backend/agent-service.ts`, `src/backend/agent/conversation-reader.ts`,
  `src/backend/agent/history-tools.ts`,
  `src/backend/agent/message-pins.ts`, `src/backend/agent/delivery-content.ts`,
  `src/backend/agent/side-question.ts`, `src/backend/agent/openbot-tool-router.ts`,
  `src/backend/channel-store.ts`, `src/backend/channel-service.ts`,
  `src/backend/channel-board-service.ts`, `src/main/application-services.ts`,
  `apps/mobile/src/features/servers/model/use-server-audit.ts`,
  `apps/mobile/src/features/servers/screens/server-audit-screen.tsx`,
  `packages/i18n/src/messages/en/mobile/server.ts`):
  One shared helper (`memberDisplayName`) picks the member's server name set by an owner or admin
  first, then their account display name, then a short readable name from the local part before `@`
  (drops a leading `op_` prefix, turns separators into spaces, capitalises words), falling back to
  `"Team member"` when nothing readable remains. The optional `serverDisplayName` field is stored
  alongside the account name in `openbot-team-server-v2.json` and is never overwritten by sign-in or
  account sync; older data files without it load, and older builds still open the file. Owners and
  admins can set, change, or clear it in Server settings > Members (validated with the same
  `validateProfileName` checks as display names; owners cannot be renamed; members cannot rename
  others; every change is written as `member-renamed` to the server audit log). The effective name
  is returned in the existing `name` field for mobile clients, and members see their server name in
  their own Profile settings. Also adds `openbot-cli member list` (id, role, name; no email) and
  `openbot-cli member set-name <member> <name>` (empty name clears) behind the existing "Command line
  settings" switch and `settings-token` (name only; roles, invites, access, and removal stay out of
  reach). Existing direct chat messages, search results, references, `uiBlock.state.respondedBy`
  entries, message pins, channel messages, previews, Board cards (including older Backlog cards
  released later), presence snapshots, sync logs (including `local-user:` owner IDs), and agent
  prompts/history resolve the current name by member ID on read without rewriting stored messages.
  Member management screens keep showing email addresses. Tests:
  `src/main/team-api/member-display-name.test.ts` and `src/main/automation-settings.test.ts`.
- Run channel requests on the requester's own computer in the channel
  (`src/backend/agent/channel-computer-handoff.ts`, `src/backend/agent/computer-handoff-card.ts`,
  `src/backend/agent/openbot-tool-router.ts`, `resumeComputerRequest` in `src/backend/channel-service.ts`).
  Mike asked for this on 2026-12-31: work started in a channel continues in that channel. The consent is
  Keep working on my request (`continueAgentIds`). When one person made the request and allowed the agent
  on a connected computer of their own, `user_computer` runs in the channel task with no card. Otherwise
  one card asks that person: Work here in this channel (adds the agent to that setting), Continue
  privately, or Do not use my computer. Another member, a request with several people, and agent work that
  does not come from that person's request get `IN_CHANNEL`. A subtask that another agent delegated from that
  person's request can use the computer, with the wording of that agent. Permission is read on each call, the client's approval cards stay, and the usage log marks
  these calls with `channel`. When the computer is offline, the request waits up to 7 days in
  `openbot-channel-computer-handoffs-v1.json` (`channelWaits`) and then runs as a new task in the same
  channel. Tests: `scripts/client-computer-e2e.ts` (`scripts/client-computer-channel-checks.ts`) and
  `src/backend/agent/channel-computer-consent.test.ts`.
- The Continue privately choice of that card moves the request to a private direct chat thread
  (`src/backend/migrations/0096-private-agent-threads.ts`,
  `src/backend/agent/channel-computer-handoff.ts`,
  `src/backend/agent-threads/private-thread-visibility.ts`,
  `src/backend/agent/client-computer-tools.ts`, `src/backend/agent/openbot-tool-router.ts`,
  `src/backend/agent-service.ts`, `src/backend/channel-service.ts`,
  `src/backend/openbot-database.ts`, `src/backend/database/storage-usage-queries.ts`,
  `src/backend/storage-usage.ts`, `src/main/team-api-server.ts`,
  `src/main/team-api/route-agent-threads.ts`, `src/main/team-api/route-media-approval-choice.ts`,
  `src/main/team-api/route-message-pins.ts`, `src/main/ipc/agent-handlers.ts`,
  `src/main/ipc/attachment-handlers.ts`, `src/main/ipc/storage-handlers.ts`,
  `src/main/watch-relay-commands.ts`, `src/main/watch-widget-push.ts`,
  `src/main/live-activity-push.ts`, `src/main/push-notifications.ts`):
  It applies only when the person chooses it. When a channel task started by a
  single person's message calls `user_computer` for an agent they may chat with, the call moves
  nothing. OpenBot shows an approval card in the channel (`src/backend/agent/computer-handoff-card.ts`,
  the `requester` field of `SurfacedUiBlock` in `src/backend/agent/attention-registry.ts`). Only that
  person can answer it; other members, admins, teammates, and timers are refused. After they approve,
  OpenBot checks their access again and continues their original request in a private side thread
  (`private_member_id`, migration 96) that they own. If they decline, the work stays in the channel and
  the task does not ask again; an unanswered card moves nothing. Non-user deliveries, scripts, reminders, routines, messaging-origin turns, multi-member
  work, and outside-board authors never trigger it. The channel shows only one short line with a
  link only that person can open and a detail-free done/failed note later; computer names, paths,
  output, and files stay out of the channel. If the person's computer is offline or sharing is off,
  one note in the private thread names the switch and waits up to a limited window to continue when
  it connects. Private threads, their attachments (strictly matched on compound `thread-message`
  keys), storage usage entries, waits, shared-memory mutations, pins, approvals, media/credit
  holds, runtime snapshots (`work`, `backgroundWork`, `failedTurns`, `subagentTurns`, and uncached
  per-viewer broadcasts), Watch commands, notifications, and local IPC handlers are scoped to the
  owner only. Tests: `src/backend/agent/channel-computer-consent.test.ts` and
  `scripts/client-computer-e2e.ts`.
- Read-only Computers page (`packages/contracts/src/ipc-computers.ts`,
  `packages/contracts/src/team-protocol/team-computers-v1.ts`,
  `packages/contracts/src/team-protocol/client-computer-v1.ts`,
  `packages/contracts/src/team-protocol/current.ts`,
  `packages/contracts/src/team-protocol/optional-routes.ts`,
  `packages/i18n/src/messages/en/computers.ts`,
  `packages/ui/src/features/computers/ComputersPanel.tsx`,
  `packages/ui/src/features/computers/computers.css`,
  `packages/ui/src/features/window/PageRail.tsx`, `src/main/client-computer-seen-store.ts`,
  `src/main/machine-identity.ts`, `src/main/tailscale-status.ts`,
  `src/main/team-computers-service.ts`, `src/main/team-api/route-team-computers.ts`,
  `src/main/client-computer-client.ts`, `src/main/client-computer-hub.ts`,
  `src/main/team-api-server.ts`, `src/main/team-api/dependencies.ts`,
  `src/main/application-services.ts`, `src/main/host-service.ts`,
  `src/main/ipc/agent-admin-handlers.ts`, `src/main/index.ts`, `src/preload/index.ts`,
  `src/renderer/src/features/computers/ComputersPage.tsx`,
  `src/renderer/src/features/computers/WebComputersPage.tsx`,
  `src/renderer/stories/Computers.stories.tsx`):
  Adds a one-click **Computers** page in the sidebar rail (desktop and web client) grouped into
  Shared with agents, This server, and Other devices on our network. Uses capability
  `team-computers-v1` packed in slot 10 of `kovaforge-caps-*` so older peers ignore it and the
  protocol 9 baseline stays within 256. The server enforces visibility: owners see all shared
  computers plus Tailscale network peers (`tailscale status --json`, cached and omitted when
  unavailable); members and non-owner admins see only their own shared computers, never the network
  group, and never `home`, `shell`, or other members' `computerUse` flags. Shared computers that go
  offline stay listed across server restarts in a bounded seen-computer store without storing home
  paths or making offline devices reachable. Separate client and server profiles on the same host
  merge into one server card using a SHA-256 hash of the OS machine ID that is never returned or
  persisted (`isServerMachine: true` only). Shared-by labels prefer the admin-set
  `serverDisplayName`, skip full email addresses, and render `Shared by you` on the viewer's own
  cards. Tests: `src/main/team-computers.test.ts` (10 tests).
- Opt-in share a computer with the server owner (`src/main/client-computer-policy-store.ts`,
  `packages/contracts/src/team-protocol/team-computers-v1.ts`,
  `packages/contracts/src/team-protocol/current.ts`, `packages/contracts/src/ipc-computers.ts`,
  `packages/contracts/src/ipc-endpoints.ts`, `packages/i18n/src/messages/en/computers.ts`,
  `packages/i18n/src/messages/en/error/team.ts`,
  `packages/ui/src/features/computers/ComputersPanel.tsx`,
  `packages/ui/src/features/computers/computers.css`,
  `src/backend/agent/client-computer-tools.ts`, `src/backend/agent/delivery-content.ts`,
  `src/backend/agent/drain-scheduler.ts`, `src/backend/agent-service.ts`,
  `src/main/client-computer-hub.ts`, `src/main/team-computers-service.ts`,
  `src/main/team-api/route-team-computers.ts`, `src/main/team-api-server.ts`,
  `src/main/team-api/dependencies.ts`, `src/main/ipc/agent-admin-handlers.ts`,
  `src/main/application-services.ts`, `src/preload/index.ts`,
  `src/renderer/src/features/computers/ComputersPage.tsx`,
  `src/renderer/src/features/computers/WebComputersPage.tsx`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `src/renderer/src/preview/mock-openbot.ts`):
  Adds a host-side, off-by-default `shareWithOwner` toggle per shared computer (stored in
  `openbot-computer-sharing-v1.json`, capability `team-computer-sharing-policy-v1` in slot 11 of
  `kovaforge-caps-*`, route `POST /v1/team/computers/policy`). Only the member who owns the
  computer can change it or view its recent activity. When on, the computer appears for the server
  owner's own direct-chat messages (never admins or other members), clearly labelled with its
  owner's name. `ask` mode still prompts on the computer's own screen. Turning it off blocks the
  next call and cancels in-flight owner calls immediately. Recent usage records requester, agent,
  action kind, mode, and timestamp on the owner's card without command text, arguments, paths, or
  output. Execution on the laptop needs no desktop app update. Tests:
  `src/main/team-computers.test.ts` and `scripts/client-computer-e2e.ts`.
- Opt-in keep working on a requester's computer after wakes
  (`src/backend/agent/computer-requester-origin.ts`,
  `src/backend/agent/computer-requester-origin.test.ts`,
  `src/backend/agent/client-computer-tools.ts`, `src/backend/agent/openbot-tool-router.ts`,
  `src/backend/agent/routine-scheduler.ts`, `src/backend/mailbox-store.ts`,
  `src/main/client-computer-policy-store.ts`, `src/main/client-computer-hub.ts`,
  `src/main/team-computers-service.ts`, `src/main/application-services.ts`,
  `packages/contracts/src/team-protocol/team-computers-v1.ts`,
  `packages/contracts/src/ipc-computers.ts`, `packages/i18n/src/messages/en/computers.ts`,
  `packages/ui/src/features/computers/ComputersPanel.tsx`,
  `packages/ui/src/features/computers/computers.css`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`):
  Adds a per-computer, off-by-default `continueAgentIds` allowlist in
  `openbot-computer-sharing-v1.json`, edited only by the computer's owner on the **Computers**
  page (only listing agents the member can chat with). Uses a fail-closed provenance resolver to
  trace teammate replies (`answersRequestOf` + `turnBehindMessage`), wait wakes
  (`agent_waits.requestMessageId`, refusing external `webhook` triggers), routine wakes (only
  when `test_routine` recorded a single direct requester on that run; never scheduled/script/chat
  guessing), and background job wakes (`requestsBehindSelfStartedTurn`). Channel bans stay in
  force, private handoff threads get Part 2 with owner-match defense in depth, removing an agent
  blocks the next call and cancels in-flight continued calls immediately, and usage entries record
  `via` without command output. Tests: `src/backend/agent/computer-requester-origin.test.ts`,
  `src/main/team-computers.test.ts`, and `scripts/client-computer-e2e.ts`.
  A master **All agents** switch at the top of the list (`ComputersPanel.tsx`, `computers.css`,
  `ComputersPage.tsx`, `WebComputersPage.tsx`, `ComputersPage.test.tsx`) shows a muted
  `selected / total` count, enables or disables all unique listed agents in one atomic
  `setComputerSharingPolicy` call while preserving non-listed IDs and `shareWithOwner`, and renders
  policy-save errors inline (`policyError`, `role="alert"`) so cards stay visible and switches roll
  back cleanly to the server state.
- Persistent 7-day queue for offline channel computer handoffs
  (`src/backend/agent/channel-computer-handoff.ts`,
  `src/backend/agent/channel-computer-handoff.test.ts`, `src/backend/agent-service.ts`,
  `scripts/client-computer-e2e.ts`):
  Stores waiting and started channel computer handoffs in `openbot-channel-computer-handoffs-v1.json`
  (mode `0o600`, atomic writes via `writeJsonFileAtomically` and `readVersionedJsonFile`, bounded
  counts and field lengths, rejecting tampered `senderMember.id` mismatches). Extends
  `COMPUTER_HANDOFF_WAIT_MS` from 30 minutes to 7 days and updates the offline note wording. Restores
  waiting requests across restarts, re-checks chat access at the moment the computer reconnects,
  runs multiple waiting requests one after another in FIFO order sent, starts each request once
  only (even across reconnect flaps or restarts after starting), persists completed keys to block
  duplicate retries, and posts expiry notices in both the private thread and the channel note when
  a request expires. Tests: `src/backend/agent/channel-computer-handoff.test.ts` and
  `scripts/client-computer-e2e.ts`.
- Unified **Devices** view and Tailscale peer deduplication
  (`packages/contracts/src/team-protocol/client-computer-v1.ts`,
  `packages/contracts/src/team-protocol/team-computers-v1.ts`,
  `src/main/client-computer-client.ts`, `src/main/desktop-only-modules.ts`,
  `src/main/team-api/route-client-computer.ts`, `src/main/client-computer-hub.ts`,
  `src/main/client-computer-seen-store.ts`, `src/main/tailscale-status.ts`,
  `src/main/team-computers-service.ts`, `packages/ui/src/features/computers/ComputersPanel.tsx`,
  `packages/ui/src/features/computers/computers.css`, `packages/i18n/src/messages/*/computers.ts`,
  `src/renderer/stories/Computers.stories.tsx`,
  `src/renderer/src/features/computers/ComputersPage.test.tsx`, `src/main/team-computers.test.ts`):
  Merges Tailscale peers onto matching server and shared computer cards by Tailscale IP,
  normalized OS `hostName` + compatible platform, or normalized display name + compatible
  platform (prioritizing server-observed `remoteAddress` first in `tailscaleIps` so the 8-IP cap
  never drops it), while keeping unshared peers visible and keeping Tailscale metadata hidden from
  non-owners. Replaces the split Shared/Server/Network sections with one unified **Devices** grid
  (`align-items: start`) using the same routes and IDs, with `All (N)`, `Shared with agents (N)`,
  and `Network only (N)` filter pills (`aria-pressed`), per-card `Shared with agents` status,
  monospace `Tailscale` addresses, and a collapsed-by-default **Keep working on my request** drawer
  (`selected / total agents`) containing the **All agents** master switch and inline
  `policyError` rollback.
- Top-level **Approvals** page, live rail badge, and `openbot.approval_items` tool
  (`packages/contracts/src/ipc-approvals-inbox.ts`,
  `packages/contracts/src/team-protocol/approvals-inbox-v1.ts`,
  `src/backend/approvals/service.ts`, `src/backend/approvals/service.test.ts`,
  `src/backend/agent/approval-items-tools.ts`, `src/main/team-api/route-approvals-inbox.ts`,
  `src/main/team-api/route-approvals-inbox.test.ts`,
  `packages/ui/src/features/approvals/ApprovalsPanel.tsx`,
  `packages/ui/src/features/approvals/approvals.css`,
  `packages/ui/src/features/window/PageRail.tsx`, `packages/ui/src/features/window/page-rail.css`,
  `src/renderer/src/features/approvals/`, `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `packages/i18n/src/messages/*/approvals.ts`, `src/renderer/stories/Approvals.stories.tsx`):
  Adds the `approvals-inbox-v1` capability, zero-payload member-scoped `approvals-inbox-changed`
  event, atomic `0o600` store (`openbot-approvals-inbox-v1.json`, 200-item / 100-resolved cap,
  no-op `dedupeKey` upsert skip), and `openbot.approval_items` tool (`create`, `list`, `resolve`,
  `dismiss` with turn-derived `targetMemberId` and strict `http:`/`https:` URL validation).
  Exposes untruncated live attention (`listApprovalsLiveAttention`, up to 64/category, gated by
  hidden-agent and private-thread visibility) alongside persistent inbox items on Desktop and Web,
  reusing complete `runtime-snapshot` payloads directly with zero extra IPC/HTTP round-trips,
  single-flight coalescing, and secondary-window suppression. Pins **Approvals** (`ShieldCheck`)
  in the rail with a live numeric badge (`99+` cap), filter pills (`Pending`, `Approvals`,
  `Decisions`, `Resolved`), inline confirm/choice/approval actions, Open chat thread focus, and
  translations across all 18 locales. Upstream PR: `openbot-hub/openbot#44453` (branch
  `KovaForge:feat/approvals-inbox-upstream`).
- Event-driven global agent activity status pill with CCTV-style active feed rotation
  (`packages/contracts/src/ipc-chat-channels.ts`,
  `packages/contracts/src/team-protocol/channel-working-agents-v1.ts`,
  `packages/contracts/src/team-protocol/current.ts`,
  `packages/contracts/src/team-protocol/side-routes.ts`,
  `src/backend/channel-store.ts`, `src/main/team-api-server.ts`,
  `src/main/team-webrtc-host-peer.ts`,
  `packages/ui/src/features/sidebar/sidebar-activity-status.ts`,
  `packages/ui/src/features/sidebar/SidebarActivityStatus.tsx`,
  `packages/ui/src/features/sidebar/sidebar-activity-status.css`,
  `packages/ui/src/features/sidebar/Sidebar.tsx`,
  `src/renderer/src/features/agents/agent-activity.ts`,
  `src/renderer/src/features/sidebar/WorkspaceSidebar.tsx`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `src/renderer/src/features/web-client/web-client-context.tsx`,
  `packages/i18n/src/messages/*/sidebar.ts`):
  Adds a compact global activity status pill pinned to the bottom of the sidebar across Desktop
  (expanded, collapsed rail, and narrow `390px` layouts) and Web. Backed strictly by the reactive
  `createAgentActivity()` store and existing channel summaries with zero polling and zero extra
  IPC/HTTP calls. Optional V10 fork capability `channel-working-agents-v1` exposes `workingAgentIds`
  directly from `ChannelStore`'s existing `TASK_COUNTS_SQL` query on `ChannelSummary` and
  `ChannelSideThread` (gracefully falling back on older hosts). Shows **All caught up** when 0
  agents are active, displays `Agent · Location` directly when 1 agent works, and rotates through
  active `(agent, location)` feeds every 3.8s with a `current/total` indicator when multiple agents
  work (local component state only, paused on hover/focus/open popover, visibility-gated, and
  `prefers-reduced-motion` aware). Clicking opens a compact popover listing every active agent and
  location to jump straight to that chat, side thread, or channel. Checked by
  `src/renderer/src/features/sidebar/sidebar-activity-status.test.tsx` and
  `src/backend/channel-working-agents.test.ts`.

- Ballast unified quota load-balancing engine (`src/main/ballast.ts`,
  `src/main/ballast-controller.ts`, `src/main/application-services.ts`,
  `src/main/ipc/host-admin-handlers.ts`, `src/main/team-api/route-ballast.ts`,
  `packages/contracts/src/ipc-ballast.ts`, `packages/contracts/src/team-protocol/ballast-v1.ts`,
  `packages/contracts/src/team-protocol/current.ts`, `src/backend/agent-service.ts`,
  `src/backend/channel-history.ts`, `src/backend/channel-model-families.ts`,
  `src/renderer/src/features/servers/ServerBallastSetting.tsx`,
  `src/renderer/src/features/servers/server-ballast-setting.css`,
  `src/renderer/src/features/servers/ServerFreeResetModeSetting.tsx`,
  `src/renderer/src/features/web-client/WebWorkspace.tsx`,
  `packages/i18n/src/messages/*/server.ts`): optional V10 capability `ballast-v1` (slot 15 in
  `TEAM_FORK_CAPABILITIES`), admin-only routes `POST /v1/admin/host/ballast` and
  `POST /v1/admin/host/ballast/update`, and zero-payload `ballast-changed` event. Persists mode
  (`off` | `shadow` | `auto`, default `off`) in `openbot-ballast-settings-v1.json` with no
  database migration; intentionally omitted from `openbot-cli setting` for now so mode changes stay
  in Server settings while Auto rolls out. Reuses existing provider subscription quota readings via
  `onQuotaReading` (zero extra provider API polling), tracks EMA burn rate (`perHour` / `perTurn`)
  across 5-hour and weekly windows, throttles cooling pools (`<= 10%` short window or burning
  faster than sustainable pace), boosts unspent weekly quota within 24 hours of reset as **Expiry
  Surge** when the 5-hour window has `>= 20%` headroom, enforces multi-family diversity (placing
  constrained seats first) and role/Reserve guardrails (Reserve names `Opus`, `Neon`, `Astra`,
  `Grok`, `excludedAgentIds`, and `pinnedAccountId` stay pinned; C5 advisors use C5 models only;
  C4 builders use C4/C5 models; low-level workers stay excluded), applies a 40-minute cooldown and
  15-point hysteresis outside emergency/exhausted pools, switches only between turns (revalidating
  eligibility at the write boundary; manual Free-Reset Mode keeps its routes and takes precedence
  while active or restoring), caps memory at 128 pools / 100 decisions / 500 pinned IDs, and feeds
  effective Auto cooling holds and advisory Tier 0/1 expiry-surge guidance into
  `channelModelFamilyAvailability` and `ChannelHistory` (preserving the Claude Opus exception).
  Desktop and Web settings panels defer hidden-tab refreshes and mount decision rows only when
  expanded. A busy agent on a cooling or exhausted pool gets the move queued as `pendingRuntime`
  (`moveForBallast(..., queueWhileBusy)`), which its next turn uses; other moves still wait for an idle
  agent. Like a model change by hand, a queued move holds every new turn of that agent, its main chat
  included, until its longest running turn ends. The model that each moved agent returns to is saved with Ballast's last target in
  `openbot-ballast-homes-v1.json`, so a restart keeps it, and it is dropped when a person picks another
  model. Gemini policy effort is `medium`. Checked by `src/main/ballast.test.ts`,
  `src/backend/ballast-move.test.ts` and `src/backend/channel-mixed-models.test.ts`.
- Per-routine model override exposure on agent routine tools (`src/backend/routine-tool-schema.ts`,
  `src/backend/openbot-tools.ts`, `src/backend/agent/routine-tools.ts`,
  `src/backend/agent/routine-scheduler.ts`, `src/backend/agent-service.ts`,
  `src/backend/agent/tool-guidance.ts`, `src/backend/agent/routine-model-tools.test.ts`):
  Wires existing `RoutineModels` into `RoutineScheduler` so `openbot.list_routines` returns
  `model: RoutineModelChoice | null` (scheduled and webhook routines) and
  `openbot.create_routine` / `openbot.update_routine` accept an optional `model` field with strict
  key validation and `isNullableRoutineModel` / `RoutineModels.checked` pre-validation before any
  write (clearing with `null` on update, preserving when omitted, gating `chosenByPerson` to person
  requests, and enforcing existing routine ownership and workspace-only provider rules). Applies to
  agent routines only (channel routines use a separate table). Checked by
  `src/backend/agent/routine-model-tools.test.ts`.
- Stop runaway Antigravity invented-prompt answers (`src/backend/invented-prompt.ts`,
  `src/backend/acp-client.ts`, `src/backend/invented-prompt.test.ts`,
  `src/backend/acp-invented-prompt-loop.test.ts`): extends `matchAntigravityPrompt` to match a bare
  `<SYSTEM_MESSAGE>` line followed by `[Message] timestamp=` (LF or CRLF, incremental down to
  single characters) at the start of a line outside a code fence, while keeping fenced code,
  mid-sentence text, `<SYSTEM_MESSAGE>` without `[Message] timestamp=`, and provider token-limit
  diagnostics untouched. Replaces the unbounded `#shown` buffer and full-document `insideCodeFence`
  rescan in `InventedPromptFilter` with incremental O(1) fence/line tracking and a numeric
  `dropped` counter after a cut, so normal text and text after a cut stay constant-time with no
  growing buffer (an unclosed `<USER_REQUEST>` block is still held as on `main`). In `AcpAgentClient`, counts characters dropped after a cut per response (resetting
  at each response end) and cancels the session and fails the turn once dropped characters exceed
  `50_000`, using `failureCause: "turn_limit"`, `stoppedBy: "openbot"`, `openBotStop: "repetition"`,
  and `error.agent.repetitionStopped` so the turn fails cleanly once without automatic retry or
  backup-model failover. Checked by `src/backend/invented-prompt.test.ts` and
  `src/backend/acp-invented-prompt-loop.test.ts`.
- Stop a stuck channel run from direct chat (`src/backend/channel-tools.ts`,
  `src/backend/channel-service.ts`, `src/backend/agent/openbot-tool-router.ts`,
  `src/backend/agent/tool-guidance.ts`, `src/backend/agent/developer-instructions.ts`,
  `packages/i18n/src/messages/*/status/agent.ts`, `src/backend/dm-channel-stop.test.ts`): adds
  `openbot.channel_stop` (`{ channelId, taskId? }`) so a person's direct message to a channel member
  agent can pause an active run in that channel by reusing `ChannelService`'s `type: "stop"`
  command path (pausing so **Continue** still works, never cancelling) and atomically posting a
  system note (`CHANNEL_CHANGE_ITEM_TYPE`, `status.agent.channelTaskStopped`) naming both the agent
  and the person. Omitting `taskId` or passing an unknown `taskId` stops nothing and returns up to
  10 active stoppable runs (`taskId`, `owner`, `state`, `firstLine`), omitting runs with hidden or
  inaccessible owners after running the same person, membership, and channel access checks first.
  Follows the direct-chat channel routine route (`#requestedByPerson` plus explicit refusal of
  external chats, hidden triggers via `isHiddenTriggerDelivery` covering welcome messages,
  reminders, and late browser takeovers, script deliveries, workflow run reports, and multi-sender
  turns), requires the calling agent to be a channel member, verifies the person's channel and task
  branch access, refuses routine runs, agent-started turns (including relayed approvals), finished
  or already-stopped runs, and in-channel calls, and keeps existing `channel_cancel` and
  `interrupt_agent` contracts intact. Checked by `src/backend/dm-channel-stop.test.ts`.
- False "Disconnected" state, carried by this fork (PR 12, merge `1cdd86dac3`). Upstream has the same fault
  and gets no pull request (developer decision 2027-01-02), so keep this code when you merge an upstream
  release. `fix/false-disconnected-upstream` (`d4454d1a3a`) is only for reference. A request that fails with a
  network error probes the event socket instead of setting the server offline, a socket that stops answering
  is closed and reconnected, and an error stays shown while the server connects again
  (`src/main/remote-server-connections.ts`, `src/main/remote-server-event-stream.ts`,
  `src/main/remote-server-manager.ts`). The Blood window refreshes its feed and decisions when the connection
  sequence changes (`src/preload/blood-mission.ts`, `src/preload/blood-mission-connection.ts`). Checked by
  `src/main/remote-server-connections.test.ts`, `src/preload/blood-mission-connection.test.ts` and
  `scripts/local-server-key-e2e.ts`. After an upstream merge, run
  `bun run test:desktop -- src/main/remote-server-connections.test.ts src/preload/blood-mission-connection.test.ts`
  and `bun scripts/local-server-key-e2e.ts`.
- Blood window send and stop buttons (`src/renderer/src/blood-mission/mission.css`,
  `src/renderer/src/blood-mission/main.ts`, `src/renderer/src/blood-chat/composer.ts`): the send arrow shows only
  its solid layer, an empty box shows the button as off, Stop is an outline with a square, and Enter follows the
  app send key setting. Checked by `src/renderer/src/blood-chat/composer.test.ts`.
- Fast Board view with paged Done cards and on-demand card details (`src/backend/channel-board-store.ts`,
  `src/backend/channel-board-service.ts`, `packages/contracts/src/ipc-channel-board.ts`,
  `packages/contracts/src/ipc-endpoints.ts`, `packages/contracts/src/team-protocol/channel-board-v1.ts`,
  `packages/contracts/src/team-protocol/current.ts`, `packages/team-client/src/team-api-requests.ts`,
  `packages/team-client/src/sync-write-scope.ts`, `src/main/ipc/board-handlers.ts`,
  `src/main/team-api/route-channel-board.ts`, `src/main/team-api-server.ts`, `src/preload/index.ts`,
  `packages/ui/src/features/board/BoardPage.tsx`, `src/renderer/src/features/board/BoardView.tsx`,
  `src/renderer/src/features/board/board-port.ts`, `src/renderer/src/features/web-client/web-board.ts`):
  The full Board view (`snapshot`) no longer reads linked channel messages (`lastUpdate` and `evidenceLinks`
  load only when a card is opened via `board:card-details` / `POST /v1/board/cards/details`), and Done cards
  load in newest-first keyset pages of 50 (`board:list-done` / `POST /v1/board/done`) while keeping all active
  cards and starred My Day Done cards immediately available. Uses optional fork capability
  `channel-board-pages-v1` (appended at the end of `TEAM_FORK_CAPABILITIES`), keeping older hosts and clients
  compatible. Single-card mutations (`create`, `update`, `setMyDay`, `stop`, `retry`) and `withDetails` fetch
  only the targeted card rows by ID instead of scanning `board_cards`. Checked by
  `src/backend/channel-board-service.test.ts`, `src/main/team-api/route-channel-board.test.ts`, and
  `src/backend/team-fork-capabilities.test.ts`.
- Outside card starts after a safety check (`src/backend/channel-board-outside-starts.ts`,
  `src/backend/channel-board-service.ts`, `src/backend/migrations/0098-board-outside-starts.ts` (schema 102),
  `src/backend/agent/board-agent-tools.ts`, `src/backend/agent/openbot-tool-router.ts`, and the Board contracts,
  routes and screens): a person can allow named scheduled agent routines to release or complete `external` cards
  with a recorded check; the server spaces the starts. Off by default. Optional fork capability
  `channel-board-outside-start-v1` (appended after `channel-board-pages-v1`). If upstream takes schema 102, renumber
  this migration. Checked by `src/backend/channel-board-outside-starts.test.ts` and
  `src/backend/agent/openbot-tool-router-board.test.ts`. See OBIP035. A save that switches the setting off leaves
  out a routine that no longer matches instead of refusing.
- Detach the debugger in the next task (`src/backend/browser-cdp.ts`): `#detachInNextTask` is the only call
  of `debugger.detach()`. It does nothing when the tab is gone, and each attach waits for a pending detach.
  `browser-cdp-detach.test.ts` covers it.

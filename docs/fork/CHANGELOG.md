# KovaForge fork changelog

What this fork of OpenBot does beyond upstream ([nightly-labs/openbot](https://github.com/nightly-labs/openbot)),
newest first, in plain words. The upstream `CHANGELOG.md` at the top of the repository stays upstream's own, so
upstream releases merge without conflicts. `FORK.md` has the technical notes for each change.

How to read it:

- **Status**: *Live* is in the running build. *Merged* is on `main` and goes live with the next fork update
  (every night between 23:00 and 03:00, when no agent works). *In review* is on a branch and not merged yet.
- **Upstream PR**: whether the change could be offered to upstream as a pull request. *Yes*: useful to every
  OpenBot user and self-contained. *Maybe*: useful, but upstream would want more first (named in the entry).
  *No*: only makes sense for this fork or this machine.

Based on upstream v0.99.0.

## Summary

See [docs/proposals/README.md](../proposals/README.md) for the full grouped and numbered OBIP catalog and upstream PR readiness rules.

| Change | OBIP | Status | Upstream PR |
| --- | --- | --- | --- |
| [The send button in the Blood window is clear](#the-send-button-in-the-blood-window-is-clear) | None | Merged | No |
| [Channels read only the tasks they need](#channels-read-only-the-tasks-they-need) | None | Merged | Maybe |
| [Routines may start outside cards after a safety check](#routines-may-start-outside-cards-after-a-safety-check) | [OBIP035](../proposals/OBIP035-outside-card-safety-check.md) | Merged | Issue first (needs Board) |
| [Server freezes are recorded from 1 second, and a test guards Board reads](#server-freezes-are-recorded-from-1-second-and-a-test-guards-board-reads) | None | Merged | Maybe |
| [Side threads can be turned off](#side-threads-can-be-turned-off) | [OBIP034](../proposals/OBIP034-side-threads-setting.md) | Merged | Issue first |
| [Updates install on a busy day](#updates-install-on-a-busy-day) | [OBIP033](../proposals/OBIP033-install-hold.md) | Merged | No |
| [Board loads without reading linked messages, pages Done cards, and loads details on open](#board-loads-without-reading-linked-messages-pages-done-cards-and-loads-details-on-open) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Merged | Issue first (needs Board) |
| [The debugger detaches in the next task](#the-debugger-detaches-in-the-next-task) | None | Merged | Maybe |
| [A server no longer shows as disconnected after one failed request](#a-server-no-longer-shows-as-disconnected-after-one-failed-request) | None | Merged | No (carried by this fork) |
| [Linux desktop windows open again while the background service runs](#linux-desktop-windows-open-again-while-the-background-service-runs) | [OBIP021](../proposals/OBIP021-linux-unified-daemon.md) | Merged | To add to [#20658](https://github.com/openbot-hub/openbot/pull/20658) |
| [Linux desktop client reconnects automatically after a local daemon restart](#linux-desktop-client-reconnects-automatically-after-a-local-daemon-restart) | [OBIP021](../proposals/OBIP021-linux-unified-daemon.md) | Merged | To add to [#20658](https://github.com/openbot-hub/openbot/pull/20658) |
| [Key forms can hand the job to the agent, and finished cards go away](#key-forms-can-hand-the-job-to-the-agent-and-finished-cards-go-away) | [OBIP030](../proposals/OBIP030-key-card-handover-and-agent-close.md) | Merged | Issue first |
| [Typed requests in an agent's thread can change channels](#typed-requests-in-an-agents-thread-can-change-channels) | [OBIP031](../proposals/OBIP031-typed-channel-requests-in-agent-threads.md) | Merged | Issue first |
| [Routine questions are answered in the main chat](#routine-questions-are-answered-in-the-main-chat) | [OBIP032](../proposals/OBIP032-routine-questions-in-main-chat.md) | Merged | Issue first |
| [Side task answers say who they are for](#side-task-answers-say-who-they-are-for) | | Live | Open: [openbot-hub/openbot#46561](https://github.com/openbot-hub/openbot/pull/46561) |
| [Fork pages and the sidebar activity pill have their styling again](#fork-pages-and-the-sidebar-activity-pill-have-their-styling-again) | None | Merged | No |
| [Prototype chat window with a Blood/Wasm transcript](#prototype-chat-window-with-a-bloodwasm-transcript) | None | Merged | No |
| [Stop a stuck channel run from direct chat](#stop-a-stuck-channel-run-from-direct-chat) | [OBIP029](../proposals/OBIP029-stop-channel-run-from-direct-chat.md) | Merged | Issue first |
| [Stop runaway Antigravity invented-prompt answers](#stop-runaway-antigravity-invented-prompt-answers) | [OBIP028](../proposals/OBIP028-antigravity-runaway-invented-prompt-stop.md) | In review | Direct PR |
| [Per-routine model override in agent routine tools](#per-routine-model-override-in-agent-routine-tools) | [OBIP026](../proposals/OBIP026-fork-governance-and-cli-settings.md) | Merged | Issue first |
| [Channel lead closes a stopped Board card](#channel-lead-closes-a-stopped-board-card) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Merged | Issue first (needs Board) |
| [Agent Board card completion (`completed: true`)](#agent-board-card-completion-completed-true) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | In review | Issue first (needs Board) |
| [Ballast in server agent settings](#ballast-in-server-agent-settings) | [OBIP023](../proposals/OBIP023-quota-orchestration-ballast-and-free-reset.md) | Live (NDJSON logging staged next) | After 2-week soak (generalize first) |
| [Global agent activity status pill with CCTV-style active feed](#global-agent-activity-status-pill-with-cctv-style-active-feed) | [OBIP014](../proposals/OBIP014-global-agent-activity-pill.md) | Live | Issue first |
| [Stop short saved Vault passwords from false-blocking settings backups](#stop-short-saved-vault-passwords-from-false-blocking-settings-backups) | [OBIP025](../proposals/OBIP025-private-github-config-backup.md) | Live | No (config-sync only) |
| [Top-level Approvals page with live rail badge](#top-level-approvals-page-with-live-rail-badge) | [OBIP022](../proposals/OBIP022-approvals-inbox.md) | Live | Open: [openbot-hub/openbot#44453](https://github.com/openbot-hub/openbot/pull/44453) |
| [Unified Devices view with merged Tailscale peers](#unified-devices-view-with-merged-tailscale-peers) | [OBIP024](../proposals/OBIP024-unified-devices-tailscale-view.md) | Live | No (Tailscale-coupled) |
| [Header labels for free-reset and mixed-model mode](#header-labels-for-free-reset-and-mixed-model-mode) | [OBIP023](../proposals/OBIP023-quota-orchestration-ballast-and-free-reset.md) | Live | No |
| [Channel computer requests survive restarts for 7 days](#channel-computer-requests-survive-restarts-for-7-days) | [OBIP017](../proposals/OBIP017-channel-computer-handoff-and-sharing-policies.md) | Live | Issue first |
| [Keep working on your computer after wakes](#keep-working-on-your-computer-after-wakes) | [OBIP017](../proposals/OBIP017-channel-computer-handoff-and-sharing-policies.md) | Live | Issue first |
| [Opt-in sharing of your computer with the server owner](#opt-in-sharing-of-your-computer-with-the-server-owner) | [OBIP017](../proposals/OBIP017-channel-computer-handoff-and-sharing-policies.md) | Live | Issue first |
| [Computers page in the sidebar](#computers-page-in-the-sidebar) | [OBIP024](../proposals/OBIP024-unified-devices-tailscale-view.md) | Live | No (Tailscale-coupled) |
| [No full email address as a message sender name](#no-full-email-address-as-a-message-sender-name) | [OBIP015](../proposals/OBIP015-member-display-names-and-email-privacy.md) | Live | Issue first |
| [Notify the server owner when the settings backup stops working](#notify-the-server-owner-when-the-settings-backup-stops-working) | [OBIP025](../proposals/OBIP025-private-github-config-backup.md) | Live | No |
| [Channel requests that need your computer stay in the channel](#channel-requests-that-need-your-computer-stay-in-the-channel) | [OBIP017](../proposals/OBIP017-channel-computer-handoff-and-sharing-policies.md) | Live | Issue first |
| [Hide empty sidebar categories from members](#hide-empty-sidebar-categories-from-members) | [OBIP009](../proposals/OBIP009-member-sidebar-privacy.md) | Live | Direct PR |
| [Typed text no longer uses up a question by surprise](#typed-text-no-longer-uses-up-a-question-by-surprise) | [OBIP019](../proposals/OBIP019-waiting-cards-persistence-and-visibility.md) | Live | Issue first |
| [A channel task that stops after its opening line no longer shows as done](#a-channel-task-that-stops-after-its-opening-line-no-longer-shows-as-done) | [OBIP012](../proposals/OBIP012-channel-routing-and-session-recovery.md) | Live | No (English heuristics) |
| [Server settings from the command line](#server-settings-from-the-command-line) | [OBIP026](../proposals/OBIP026-fork-governance-and-cli-settings.md) | Live | No |
| [Settings backup keeps instructions that name token limits](#settings-backup-keeps-instructions-that-name-token-limits) | [OBIP025](../proposals/OBIP025-private-github-config-backup.md) | Live | No |
| [Settings backup no longer stops on code examples or context sizes](#settings-backup-no-longer-stops-on-code-examples-or-context-sizes) | [OBIP025](../proposals/OBIP025-private-github-config-backup.md) | Live | No |
| [Cards that wait for you stand out](#cards-that-wait-for-you-stand-out) | [OBIP019](../proposals/OBIP019-waiting-cards-persistence-and-visibility.md) | Live | Issue first |
| [Open cards no longer hold back updates](#open-cards-no-longer-hold-back-updates) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Merged upstream v0.96.9](#merged-upstream-v0969) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Free-reset mode for weekly model resets](#free-reset-mode-for-weekly-model-resets) | [OBIP023](../proposals/OBIP023-quota-orchestration-ballast-and-free-reset.md) | Live | No (keep in fork) |
| [Board card notifications](#board-card-notifications) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Live | Issue first (needs Board) |
| [Enable Add phone for the Linux local daemon client](#enable-add-phone-for-the-linux-local-daemon-client) | [OBIP021](../proposals/OBIP021-linux-unified-daemon.md) | Live | Open in [#20658](https://github.com/openbot-hub/openbot/pull/20658) |
| [Optional Board start times and quota-aware auto-scheduling](#optional-board-start-times-and-quota-aware-auto-scheduling) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Live | Issue first (needs Board) |
| [Pre-reload countdown with delay and reload-now actions](#pre-reload-countdown-with-delay-and-reload-now-actions) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Dotted-line connections in the Team org chart](#dotted-line-connections-in-the-team-org-chart) | [OBIP005](../proposals/OBIP005-team-org-chart.md) | Live | Wait on [#27047](https://github.com/openbot-hub/openbot/issues/27047) |
| [Always-visible local message timestamps](#always-visible-local-message-timestamps) | [OBIP013](../proposals/OBIP013-chat-ux-and-windowing.md) | Live | Issue first |
| [Agent Board autopilot tools](#agent-board-autopilot-tools) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Live | Issue first (needs Board) |
| [Keep the normal arrow cursor when hovering over the sidebar](#keep-the-normal-arrow-cursor-when-hovering-over-the-sidebar) | [OBIP007](../proposals/OBIP007-sidebar-idle-cursor.md) | Live | Direct PR |
| [Nightly updates and a one-year Claude sign-in](#nightly-updates-and-a-one-year-claude-sign-in) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Outside tools can feed the Board](#outside-tools-can-feed-the-board) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Live | Issue first (needs Board) |
| [Post to GitHub as your own account](#post-to-github-as-your-own-account) | [OBIP016](../proposals/OBIP016-github-post-as-account.md) | Live | Issue first |
| [Mirror stopped channel tasks on the Board and raise handoff cap](#mirror-stopped-channel-tasks-on-the-board-and-raise-handoff-cap) | [OBIP006](../proposals/OBIP006-channel-kanban-board.md) | Live | Issue first (needs Board) |
| [Add a message with Send to channel](#add-a-message-with-send-to-channel) | [OBIP013](../proposals/OBIP013-chat-ux-and-windowing.md) | Live | Issue first |
| [Require mixed model families and agent Board tools](#require-mixed-model-families-and-agent-board-tools) | [OBIP023](../proposals/OBIP023-quota-orchestration-ballast-and-free-reset.md) | Live | No (keep in fork) |
| [Computer Use survives a Hyprland restart](#computer-use-survives-a-hyprland-restart) | [OBIP026](../proposals/OBIP026-fork-governance-and-cli-settings.md) | Live | Already upstream (`#43666` / `trycua/cua#10135`) |
| [Backport Claude Opus 5.6 and Sonnet 5.6 Medium default and pricing](#backport-claude-opus-56-and-sonnet-56-medium-default-and-pricing) | [OBIP026](../proposals/OBIP026-fork-governance-and-cli-settings.md) | Live | Already upstream (`#36541`) |
| [Keep Send enabled during reconnect and self-heal stuck reconnects](#keep-send-enabled-during-reconnect-and-self-heal-stuck-reconnects) | [OBIP008](../proposals/OBIP008-reconnect-send-readiness.md) | Live | Direct PR |
| [Open a channel in a new window](#open-a-channel-in-a-new-window) | [OBIP013](../proposals/OBIP013-chat-ux-and-windowing.md) | Live | Issue first |
| [Display-only `+kovaforge.<N>` version suffix](#display-only-kovaforgen-version-suffix) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Private GitHub backup of OpenBot settings](#private-github-backup-of-openbot-settings) | [OBIP025](../proposals/OBIP025-private-github-config-backup.md) | Live | No (keep in fork) |
| [Channel routing and session failures recover by themselves](#channel-routing-and-session-failures-recover-by-themselves) | [OBIP012](../proposals/OBIP012-channel-routing-and-session-recovery.md) | Live | Direct PR (delta) |
| [Separate Windows client](#separate-windows-client) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Team chart in rows](#team-chart-in-rows) | [OBIP005](../proposals/OBIP005-team-org-chart.md) | Live | Wait on [#27047](https://github.com/openbot-hub/openbot/issues/27047) |
| [One Team chart across desktops](#one-team-chart-across-desktops) | [OBIP005](../proposals/OBIP005-team-org-chart.md) | Live | Wait on [#27047](https://github.com/openbot-hub/openbot/issues/27047) |
| [Fork updates resolve merge conflicts, then wait for review](#fork-updates-resolve-merge-conflicts-then-wait-for-review) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Team page](#team-page) | [OBIP005](../proposals/OBIP005-team-org-chart.md) | Live | Wait on [#27047](https://github.com/openbot-hub/openbot/issues/27047) |
| [Side tasks get their own copy of a repository](#side-tasks-get-their-own-copy-of-a-repository) | [OBIP020](../proposals/OBIP020-task-git-worktrees.md) | Live | Issue first |
| [Workflows survive a restart and retry by themselves](#workflows-survive-a-restart-and-retry-by-themselves) | [OBIP011](../proposals/OBIP011-restart-continuation-and-workflow-retry.md) | Live | Direct PR |
| [Work cut off by a restart continues](#work-cut-off-by-a-restart-continues) | [OBIP011](../proposals/OBIP011-restart-continuation-and-workflow-retry.md) | Live | Direct PR |
| [Backup models tried in order for a failed channel task](#backup-models-tried-in-order-for-a-failed-channel-task) | [OBIP012](../proposals/OBIP012-channel-routing-and-session-recovery.md) | Live | No (keep in fork) |
| [Improvement proposals (OBIP001)](#improvement-proposals) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Desktop app reopens after an update](#desktop-app-reopens-after-an-update) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [A failed channel task continues or moves on by itself](#a-failed-channel-task-continues-or-moves-on-by-itself) | [OBIP012](../proposals/OBIP012-channel-routing-and-session-recovery.md) | Live | No (keep in fork) |
| [MiniMax waits for its plan to reset](#minimax-waits-for-its-plan-to-reset) | [OBIP010](../proposals/OBIP010-minimax-plan-reset-wait.md) | Live | Direct PR |
| [Safe fork updates with A/B slots and rollback](#safe-fork-updates-with-ab-slots-and-rollback) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [Fork updates instead of stock updates](#fork-updates-instead-of-stock-updates) | [OBIP027](../proposals/OBIP027-fork-updates-packaging-and-distribution.md) | Live | No |
| [One Linux background service for the server and the desktop app](#one-linux-background-service-for-the-server-and-the-desktop-app) | [OBIP021](../proposals/OBIP021-linux-unified-daemon.md) | Live | Open: [#20658](https://github.com/openbot-hub/openbot/pull/20658) |

## Channels read only the tasks they need

In a channel with a long history, OpenBot read every task the channel ever had for almost each step, and the
server stopped answering while it did. It now reads only the open tasks, the tasks of one request or one task.
In a test channel with 10,000 finished tasks, one person's message went from 10,037 task rows to 44.

- **Status**: Merged.
- **Upstream PR**: Maybe. Useful to every OpenBot user, but it comes with a database migration (version 103).

## Routines may start outside cards after a safety check

2027-01-02. A person can allow named scheduled routines to start cards that came from outside OpenBot, after a
recorded safety check. The setting is off by default. Starts are at least 30 minutes apart, at most 6 in 24 hours.
Switching it off always saves: a ticked routine that changed while the dialog was open is left out.

- Status: Merged
- Upstream PR: Issue first (needs Board).

## Side threads can be turned off

A new server setting, **Side threads**, is on by default. Turn it off and neither people nor agents can start
a thread beside the main chat, so all work stays in chats and channels. Old threads stay readable. The phone
app still shows its New thread entries, and the server refuses them.

- Status: Merged
- OBIP: [OBIP034](../proposals/OBIP034-side-threads-setting.md)
- Upstream: issue first

## Updates install on a busy day

A new build used to wait for a moment when no agent worked, which could take more than a day. Now, after
2 hours of waiting, OpenBot stops starting new agent and routine turns, lets the running ones finish,
installs the build, and then starts the held work in order. Your own messages start at once. A line in the
app says that work is held, and **Cancel hold** starts it again. The hold lasts at most 45 minutes.

- Status: Merged
- OBIP: [OBIP033](../proposals/OBIP033-install-hold.md)

## Server freezes are recorded from 1 second, and a test guards Board reads

2027-01-02. The stall recorder now starts when the server stops for 1 second (it was 3 seconds) and takes two
samples. Recordings that only high memory starts are at least 10 minutes apart. A new test fails when a Board
read returns more rows, or walks a channel history, as that history grows.

- Status: Merged
- Upstream PR: Maybe

## Board loads without reading linked messages, pages Done cards, and loads details on open

2027-01-02. Opening the Board no longer reads linked channel messages for every card. Done cards load in
newest-first pages of 50 with a "Load more" button (keeping starred My Day Done cards available immediately),
and a card's latest update and links load only when you open the card.

- Status: Merged
- Upstream PR: Issue first (needs Board).

## The debugger detaches in the next task

Browser tools now detach the debugger in the next task. They work as before. This may not cover the 07:17
trigger.

- Status: Merged
- Upstream PR: Maybe

## A server no longer shows as disconnected after one failed request

2027-01-02. One failed request put a server offline, although it still answered, and a server that had stopped
answering kept its open connection. The app now checks before it shows a server as offline, and reconnects one
that does not answer. The Blood window reads its data again after a reconnect.

- Status: Merged
- Upstream PR: No, by the developer's decision of 2027-01-02. This fork carries the fix, so an upstream merge
  must not drop it. `FORK.md` lists the files and the checks. The branch `fix/false-disconnected-upstream`
  (`d4454d1a3a`) is kept only for reference.

## Linux desktop windows open again while the background service runs

2027-01-02. With the Linux background service running, starting the app opened nothing: the new hand-over
to an already open app took the service for a window and stopped. A start now goes on when the lock belongs
to a service that answers for the same data folder. An open window still gets the hand-over.

- Status: Merged
- Upstream PR: Not applicable to upstream `main`, which has no local daemon client. It belongs in
  [#20658](https://github.com/openbot-hub/openbot/pull/20658).

## Linux desktop client reconnects automatically after a local daemon restart

When the Linux background service crashes or restarts, it can listen on a new local port and issue a fresh
local session. The desktop window now asks the local control socket for the new address and token, checks
the server's identity, updates its saved address, and reconnects by itself within a few seconds instead of
staying stuck on an unreachable port.

- Status: Merged
- Upstream PR: Not sent yet. Upstream `main` has no local daemon client, so the fix belongs in
  [#20658](https://github.com/openbot-hub/openbot/pull/20658) once that branch is rebased.

## Key forms can hand the job to the agent, and finished cards go away

2027-01-01. A form that asks for an API key has a button, "Get it for me": the card closes and the agent
gets the key itself, leaving sign-in steps to you and never showing the value. An agent can close a card
of its own that is no longer needed, with a reason on the card, which never counts as your answer or
approval. A key form also closes by itself when the key is saved another way. Status: Merged.
Upstream PR: Issue first. Details: [OBIP030](../proposals/OBIP030-key-card-handover-and-agent-close.md).

## Typed requests in an agent's thread can change channels

2027-01-01. When an owner or admin types a message in a thread that an agent or a routine started, the agent
can now create or update a channel from it. Before, it refused and sent you to the main chat. Routine runs,
agent messages, card answers, reactions, relayed voice requests, linked chat apps and other members are still
refused. Status: Merged. Upstream PR: Issue first. Details:
[OBIP031](../proposals/OBIP031-typed-channel-requests-in-agent-threads.md).

## Routine questions are answered in the main chat

A routine that reports in the chat now asks its questions right there. A message typed in a routine thread goes to
the main chat, unless you turn on "Reply in this thread". Permission and payment approvals still open their thread.

## Fork pages and the sidebar activity pill have their styling again

After an upstream merge, the sidebar activity pill was bare text over the channel list, and the Approvals,
Board, Devices and Team pages had lost their layout. Upstream moved the app's stylesheet imports to
`styles/workspace.css`, while the fork's own were still only in `styles.css`, which now feeds just the
previews. They are imported in `workspace.css` again, and a test stops this from happening unseen.

- Status: Merged
- Upstream PR: No. These stylesheets are the fork's own.

## Prototype chat window with a Blood/Wasm transcript

An experiment to see if a chat window stays smoother when a small Blood module prepares the transcript.
It is off unless OpenBot starts with `--blood-chat`, and it is only in a build made with
`tools/blood-chat/build.sh`. The stock window, the default page policy and the normal package do not change.
It has no settings value, so `openbot-cli setting` has nothing to add. See `tools/blood-chat/README.md`.

`--blood-mission` opens the Mission Control window on the same base: channels, agents, chats, requests that
wait for you and outcomes. It is made for Linux. Windows is not checked, and a live server switch is not
tested. Status: Merged, not live. The paired speed runs are not done.

## Side task answers say who they are for

An answer of a side task is copied into the agent's main chat. It was written for the agent, but it looked
like an answer to you. It now has a small line above it, such as `Side task "Check the build" → Lead`, and
the title opens the task. Inside the task, the answer to an agent's message has the same line. The task is
also told that you read its answer, so it names who acts. Older copies get the line too. The phone app does
not show the line.

- Status: Live
- Upstream PR: Open as [openbot-hub/openbot#46561](https://github.com/openbot-hub/openbot/pull/46561). The copy comes from upstream, so this is an upstream bug.

## 30 December 2026

### The send button in the Blood window is clear

The send arrow is white on the red disc. With an empty box, the button shows as switched off and the arrow stays
readable. Stop is an outline button with a square. The send tooltip names the send key, and the Blood window now
follows the send key setting.

- **Status**: Merged.
- **Upstream PR**: No. The Blood window is only in this fork.

### Stop a stuck channel run from direct chat

Added `openbot.channel_stop` (`{ channelId, taskId? }`) so a person can ask a channel member agent
in a direct chat to pause an active run in that channel without cancelling it. Omitting `taskId` or
passing an unknown `taskId` stops nothing and returns up to 10 active stoppable runs (`taskId`,
`owner`, `state`, and `firstLine`) for that person, leaving out runs with hidden or inaccessible
owners after the same person, membership, and channel access checks pass. When stopping a run, it
reuses `ChannelService`'s Stop button command (`type: "stop"`), interrupts active turns, leaves
**Continue** working, and posts a channel system note (`status.agent.channelTaskStopped`) naming
both the agent and the person. Allowed only when the direct-chat turn started from the person's own
message (refusing routine runs, agent-started turns, relayed approvals, external chats, hidden
triggers such as welcome messages, reminders, and late browser takeovers, script deliveries, and
workflow run reports), the person has access to the channel and stopped task branch, the calling
agent is a channel member, and the target run is still active. Existing `channel_cancel` and
`interrupt_agent` behavior is unchanged.

Fix (1 January 2027): the tool refused every request, because a thread with no linked chat app was read
as a linked one. It now refuses only linked threads. Who may stop a run is unchanged. Not live yet.

- **Status**: Merged.
- **Upstream PR**: Issue first (widens direct-chat agent tool reach to pause a channel run).

### Stop runaway Antigravity invented-prompt answers

Extended the Antigravity invented-prompt filter to catch bare `<SYSTEM_MESSAGE>` blocks followed by
`[Message] timestamp=` (both LF and CRLF, even when streamed one character at a time) at the start
of a line outside code fences, without matching inside code blocks, mid-sentence, or without the
timestamp header. Added a per-response counter of hidden characters dropped after a cut in
`AcpAgentClient`: once dropped characters exceed `50,000`, OpenBot cancels the provider session and
fails the turn cleanly with `error.agent.repetitionStopped` and `causeCode: "turn_limit"` so the
turn does not automatically retry or fail over to a backup model. Replaced the filter's full-history
code-fence rescan with incremental bounded state so normal text and text after a cut run in constant
time with no growing buffer (an unclosed `<USER_REQUEST>` block is still held as on `main`).

- **Status**: Merged.
- **Upstream PR**: Direct PR (self-contained bug fix and resilience improvement, no schema or API change).

### Per-routine model override in agent routine tools

Exposed OpenBot's existing per-routine model overrides (`RoutineModels` / `agent_routine_models`) on
`openbot.list_routines`, `openbot.create_routine`, and `openbot.update_routine`. `list_routines` now
returns each routine's current `model` override (`{ provider, model, providerAccountId, reasoningEffort } | null`),
and `create_routine` / `update_routine` accept an optional `model` field (validated before writing so invalid
choices fail atomically; `null` clears the override on update, omitting keeps it). Applies to agent routines
only (not channel routines).

- **Status**: Merged on `main` (ready for next fork build/update with upstream `v0.97.0`).
- **Upstream PR**: Issue first (tool-schema expansion over existing `RoutineModels`).

## 29 December 2026

### Channel lead closes a stopped Board card

A card for channel work that stopped (`channel-stopped`, in Needs You) could not be marked done, even after
the work had shipped. The channel's lead can now pass only `completed: true` to `openbot.board_update` or
`channel_board_update`. The card shows done with the tag `lead-closed`, and its stopped tasks are cancelled,
so nothing runs them again. Refused for other members, cards with queued, running or waiting work, outside
cards and turns from an outside card. `openbot.board_update` also refuses external chats, as before.

- **Status**: Merged.
- **Upstream PR**: Issue first (depends on the Channel Board suite in OBIP006).

### Agent Board card completion (`completed: true`)

Added `completed: true` to `openbot.board_update` and `openbot.channel_board_update` so agents can mark
finished or superseded Backlog and not-yet-dispatched Scheduled Board cards complete (`status: "done"`)
without asking a person to close them manually. Marking a card complete atomically records `completedAt`,
clears `released`, `startAt`, and `awaiting-mixed-models`, skips auto-release and dispatch, and rolls up
an unreleased parent card to `done` once all non-cancelled subtasks are complete. Scheduled cards require
a local person turn or the channel lead's scheduled routine run, and outside cards (`external: true`) can
only be marked complete in a local person turn.

- **Status**: In review (uncommitted on `main`).
- **Upstream PR**: Issue first (depends on the Channel Board suite in OBIP006).

### Ballast in server agent settings

Ballast reads the existing provider quota data, weighs the five-hour and weekly limits together,
and gives unspent weekly quota a boost near its reset when the five-hour window has room.
**Off** is the default. **Shadow** records recommendations and **Auto** switches eligible agents
between turns. The panel includes pool headroom, estimated runway, target share, pinned agents,
and recent decisions, backed by rotating persistent telemetry in `logs/ballast.ndjson` (5 MiB + `.1`).
Each new log entry includes the Ballast version, starting at `0.1.0`, so decisions from different revisions can be compared.
Manual Free-Reset Mode and existing mixed-model channel settings remain available.

Since Ballast `0.2.0`, a busy agent on a pool that is cooling or exhausted moves at its next turn instead of being
refused again and again, and an agent on a backup still finds its way to its own model after OpenBot restarts.
Ballast now runs Gemini models at medium effort.

- **Status**: Live (persistent `ballast.ndjson` telemetry merged for next idle switch).
- **Upstream PR**: Planned after ~2-week soak audit and bug-fix pass (generalize hardcoded model/role policy first).

### Global agent activity status pill with CCTV-style active feed

Added a compact, event-driven activity status pill at the bottom of the sidebar on Desktop (expanded, collapsed rail, and narrow 390px layouts) and Web. When nothing is running, it flips immediately to **All caught up**. When one agent is working, it shows who is working and where (for example `Mikhail · OpenBot Dev` or `Vladislava · Direct chat`). When multiple agents are active, it rotates cleanly through each live agent and location with a `1/3` position badge, pausing on hover, focus, hidden tabs, reduced motion, or while open. Clicking the pill opens a compact popover listing every active agent so you can jump straight to that chat, side thread, or channel. Translated across all 18 locales with zero polling and zero extra server calls.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained global activity status indicator and optional channel working-agent attribution).

### Stop short saved Vault passwords from false-blocking settings backups

Settings backup (`config-sync`) now ignores short (under 8 characters) Vault passwords and API keys during naked substring scanning so ordinary folder paths and hyphenated identifiers no longer trigger `blocked-secret` errors. All labeled secrets of any length (such as `password: ...`, `token=...`, secret JSON keys, headers, and URL credentials), all secret format rules, and all saved secrets of 8 or more characters continue to block uploads.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained logging and config-sync false-positive fix).

### Top-level Approvals page with live rail badge

Added a top-level **Approvals** page pinned alongside **Dashboard**, **Board**, and **Devices** in the left rail (desktop and web), with a live numeric pending count badge (capped at `99+`) whenever approvals or decisions wait on you. It brings together live interactive cards from every agent and channel (`ask_ui` confirm cards, `ask_user` decision cards, tool approvals, and browser takeovers, untruncated up to 64 per category) and persistent agent/routine approval cards via the new `openbot.approval_items` tool (for items like GitHub deployment gates or release go-aheads, with recommendation callouts, validated `http:`/`https:` links, Approve / Decline / Mark done actions, and Open chat jump links). Includes `Pending`, `Approvals`, `Decisions`, and `Resolved` filters, strict per-member privacy isolation, zero-round-trip updates from complete runtime snapshots, and translations across all 18 locales.

- **Status**: Live.
- **Upstream PR**: Open as [openbot-hub/openbot#44453](https://github.com/openbot-hub/openbot/pull/44453) (self-contained Approvals inbox page and agent tool).

### Unified Devices view with merged Tailscale peers

The **Computers** page now shows a single **Devices** grid with one card per machine instead of separate Shared, Server, and Network sections. Filter pills at the top switch between **All**, **Shared with agents**, and **Network only** with live counts. Matching Tailscale network peers merge directly into the server and shared computer cards with a monospace **Tailscale** address (keeping network details private from non-owners and leaving unshared peers visible). Each card shows **Shared with agents** directly as an attribute (**Yes · You**, **Yes · <owner>**, or **No (Network only)**), and **Keep working on my request** now folds into a collapsed-by-default drawer showing the selected agent count and containing the **All agents** switch.

- **Status**: Live.
- **Upstream PR**: Maybe (the network peers use Tailscale).

## 28 December 2026

### Header labels for free-reset and mixed-model mode

Chat headers now show a label next to the model name, in the same style as **After this turn**. **Free reset: Google** (or Anthropic, OpenAI) shows in direct chats and channels while free-reset mode is on, and **Ending free reset** while agents go back to their own models. Channels that require mixed model families show **Mixed models**, or an amber **One model family** when new multi-agent work has to wait. Hover text explains each one. On narrow windows the labels shrink to their icons. Only people who may already read the free-reset status (server admins) see that label.

- **Status**: Live.
- **Upstream PR**: No (free-reset and mixed-model mode are fork features).

### Channel computer requests survive restarts for 7 days

When you ask an agent in a channel to use your computer while it is offline or not shared, OpenBot now keeps the waiting request across server restarts for up to 7 days (instead of losing it on restart or after 30 minutes). When your computer comes back online, OpenBot checks again that you can still chat with the agent and runs each waiting request once, one after another, in the order sent. If a request expires after 7 days, OpenBot posts a clear notice in both your private thread and the channel note.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained handoff persistence fix).

### Keep working on your computer after wakes

On the **Computers** page, the person who shares a computer can now pick named agents under **Keep working on my request** (off by default), or flip the **All agents** switch at the top of the list (with a live count such as `3 / 14`) to allow or clear every listed agent in one step. Failed setting saves now show an inline error above the cards instead of hiding the page, keeping each switch at its saved state. Allowed agents can keep using that person's own computer when woken by a teammate reply, a wait, a routine run started from their direct request, or a background job that belongs to their request. Unproven origins, external webhooks, unnamed agents, mixed people, and channels are still refused. Private handoff threads from channels get the same continuation support. Removing an agent takes effect at once and stops running continued commands. Recent activity now labels each wake mode without recording command text or output.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained provenance and continuation policy).

### Opt-in sharing of your computer with the server owner

On the **Computers** page, the person who shares a computer now has an off-by-default switch, **Allow server owner to use this computer**. When on, the computer appears in the server owner's own direct chats (clearly labelled with whose computer it is), and never for admins or other members. Computers set to ask before each action still ask on their own screen. Only the computer's owner can change the switch or see its **Recent activity** list (person, agent, action, and time, with no command text or output). Turning the switch off takes effect at once and stops running owner commands. The server stores and enforces the switch, so the laptop itself needs no app update to run or approve commands (only to display the switch in the desktop app; the web client gets it right away).

- **Status**: Live.
- **Upstream PR**: Yes (self-contained server-side sharing policy).

### Computers page in the sidebar

A new read-only **Computers** page opens in one click from the sidebar on desktop and in the web client. It shows three groups: Shared with agents, This server, and Other devices on our network. Shared computers stay listed as offline after they disconnect or the server restarts, and the card for your own computer links straight to its sharing setting. The server decides who sees what: the owner sees everyone's shared computers and Tailscale network devices; members and non-owner admins see only their own shared computers and never the network group. Your own cards say "Shared by you", other members show their admin-set server name (never a full email address), and a client running on the server itself merges into the single server card.

- **Status**: Live.
- **Upstream PR**: Maybe (the network group uses Tailscale).

### No full email address as a message sender name

Members without a display name no longer appear in chats with their full sign-in email address, and owners and admins can now set a server-specific display name for any non-owner member in Server settings > Members or with `openbot-cli member set-name <member> <name>` (behind the existing "Command line settings" switch and its own token). One shared helper chooses the admin-set server name first, then the member's account display name, then a short readable name from the part before `@` (dropping a leading `op_` prefix, spacing separators, and capitalising words), or falls back to "Team member" when nothing readable remains. The optional server name is stored alongside the account name, never overwritten by account sync, kept across restarts, recorded in the server audit log, shown in the member's own Profile settings, and sent through the existing `name` field so the phone app picks it up without a mobile build. Existing direct messages, channel messages, previews, pinned messages, and Board cards resolve the member's current name when sent from the server without rewriting stored messages. Member management screens for owners and admins still show email addresses, and `openbot-cli member list` shows only id, role, and name.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained server-side privacy and member-name feature).

### Notify the server owner when the settings backup stops working

When the private GitHub configuration backup has failed or been blocked for more than 24 hours, OpenBot now notifies the server owner with the reason in plain words and where to fix it in Server settings. It never includes the suspected secret itself. Notices use the existing owner notifications and notification level setting, repeat at most once a day while the backup keeps failing, and send one recovery notice when the backup works again.

- **Status**: Live.
- **Upstream PR**: No (the backup is a fork feature).

### Channel requests that need your computer stay in the channel

When you ask an agent in a channel to do something on your own computer, the work now runs, reports, and finishes in that channel. If you allowed the agent under Keep working on my request, there is no card. Otherwise one card asks you once: work here in the channel (everyone in it sees what the agent reports), continue in a private thread, or do not use your computer. If your computer is offline, OpenBot continues in the same channel when it connects, within 7 days. Other members, requests with several people, and agent messages cannot reach your computer.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained privacy and handoff feature).

### Hide empty sidebar categories from members

Members who are not owners or admins now receive a sidebar category only when it contains a chat they can see (directly or inside a nested category), or when they created it and it holds nothing hidden. Hidden category names, IDs, and chat IDs are omitted by the server across desktop, web, phone sync, and watch snapshots. Categories appear and disappear automatically as access changes, and member edits leave hidden categories and chats untouched.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained server-side privacy fix).

### Typed text no longer uses up a question by surprise

While a question card was open, text typed in the chat box became the answer to its current question, and on the last question it sent the whole card. A notice above the chat box now says so before you press Enter.

- **Status**: Live.
- **Upstream PR**: No (not proposed).

### A channel task that stops after its opening line no longer shows as done

On 28 December a task ended after "I'm taking over ...", and nothing continued it. OpenBot now sees such a line when the turn used no tool, and continues the task once by itself. If the second turn also stops early, the task shows as stalled, with Continue and Reassign, and the chat that asked for the work is told that it is blocked. Short real answers still complete the task.

- **Status**: Live.
- **Upstream PR**: Maybe (the wording check is English only).

### Server settings from the command line

`openbot-cli setting` lists, reads and changes a fixed set of server settings, including the fork's own, and can run the configuration backup. It works while "Command line settings" is on in the app; the switch is on by default (an owner or admin can turn it off in Server settings > General, and it stays off if the saved setting file cannot be read). Passwords, keys, member roles, invites, removals and access, permissions and spending limits cannot be changed this way, and each change is in the server audit log.

- **Status**: Live.
- **Upstream PR**: No (not proposed).

### Settings backup keeps instructions that name token limits

An agent instruction file with text such as `max_tokens: 128000` was left out of the backup, and the same text in a routine or channel instruction stopped the upload. A plain number after a token limit name now backs up. A password, key or token in the same place is still stopped, also when it is a number.

- **Status**: Live.
- **Upstream PR**: No (the backup is a fork feature).

### Settings backup no longer stops on code examples or context sizes

The configuration backup stopped, uploading nothing, when an instruction held an example in curly braces (such as `{"cardId": card.id}`) or when a context compaction size was set, because that setting is named `tokens`. Both now back up. A real password, key or token, also inside braces, still stops the upload.

- **Status**: Live.
- **Upstream PR**: No (the backup is a fork feature).

### Cards that wait for you stand out

A card that needs your answer now has a bright yellow border and header, and a dark red one when the action is dangerous. It returns to the normal look as soon as it is answered, skipped or closed.

- **Status**: Live.
- **Upstream PR**: Maybe.

### Open cards no longer hold back updates

An agent that is only waiting for your answer to a question or card no longer counts as busy, so an unanswered card does not delay the nightly update for hours. It counts again if it is still doing anything else, and for the first 10 minutes after the card appears.

- **Status**: Live.
- **Upstream PR**: No.

### Merged upstream v0.96.9

The fork now includes upstream OpenBot up to v0.96.9. The Computer Use driver stays at 0.84.1. Driver 0.87.0 was tried and held back: since 0.86.0 ([trycua/cua#10280](https://github.com/trycua/cua/pull/10280)) the driver offers agents three grouped tools and dropped several of the single ones that OpenBot is built around.

- **Status**: Live.
- **Upstream PR**: No.

## 26 December 2026

### Free-reset mode for weekly model resets

When one model family still has spare weekly allowance just before its reset, you can tell OpenBot to
switch every local agent (except the workflow builder) onto that family until the reset time.
OpenBot saves every agent's exact normal settings first in a private file (`free-reset-mode.json`,
no database change), puts each agent's old main model first in its backup list, and queues the switch
for busy agents without interrupting running turns.

In Server Settings > Agents, a new **Free-reset mode** card shows live status (active family, end
time, restoring state, or problems), offers a **Stop free-reset mode** button while active or
restoring, and persists two server settings (both ON by default in
`openbot-free-reset-mode-settings-v1.json`, wired over Team API capability `free-reset-mode-v1` for
joined servers and the web client):

1. **Override mixed model families while active** (default ON): suspends the channel "Require mixed
   model families" guard while free-reset mode is active without changing saved channel settings,
   and restores normal enforcement automatically when turned off or when free-reset ends.
2. **Schedule cross-model Board review after free-reset** (default ON): in channels with saved
   "Require mixed model families" enabled, parks a deduplicated follow-up Board review card for
   each finished root task during free-reset mode (tagged with the producing family) and releases
   it automatically once free-reset finishes and a member on a different model family is available.

When the reset time arrives (or when you stop it), OpenBot restores everyone's normal settings,
keeps any change made by a person, and retries any failed restore automatically.

- **Status**: Live.
- **Upstream PR**: Maybe (useful to anyone who shares quotas across several model families).

### Board card notifications

OpenBot now tells you when a Board card starts, finishes, or gets stuck and needs you. It does this itself,
with no agent turn, on the desktop and on a paired phone. Each notice is one line with the card title and what
happened. Old cards stay quiet after a restart. You can turn it off in Settings > Notifications > This computer >
Board notifications.

Limits: a tap on the phone opens the app, not the card. The switch on a desktop client does not stop the phone
notices, which follow the phone mute and notification level. The web client does not show these notices.

- **Status**: Live.
- **Upstream PR**: Yes.

### Enable Add phone for the Linux local daemon client

When the Linux desktop app connects to the background OpenBot daemon over loopback HTTP,
Settings > Mobile Connect now recognizes the active daemon server as this computer's pairing host and
enables **+ Add phone**. The owner-role and public-key fingerprint checks stay unchanged, and removing
the daemon server clears pairing availability.

- **Status**: Live.
- **Upstream PR**: Maybe (builds on the Linux unified daemon PR `#20658`).

### Optional Board start times and quota-aware auto-scheduling

New Board cards, agent tools, and external imports no longer fill in a start time of "now" by default.
Backlog cards stay unscheduled with no Start line shown until someone schedules or releases them. When a
card is released without an explicit start time, OpenBot picks a slot automatically: immediately when the
board and channel quota are clear, after a channel quota reset plus 5 minutes when limited, spaced 90
minutes apart in the same channel and 30 minutes apart across other channels, and pulled earlier when a
due date requires it. Explicit manual start times are always kept unchanged.

- **Status**: Live.
- **Upstream PR**: Yes (zero-migration change across Board service, tools, contracts, and UI).

### Pre-reload countdown with delay and reload-now actions

Before `openbot-fork-switch` stops OpenBot to switch slots, it now shows a 1-minute in-place desktop
notification countdown (`OPENBOT_FORK_COUNTDOWN`, default 60s) with **Delay 5 min** and **Reload now**
buttons. You can also run `openbot-fork-switch delay [seconds]` (default 300s) or
`openbot-fork-switch proceed` directly. If an agent starts a turn during the countdown, the reload
pauses and goes back to waiting for idle. Passing `--now` skips both the idle wait and the countdown.

- **Status**: Live.
- **Upstream PR**: No (fork update script specific to this Omarchy host).

### Dotted-line connections in the Team org chart

Owners and admins can now connect an agent to a manager with a dotted line instead of a solid reporting
line (for example, Reserve agents connected to a lead instead of left in **Unplaced**). The editor
offers both **Under <Name>** and **Dotted line to <Name>**, previews changes, and keeps conflict
checks working. Solid reports appear before dotted reports under the same manager, dotted lines render
with dashed connectors and dashed card borders, and dotted cards show **Dotted line to <Name>**. No
database change is needed, and existing solid links stay unchanged.

- **Status**: Live.
- **Upstream PR**: Maybe (small additive extension to the fork's Team org chart).

### Always-visible local message timestamps

Every chat message (yours, other people's, and agents') now shows its local timestamp at all times
instead of only on hover or only when compact message actions are off. When an agent reply has a step
summary above it (such as `7 steps 34s >`), the timestamp sits immediately to its left on the same row,
including standalone step rows and side threads. Your own messages show the timestamp right-aligned above
the bubble, channel messages show it to the left of the sender's name for both agents and members (and
above continuation messages), and no message shows a duplicate timestamp on hover.

- **Status**: Live.
- **Upstream PR**: Yes (small shared UI and CSS change with no schema or wire changes).

### Agent Board autopilot tools

Added `board_list`, `board_create`, and `board_update` so a channel lead can inspect open Board cards and
schedule deduplicated work during a local person turn or a genuine scheduled routine run (or a manual test
run of a scheduled routine). Webhook runs, script triggers, workflow or routine-flow handoffs, woken waits,
and delegated channel subtasks cannot release or edit scheduled cards, and completed, cancelled, or
already-dispatched cards cannot be modified.

- **Status**: Live.
- **Upstream PR**: Yes (zero-migration agent Board tools with strict routine-origin guardrails).

### Keep the normal arrow cursor when hovering over the sidebar

Moving the mouse over channels, agents, people, pinned items, section headers, and servers in the left
panel no longer shows a grab hand cursor while idle. Sidebar rows, pinned items, and section headers show
the normal arrow cursor, and server rail icons use the same pointer cursor as the other rail buttons.
Dragging still shows the grabbing cursor.

- **Status**: Live.
- **Upstream PR**: Yes (small CSS fix with no schema or wire changes).

### Nightly updates and a one-year Claude sign-in

The fork now looks for a new OpenBot release every night at 23:00. It restarts OpenBot only between 23:00 and
03:00, and only when no agent works. A build that is not ready in time goes in the next night. An update
that would renumber a database change that already ran does not go in. The repair step after a restart now
waits for the data drive; before, it failed when the drive was late. A new command saves a one-year Claude
sign-in, so the short one no longer runs out.

- **Status**: Live.
- **Upstream PR**: No (this machine only).

## 25 December 2026

### Outside tools can feed the Board

A tool that is not an OpenBot agent, such as an assistant that reads GitHub mail, can now add cards to the
Board. Each card has a key, so the same feed can run again without duplicates, and a link to the pull request
or issue. The tool can add 50 cards at a time, search the cards, and read which ones changed status. New cards
always wait in Backlog until a person or an agent releases them. The tool gets its own key that opens only the
Board. It works on the computer that runs OpenBot, in channels with an agent that has **Local scripts** on.
`docs/automation.md` has the details.

- **Status**: Live.
- **Upstream PR**: Yes (useful for anyone who feeds work from another tool).

### Post to GitHub as your own account

Comments, pull requests, workflow actions and new commits show your GitHub account, not
`openbotgit[bot]`. It is on by default. The switch is in the GitHub connection settings.

- **Status**: Live.
- **Upstream PR**: Yes.

## 24 December 2026

### Mirror stopped channel tasks on the Board and raise handoff cap

Multi-agent channel runs now allow up to 20 automatic handoffs before pausing (raised from 8), so normal batches of builds, reviews, visual checks, and fixes finish without stopping early while keeping a loop guard. Scheduled channel routines can now park unreleased Backlog cards on the Board (releasing cards still requires a person, and agent-initiated handoffs still cannot create cards). Paused and failed channel and routine tasks are automatically mirrored into **Needs you** on the Board without re-dispatching them, retrying a stopped parent task resets its whole branch cleanly, and cancelling syncs both ways between the channel and the Board.

- **Status**: Live.
- **Upstream PR**: Maybe (small workflow improvement for teams using routines and the Board).

### Add a message with Send to channel

**Send to channel** now opens a small box before anything is posted. You can write an optional message, and
**Send** (or Ctrl+Enter) posts it above the forwarded text and opens that channel. Before, the text only went
into the channel's composer. Channel messages now have **Send to channel** too, to any other channel. Text is
forwarded, attached files are not. The mobile app is unchanged.

- **Status**: Live.
- **Upstream PR**: Yes (renderer only, no wire or schema changes).

## 23 December 2026

### Require mixed model families and agent Board tools

Adds a per-channel setting **Require mixed model families** (on by default, toggleable in Channel settings) and agent tools for reading, creating, and updating unreleased Board cards scoped to the current channel. When the setting is on and only one model family (such as Anthropic, Google, or OpenAI) is available without usage limits, agents can park multi-agent work on the Board in Backlog tagged `awaiting-mixed-models` instead of running single-family. Parked cards release automatically once at least two model families are available again or when the setting is turned off.

- **Status**: Live.
- **Upstream PR**: Maybe (useful for multi-provider teams; upstream would want mobile app coverage as well).

### Computer Use survives a Hyprland restart

On Linux x64, OpenBot now ships the KovaForge build of the Computer Use driver: the same 0.84.1 that upstream OpenBot uses, plus one fix. When Hyprland restarts, or OpenBot starts without Hyprland's session name, the stock driver keeps calling a socket that is gone and cannot list windows. The fixed driver finds the running Hyprland session itself. macOS, Windows and Linux on ARM keep the stock driver.

- **Status**: Live.
- **Upstream PR**: No for OpenBot. The driver project has its own fix, so this goes away when OpenBot pins a driver release that has it.

## 22 December 2026

### Backport Claude Opus 5.6 and Sonnet 5.6 Medium default and pricing

Backports upstream commit `63f181cd25` (`#36541`, landed on `upstream/main` after `v0.94.0`): adds built-in `claude-opus-5-6` and `claude-sonnet-5-6` model entries, defaults both to `medium` effort instead of `high`, adds Anthropic Usage pricing (`$4/$0.20/$20` for Opus 5.6 and `$2/$0.10/$10` for Sonnet 5.6), and enables automatic offload of small background tasks to Claude Haiku 5.5.

- **Status**: Live.
- **Upstream PR**: Already upstream (`#36541`, drops cleanly on the next upstream release merge).

### Keep Send enabled during reconnect and self-heal stuck reconnects

The desktop client can no longer get stuck showing "Reconnecting..." when a server connection sequence advances or transport flickers mid-load: workspace loading now tracks load ownership, always clears stale loading flags, and self-heals if recovery settles online behind the current connection sequence. Across Channel, Agent, and Direct chats, the Send button and Enter shortcut stay enabled while reconnecting or reloading, attempt the send immediately, and nudge reconnection in the background without disabling the composer (real guards such as archived channels, active uploads, voice recording, and required provider updates stay enforced).

- **Status**: Live.
- **Upstream PR**: Yes (self-contained renderer resilience fix with no wire or schema changes).

## 20 December 2026

### Open a channel in a new window

Right-clicking a channel in the sidebar now offers **Open in new window** and shows an open-in-window indicator while that window is open, matching agent chat windows. Each popped-out channel runs as its own top-level desktop window titled with the channel name so it can be moved to any desktop workspace, keeps live updates flowing even when the main window switches servers, leaves main-window selection untouched, opens clicked agents in their own chat window, and closes automatically if the channel is deleted or archived.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained desktop windowing parity with agent chat windows, reusing existing translated strings).

### Display-only `+kovaforge.<N>` version suffix

Version labels in Settings -> Updates, Server Settings -> Updates, update status details and the macOS menu bar show the upstream version with a `+kovaforge.<N>` build suffix (for example `0.92.0+kovaforge.7`), where `<N>` is counted automatically at build time from the fork commits since the merged upstream release tag. `package.json` and all updater, Windows installer and compatibility checks keep the plain upstream `X.Y.Z` version so automatic upstream merges and auto-updates continue without conflicts.

- **Status**: Live.
- **Upstream PR**: No (fork-specific build label).

## 19 December 2026

### Private GitHub backup of OpenBot settings

The server owner can switch on a backup of OpenBot's shareable settings to a private GitHub repository that they choose. In Settings, General, "Configuration backup", the owner enters the repository address, a folder inside it and a branch, then turns it on. OpenBot checks that the repository is private and is the one the owner named, then commits a plain-text copy of the settings into `<folder>/settings/`. Other files in the repository are never touched. It groups changes made close together into one commit, skips a copy that is identical to the last one, and shows the last result and any error. "Back up now" runs it on demand. If the branch moved in the meantime, it retries and then reports a conflict instead of overwriting anyone's work. The copy covers agent and channel settings (reporting lines, folders, provider accounts, skills, flow positions, instructions, webhook definitions without URL or secret), integrations, workflows, policies and the owner's desktop preferences, and only the owner's entry of per-member settings. Passwords, tokens, API keys, webhook secrets, chat history, files and the database are never part of the copy, and the whole upload stops if anything looks like a secret. It is off until the owner turns it on, and the repository and folder are never built in.

- **Status**: Live.
- **Upstream PR**: Maybe (useful to any owner, but upstream would want the GitHub app permission and translations settled first).

## 14 December 2026

### Channel routing and session failures recover by themselves

When a channel lead hits a usage limit or provider error while routing a new message, OpenBot tries the lead's ready automatic backup models and other ready channel members in the same turn. If every model is at its limit, the task stays queued instead of pausing forever. When a channel assignment cannot start because a model is unavailable or limited, the agent fails over to its ready backup in place, and reassignment skips exhausted members. When a stale provider session returns HTTP 404 (`NOT_FOUND`), OpenBot retires that session and continues on a fresh session automatically.

- **Status**: Live.
- **Upstream PR**: Yes (self-contained backend resilience fix).

## 13 December 2026

### Separate Windows client

The optional KovaForge Windows installer now installs as plain OpenBot (from `kf-win-0.95.0`): it
replaces a stock install in place and keeps its profile and sign-in. It checks KovaForge releases and verifies the installer against the signing certificate in the app.
`electron-builder.kovaforge.cjs` signs all bundled `.dll` and `.node` binaries alongside executables,
`verify:package:win --kovaforge` requires a desktop or standard user trust context (never `KovaForgeSign`),
and `scripts/kovaforge-windows-upgrade.ts` verifies the previous `OpenBot.exe` exits (grace timeout then force-stop) before launching an upgraded binary.
First signed release `kf-win-0.88.0` is live on `KovaForge/openbot` and deployed on `SHAREX-NB1`.

- **Status**: Live.
- **Upstream PR**: No.

## 12 December 2026

### Team chart in rows

The Team chart puts managers above their direct reports. Arrows show who reports to whom.
Fold a branch to make more space. A narrow pane shows an indented list with manager names.
The List view keeps model and quota details.

- **Status**: Live.
- **Upstream PR**: Maybe (depends on the Team chart).

### One Team chart across desktops

The Team page shows who reports to whom. Owners and admins can preview and save changes for
everyone on the server. Bring the other desktop to the front to see the latest chart. Use List
to see the full model and quota details.

- **Status**: Live.
- **Upstream PR**: Maybe (could follow adoption of the Team page and its optional server capability).

## 9 December 2026

### Fork updates resolve merge conflicts, then wait for review

When an upstream release conflicts with the fork, the update no longer stops. It merges in a separate folder and
lets Claude resolve the conflicts in a sandbox that sees only that folder (keeping upstream and fork behavior,
editing only the conflicted files). It runs the type checks and keeps the result on a local `fork-update/<release>`
branch for review. Nothing is pushed, tested or deployed until a reviewer merges that branch; the next update then
runs the fork's tests and deploys it. A clean merge is now also checked before it is built, and the merge never
touches the shared working copy.

- **Status**: Live.
- **Upstream PR**: No. Tooling for running a fork on this machine.

### Team page

A **Team** entry in the side rail, just above Usage. One card per agent shows:

- its model, the account it runs on, and its effort level;
- how much quota is left on that account for that model, per window (5-hour, weekly), and when each resets;
- whether it is working, idle, stopped at a usage limit (and until when), or running on a backup model (and
  which model it goes back to);
- the model of its next turn when a change is waiting;
- its backup models, and the quota left on each (shown when the viewer can administer the server).

A row at the top counts members, working, on backup, at a limit, and under 10% quota left. Also in search.

Desktop only. The phone app's menu is built into the App Store app, so a fork cannot add to it.

- **Status**: Live.
- **Upstream PR**: Maybe. Useful to anyone with several agents; upstream would want it in the phone app and the
  web client too.

## 7 December 2026

### Side tasks get their own copy of a repository

When an agent splits work into side tasks on a git repository, each task gets its own working copy (a git
worktree) on its own branch, so two tasks never edit the same files. When a task ends, the copy and branch are
deleted only if nothing in them would be lost. For agents limited to their own folders, the git commands run in
a sandbox (bubblewrap on Linux, sandbox-exec on macOS). Channel tasks do not get their own copy yet.

- **Status**: Live.
- **Upstream PR**: Maybe. Upstream has no equivalent; it is a large change and they would review the sandbox
  closely.

### Workflows survive a restart and retry by themselves

An AI or condition step that was running when OpenBot restarted runs again, and a running agent step continues
through restart continuation. An AI or condition step that failed for a passing reason (provider busy, offline,
usage limit, time-out), or an agent step whose hand-off failed, tries again after 5, 20 and 80 minutes, at most
3 times. Image, output, and already-started agent steps are not repeated automatically.

- **Status**: Live.
- **Upstream PR**: Yes.

### Work cut off by a restart continues

When OpenBot restarts in the middle of an agent's turn (own chat, side task, teammate request or channel task),
the agent picks the work up again after the restart, with a warning to check anything it may have half done.
Routine runs, messages to outside services, and payments are never repeated.

- **Status**: Live.
- **Upstream PR**: Yes.

### Backup models tried in order for a failed channel task

When a channel task fails, the agent tries each of its automatic backup models in order before the task is
reassigned. A model that just failed is skipped by other agents for 10 minutes, and the agent stays on the
chosen backup until the chain ends instead of jumping back.

- **Status**: Live.
- **Upstream PR**: Maybe, together with [A failed channel task continues or moves on by itself](#a-failed-channel-task-continues-or-moves-on-by-itself).

### Improvement proposals

`docs/proposals/` holds the fork's improvement proposals. OBIP001 compares OpenBot with t3code and sets the
build order that the entries above follow.

- **Status**: Live.
- **Upstream PR**: No. Planning for this fork.

### Desktop app reopens after an update

After a fork update switches builds, the desktop app opens again by itself if it was open.

- **Status**: Live.
- **Upstream PR**: No. Part of the fork's own update.

### A failed channel task continues or moves on by itself

A new setting, "When a channel task fails" (Server settings): continue the task once automatically, then reassign
it to another member, then ask ([Backup models tried in order for a failed channel task](#backup-models-tried-in-order-for-a-failed-channel-task)
extends the continue step to try the agent's backup models in order).

- **Status**: Live.
- **Upstream PR**: Maybe. Already wired on desktop and web, and an unmodified phone app safely ignores the optional
  field; upstream would want the setting in the phone app too.

### MiniMax waits for its plan to reset

An agent on a MiniMax Token Plan that runs out waits for the plan to reset, read from MiniMax, instead of failing.

- **Status**: Live.
- **Upstream PR**: Yes. Small and self-contained.

### Safe fork updates with A/B slots and rollback

Fork updates build into a spare copy of the app, wait until no agent is working, switch, and check that the new
build starts, stays up and signs in. If it does not, the old build and its data come back by themselves.

- **Status**: Live.
- **Upstream PR**: No. Tooling for running a fork on this machine.

## 4 to 5 December 2026

### Fork updates instead of stock updates

OpenBot's own updater is off, so a stock build never replaces the fork. A timer merges each upstream release into
the fork and deploys it every 2 days.

- **Status**: Live.
- **Upstream PR**: No.

## 1 to 2 December 2026

### One Linux background service for the server and the desktop app

On Linux, OpenBot runs as a background service that starts by itself, and the desktop app connects to it as a
client with shared settings. Agents keep working when the window is closed.

- **Status**: Live.
- **Upstream PR**: Already open: [#20658](https://github.com/nightly-labs/openbot/pull/20658).

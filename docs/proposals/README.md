# OpenBot Improvement Proposals (OBIP)

A proposal describes a change to this fork: the problem, the design, key files/tests, and whether it should be offered upstream as a pull request. Numbers are assigned consecutively and are never reused.

## Rules

- Name files `OBIPnnn-short-title.md` with the next free three-digit number.
- Start each file with a metadata table (`Status`, `Group`, `Upstream PR`, `Author`, `Date`, `Sources`).
- Valid `Status` values: `Draft`, `Accepted`, `Rejected`, `Done`, or `Replaced by OBIPnnn`.
- Every claim names the file, commit, or test that supports it, or states that it was not checked.
- This repository is public: include no secrets, local paths, hostnames, or personal data.
- For upstream PR eligibility, follow [CONTRIBUTING.md](../../CONTRIBUTING.md): external contributors may open a PR without an issue only for bug fixes and small non-behavioral cleanups; new features, UI/behavior changes, migrations, IPC/Team API additions, and security boundaries require a feature request issue with the `approved` label first.

## Group A: Direct upstream PR candidates (bug fixes and resilience, no issue required)

Self-contained fixes and resilience improvements that match [CONTRIBUTING.md](../../CONTRIBUTING.md)'s direct-PR criteria.

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP007](OBIP007-sidebar-idle-cursor.md) | Normal arrow cursor when hovering over the sidebar | Done | Direct PR |
| [OBIP008](OBIP008-reconnect-send-readiness.md) | Keep Send enabled during reconnect and self-heal stuck reconnects | Done | Direct PR |
| [OBIP009](OBIP009-member-sidebar-privacy.md) | Hide empty sidebar categories from non-admin members | Done | Direct PR |
| [OBIP010](OBIP010-minimax-plan-reset-wait.md) | MiniMax Token Plan reset wait | Done | Direct PR |
| [OBIP011](OBIP011-restart-continuation-and-workflow-retry.md) | Restart continuation and automatic workflow retry | Done | Direct PR (2 PRs) |
| [OBIP012](OBIP012-channel-routing-and-session-recovery.md) | Channel routing, stale-session recovery, and failed-task handling | Done | Direct PR (12.1 delta only; keep 12.2-12.3 in fork) |
| [OBIP028](OBIP028-antigravity-runaway-invented-prompt-stop.md) | Stop runaway Antigravity invented-prompt answers | Accepted | Direct PR |

## Group B: Upstream issue-first feature candidates (require `approved` issue before PR)

Valuable features that add UI, Team API capabilities, migrations, or security boundaries. Open an upstream feature issue first and submit a PR only after a maintainer adds `approved`.

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP005](OBIP005-team-org-chart.md) | Team page, reporting org chart, row layout, and dotted-line links | Done | Wait on [#27047](https://github.com/openbot-hub/openbot/issues/27047) |
| [OBIP006](OBIP006-channel-kanban-board.md) | Channel Kanban Board suite (scheduling, notices, external feed, autopilot, mirroring) | Done | Issue first (full Board pitch only; no upstream Board exists) |
| [OBIP013](OBIP013-chat-ux-and-windowing.md) | Chat UX and desktop windowing (timestamps, Send-to-channel note, pop-out channels, agent hover) | Done | Issue first (4 small PRs) |
| [OBIP014](OBIP014-global-agent-activity-pill.md) | Global agent activity status pill with active feed | Done | Issue first |
| [OBIP015](OBIP015-member-display-names-and-email-privacy.md) | Member server display names and email sender privacy | Done | Issue first |
| [OBIP016](OBIP016-github-post-as-account.md) | Post GitHub activity as the connected user account | Done | Issue first (check overlap with `merge-as`) |
| [OBIP017](OBIP017-channel-computer-handoff-and-sharing-policies.md) | Private channel computer handoffs (7-day queue) and shared-computer policies | Done | Issue first (2 issues, decoupled from Tailscale UI) |
| [OBIP018](OBIP018-dm-channel-routines.md) | Manage channel routines from direct chats | Done | Issue first |
| [OBIP019](OBIP019-waiting-cards-persistence-and-visibility.md) | Waiting cards stay open, stand out, and warn before typed answers | Done | Issue first |
| [OBIP020](OBIP020-task-git-worktrees.md) | Isolated git worktrees for agent side tasks | Done | Issue first (low priority; large sandbox surface) |
| [OBIP029](OBIP029-stop-channel-run-from-direct-chat.md) | Stop a stuck channel run from direct chat | Accepted | Issue first |
| [OBIP030](OBIP030-key-card-handover-and-agent-close.md) | Hand a key to the agent, agent card close, and forms that close on save | Accepted | Issue first |
| [OBIP031](OBIP031-typed-channel-requests-in-agent-threads.md) | Change channels from a typed message in an agent's or routine's thread | Accepted | Issue first |
| [OBIP032](OBIP032-routine-questions-in-main-chat.md) | Routine questions are answered in the main chat | Accepted | Issue first |
| [OBIP035](OBIP035-outside-card-safety-check.md) | Routines may start outside cards after a safety check | Accepted | Issue first |

## Group C: Already open upstream PRs

Already submitted to `openbot-hub/openbot`; no new PR needed.

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP021](OBIP021-linux-unified-daemon.md) | Unified Linux user daemon and local-daemon Mobile Connect | Done | Open: [#20658](https://github.com/openbot-hub/openbot/pull/20658) |
| [OBIP022](OBIP022-approvals-inbox.md) | Top-level Approvals inbox page, rail badge, and `approval_items` tool | Done | Open: [#44453](https://github.com/openbot-hub/openbot/pull/44453) |

## Group D: Fork-only product features (keep in fork)

Tailored to this fork's multi-provider policies, Tailscale environment, or governance conventions, plus temporary backports now superseded upstream.

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP023](OBIP023-quota-orchestration-ballast-and-free-reset.md) | Quota orchestration: Ballast, Free-Reset Mode, mixed model families, header badges | Done | Keep in fork |
| [OBIP024](OBIP024-unified-devices-tailscale-view.md) | Unified Devices page with merged Tailscale peers | Done | Keep in fork |
| [OBIP025](OBIP025-private-github-config-backup.md) | Private GitHub backup of OpenBot settings (alerts and secret-filter tuning) | Done | Keep in fork |
| [OBIP026](OBIP026-fork-governance-and-cli-settings.md) | Fork governance settings, CLI settings, and superseded upstream backports | Done | Keep in fork (26.4-26.5 already upstream) |

## Group E: Fork operations, packaging, and distribution (never PR)

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP027](OBIP027-fork-updates-packaging-and-distribution.md) | Fork updates, A/B slot switching, packaging, and distribution infrastructure | Done | Never PR |
| [OBIP033](OBIP033-install-hold.md) | Hold new work so that a staged build can be installed | Accepted | No |

## Group F: Draft research and unbuilt proposals

Early comparative proposals kept as `Draft` reference material.

| Number | Title | Status | Upstream PR |
| --- | --- | --- | --- |
| [OBIP001](OBIP001-t3code-gap-analysis.md) | Orchestration and delegation features from t3code | Draft | Reference only (parts shipped in OBIP011, OBIP012, OBIP020) |
| [OBIP002](OBIP002-coding-prompt-and-meter.md) | A measured coding prompt and a context meter, from Freehand | Draft | Not built |
| [OBIP003](OBIP003-quota-pool-backups.md) | Backup models that skip a spent quota group, from model-orchestrator | Draft | Not built in full (Gemini pool holds shipped in OBIP023) |
| [OBIP004](OBIP004-agent-rule-checks.md) | Checks that real agents follow the safety rules, from Orca | Draft | Not built |

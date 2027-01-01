# OBIP006: A Kanban board for scheduled channel tasks

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates (large product area; upstream has no Board) |
| Upstream PR | Issue first only if pitching the full Board product area; sub-features cannot be PR'd standalone |
| Author | KovaForge |
| Date | 2026-12-13 (updated 2026-12-29) |
| Compared | [OpenBot](https://github.com/KovaForge/openbot/tree/f272c06681215776e1b3ebaca26b1e84a60db2bd) at `f272c0668`; [Hermes Agent](https://github.com/NousResearch/hermes-agent/tree/bebda65f463ba881ae09d5a7445a2ef803ad9cc9) at `bebda65f4` |
| Method | Source review only. No runtime tests or code copied. |

## Problem

Planning future work in a channel means either sending the request now or remembering to send it later.
Threads let the user start and track work with a specific agent, but the desktop composer requires an
agent when it submits the task (`src/renderer/src/features/tasks/TasksView.tsx:447-484`).
The board should let the user plan and prioritise work without choosing an agent or reposting the brief.
The channel stays the place where the work happens and the conversation lives.

## What Hermes does

| Pattern | Proposal for OpenBot |
| --- | --- |
| Hermes parks a card until a saved time, then rechecks whether it can run. Its scheduler wakes due cards in a transaction. See [schedule command](https://github.com/NousResearch/hermes-agent/blob/bebda65f463ba881ae09d5a7445a2ef803ad9cc9/hermes_cli/kanban.py#L1009-L1025) and [wake logic](https://github.com/NousResearch/hermes-agent/blob/bebda65f463ba881ae09d5a7445a2ef803ad9cc9/hermes_cli/kanban_db_schedule.py#L129-L149). | Use durable cards and a separate start and due date. A start date controls eligibility. A due date tracks the deadline and does not start a run. |
| The [Hermes dispatcher](https://hermesagent.com/docs/user-guide/features/kanban#concepts) claims eligible cards and starts assigned profiles. | Dispatch to a channel, not to a Hermes profile. Reuse OpenBot's channel lead and routing, and leave execution with the existing agent scheduler. |

## Related upstream requests

| Upstream request | How OBIP006 addresses it |
| --- | --- |
| [#10120](https://github.com/nightly-labs/openbot/issues/10120): a persistent board with draggable cards that people and agents can both update. | Keep one board across channels. People create and order cards; linked agent work updates their status. Direct card editing by agents is a follow-up, not required for agents to pick up released work. |
| [#21726](https://github.com/nightly-labs/openbot/issues/21726) and its [agent pickup follow-up](https://github.com/nightly-labs/openbot/issues/21726#issuecomment-7602076982): live cross-agent status, a link to the original work and agents taking work from the board. | Show the assigned agent, filter by agent and open the linked request from the card. Releasing a card sends it through its channel once it is eligible. The board is not just another view of Threads. |
| [#8264](https://github.com/nightly-labs/openbot/issues/8264): named owners, deadlines, approval states and evidence. A [follow-up](https://github.com/nightly-labs/openbot/issues/8264#issuecomment-7374648449) asks for a personal to-do view linked to agent status. | Keep My Day as the user's shortlist. Show why a card needs attention, the last meaningful update and any result or evidence links already attached to the request. Reuse the channel's approval and feedback flows. |
| [#22127](https://github.com/nightly-labs/openbot/issues/22127): prevent two agents from accidentally taking the same job. | Keep dispatch idempotent. Reuse channel routing and explicit delegation rather than letting agents compete to claim any card. |

The existing board requests establish the need for visibility and collaboration. OBIP006 adds a
required start date distinct from the due date, channel-based routing, quota-aware priority and
event-driven dispatch. Human assignees, a separate review queue and general dependency graphs
are outside v1.

## What the user can do

- Open **Board** and see one list of cards across the server's channels. Filter it by channel, assigned agent or **Needs you** without creating another board.
- Create a card with a title, description, existing channel, required **Start date** and separate **Due date**. Both dates can take a time. Use the board's displayed time zone; a date without a time starts at the beginning of that day or is due at the end of that day, respectively. Reject a due date earlier than the start.
- Save as **Backlog** if the brief is not ready. Choose **Schedule** to release it when the start date arrives. A card with a past start becomes **Ready** only after the user releases it. At its start time a scheduled card becomes eligible, not guaranteed to run immediately.
- Add actionable **subtasks** inside a parent card. By default they inherit the parent's channel and dates; any may be overridden. Each has its own state and quota wait. It cannot run until the parent is released from Backlog, and it cannot start before either its own start or the parent's start. With subtasks, the parent is a roll-up rather than a second copy of the work. It stays open until its subtasks are done. A card that has dispatched a channel request cannot become a roll-up in v1.
- Drag to **reorder** pending cards and reorder subtasks within their parent. Provide **Move up** and **Move down** as keyboard-accessible alternatives. The higher ranked eligible board item goes first if contenders are waiting for the same agent. Persist the order across clients. Reordering does not change dates, start a card early, bypass quota or interrupt work already running. Use explicit actions, not the reorder gesture, to change a card's state.

## What the personal to-do app gets right

Checked against the current to-do app source. The references below are relative to that app's source
root. This borrows interaction patterns only. No code, task data or account settings move between apps.

| Pattern from the to-do app | Adapt it for agent work |
| --- | --- |
| **My Day** is a deliberately selected shortlist. Unfinished items stay selected after midnight (`src/server/repo.ts:188-197,304-320`). | Add a **My Day** view and **Add to My Day** to the card menu. Store the selection per user. Carry unfinished cards forward until removed or done, even when they wait on quota or approvals. Pinning is a display choice: it does not release a card or change its start, deadline or dispatch rank. |
| **All Tasks** keeps normal work separate from completed work, and My Day calls out overdue tasks that were not selected (`src/App.tsx:187-192`; `README.md:54-56`). | Keep the full Board available. Show an **Overdue outside My Day** count or filter so focusing on a shortlist cannot hide missed deadlines. Add **Show completed** to the full Board and show **Completed today** in My Day without crowding tomorrow's list. |
| Completion time is recorded quietly and several tags can belong to one task (`src/shared/types.ts:17-30`; `src/server/repo.ts:185-197`). | Record when the linked work actually completes, separately from its due date. The run result sets the default completion state; pinning, hiding or viewing a card never completes it. Allow multiple lightweight tags for filtering across channels. Tags do not route work or override priority. |
| **Steps** are an ordered checklist with a visible progress count. Ticking a step does not complete the task (`src/TaskDialogs.tsx:29-86`). | Show subtask progress on the parent card, for example **2 of 4 done**, without opening it. Keep a checklist step distinct from an actionable subtask: a step is part of one agent's brief and never spends quota on its own. Separate checklist editing can follow after v1. |
| **Focus Sprint** is a daily shortlist that clears at midnight while unfinished cards remain in My Day (`README.md:7-13,44-50`; `src/App.tsx:248-270`). | Consider a later **Focus Sprint** view for today's targets, with completed and waiting counts. Reset only sprint membership, never cards or active runs. It must not become another priority queue or override dates or quota. |

## Dispatch, quota and status

1. Store board cards and their rank on the host. Derive **Backlog**, **Scheduled**, **Ready**, **In progress**, **Needs you** and **Done** from release, timing and execution. Keep **Overdue** and **At risk** as flags, not columns. Show blocked or failed cards in **Needs you** with a reason.
2. At or after the effective start, create one linked channel request per executable card. Preserve a stable submission ID across restarts and retries so a crash does not repost the brief or create a duplicate run. Recheck that the channel still exists and that the submitting user can use it. If not, ask for a new channel or user action; do not silently reroute.
3. Use existing channel routing to assign work and update the card from linked task events. Channel execution already has distinct execution threads and the agent drain scheduler controls turns (`docs/architecture/channels-and-messaging.md:321-353`). Keep rank effective up to run start, including when already routed tasks are waiting on the same agent. Do not change the ordering of ordinary channel messages. Show the assigned agent or agents, the last meaningful update, the channel link, and the result or evidence links already available to the viewer. Before routing, show that the card has no assigned agent yet. If it needs the user, distinguish an approval from a question or a failure and link to the existing action or conversation. Feedback goes to the linked channel request, not a second comment feed.
4. Use the existing quota gate and permitted model backups, not a second quota tracker. The gate already checks the provider, model and account and rechecks a held window (`src/backend/agent/usage-limit-gate.ts:611-638`; see also [OBIP003](OBIP003-quota-pool-backups.md)). When no eligible route can run, show **Waiting for quota** with the reset time if known. Resume automatically when the gate clears. Flag **At risk** if the known reset is later than the due date. If reset is unknown, say so rather than guessing. Do not move the due date or silently switch agent, account or quota policy.
5. If the host was offline, pick up eligible work after restart. An overdue card still runs unless the user has stopped it. Deduplicate dispatch and let OpenBot's existing approval and permission checks continue to apply.

### Change, cancel and retry

- Before a request is posted to a channel, the user can edit the brief, channel or dates. Recheck
  eligibility against the saved edit. Cancel a pending card to prevent dispatch and retain its history.
  Cancel and dispatch must check the same saved state, so a cancel cannot look successful while the
  board silently posts the task.
- Once the request has been posted, do not silently rewrite or move it. Send follow-up instructions in
  the linked channel. **Stop** uses the existing channel controls to stop work that is queued or running.
  **Retry** is an explicit action after a stop or failure. It continues the existing request or failed
  part, preserving the link, history and successful results rather than reposting the brief or rerunning
  successful work. If the request cannot be resumed, show the reason instead of silently starting another.
  Retries still respect permissions, start dates and quota.
- Cancelling a parent cancels its unstarted subtasks. If any linked subtask work is running, show
  which work is active and ask before stopping it and cancelling the parent. If the user declines,
  leave the parent and its subtasks as they were. Do not erase completed results.

### When a card is done

A channel request can route work to more than one agent. A card is **Done** only once every required
part of its linked request succeeds. A parent with subtasks is **Done** only when all required subtasks
succeed. A reply from one agent, a partial result, or a cancelled part is not success. Show the
individual part and reason in **Needs you** when a required part fails, is blocked or needs approval.
Keep successful results visible while other parts are still open.

### When the board wakes

Dispatch is event-driven. Keep one one-shot timer per host for the earliest future start among
released cards. Re-arm it when scheduling edits change that start. When the timer fires, recheck the
current time and eligibility before dispatch; a card never starts early. If nothing is scheduled,
there is no timer.

Recheck affected cards when they are released, edited, cancelled or reordered, when the existing
quota gate reports a release, or when agent capacity becomes available. On host startup, reconcile
persisted cards and requests once and arm the next timer. Use the existing quota gate for any
provider rechecks; the board adds no recurring scan or model call just to check for work.

## Order of work

1. Add host-side card storage, dates, subtask relationships, ordering and a Board view with create, edit, schedule, filters, reorder controls and the per-user My Day view.
2. Connect release to the existing channel path, with restart recovery, duplicate protection and run status on the card.
3. Wire board order into eligible dispatch and project quota holds. Test through a real channel on one host before making the board available to joined clients. Older hosts should keep their existing Threads and channel views.

## Acceptance checks

- Change the channel or start date before dispatch and verify that only the saved values are used. Cancel before dispatch and verify no request appears after the start time or after a restart. After dispatch, stop and retry a failed part on the same linked request, without reposting or repeating successful work.
- A subtask with a past start cannot dispatch while its parent is in Backlog. Cancelling a parent prevents its pending subtasks from starting. A parent with a running subtask shows what would stop and leaves it running if confirmation is declined.
- Route a card to two agents. One success does not mark it Done. An approval or failure identifies the part that needs attention; the card becomes Done only when both required parts succeed.
- Schedule a task in a channel. It never posts or starts before its start date. Closing the UI does not stop a running host from dispatching it. Restarting the host after the start date catches up without duplicates.
- With no future starts and no changes, the board stays idle. Changing or cancelling the earliest scheduled start re-arms or removes the single timer. A quota or capacity release wakes waiting work without a periodic board scan.
- A spent quota window leaves an eligible card waiting. A reset later than the deadline marks it at risk, and an unknown reset is shown as unknown. When quota returns, the card can start without an edit.
- Reorder two pending cards routed to the same agent while quota is held. The higher one starts first when quota is available, provided both are eligible. Moving a future card to the top does not start it early.
- Two subtasks can be scheduled or held separately. Their parent shows a completed count, does not run as a duplicate and cannot close while either remains open.
- A deleted or inaccessible channel blocks dispatch rather than posting in another room. A linked run that needs approval shows **Needs you** with the reason. Its link opens the right channel request for the user to approve or reply. The board updates after the resulting channel event without needing a separate comment or approval store.

- Add a scheduled card to My Day and roll the clock past midnight. It stays selected until removed or done, still cannot run before its start, and keeps its dispatch rank. An overdue card outside My Day remains discoverable. Completing a run records its completion time without changing its due date.

## Out of scope for v1

A separate Focus Sprint, checklist editing, recurring cards, location reminders, direct agent editing
of board cards, human assignees, a separate review queue, arbitrary dependencies between cards,
automatic deadline changes, changes to quota policy, and migrating existing Threads or channel history
onto the board.

## Shipped Board suite (v1 and extensions)

All Board capabilities below are live in the fork and depend on the host-side Channel Board foundation (`channel-board-v1`, `src/backend/channel-board-*.ts`, `packages/ui/src/features/board/BoardPage.tsx`):

1. **Base Channel Kanban Board (`OBIP006` v1):** Host-side card storage, subtasks, Backlog/Scheduled/Ready/In progress/Needs you/Done derivation, drag/keyboard reorder, My Day shortlist, and event-driven dispatch (`92d23f17c0` ensures fresh upstream profiles create the board tables).
2. **Optional `startAt` and quota-aware auto-scheduling (`59594e0540`, `6c16acca3a`, `18c5d1ca7e`):** Zero-migration optional `startAt` (`""` in SQLite decoded to `null`); Backlog cards stay unscheduled until released; `computeAutoScheduleStartAt` starts immediately when idle, pushes past channel quota holds (`quotaResetAt + 5m`), staggers 90m same-channel / 30m cross-channel snapped to 5m boundaries, and pulls inside `dueAt - 30m`.
3. **Board card notifications (`0fbaef50a7`, `3b5eb0e005`, `e141f6c883`):** Zero-LLM `board-notice` events over `board-notices-v1` when a card starts, finishes, or moves to Needs you, delivered on desktop and paired phone with a per-computer `boardNotifications` setting (`src/backend/channel-board-notices.ts`).
4. **Outside tools feed the Board (`16cf544d59`, `6076d9997f`, `6494c36533`, `b961516e23`):** Board-only token and HTTP routes in the Local scripts server (`src/main/automation-board.ts`, migration `0090-board-card-sources.ts`, side tables for `dedupeKey`, sources, and activity), batching up to 50 Backlog-only cards with fail-closed prompt-injection and auto-release guards.
5. **Agent Board autopilot tools (`board_list`, `board_create`, `board_update`):** Zero-migration tools (`src/backend/agent/board-agent-tools.ts`) reusing `board_card_sources` dedupe keys during local person turns or genuine scheduled routine runs (excluding webhooks, scripts, handoffs, waits, and delegated subtasks). Both `board_update` and `channel_board_update` also support `completed: true` to mark finished or superseded Backlog and not-yet-dispatched Scheduled leaf cards done (outside cards require a local person turn). The one exception for dispatched cards: the channel lead may complete a `channel-stopped` card with no queued, running or waiting task (`lead-closed` tag, stopped tasks cancelled, outside cards excluded).
6. **Mirror stopped channel tasks on the Board and raise handoff cap (`b55faaceaf`):** Raises `CHANNEL_ASSIGNMENT_LIMIT` from `8` to `20`, allows scheduled channel routines to park unreleased Backlog cards, auto-mirrors paused/failed channel and routine tasks into **Needs you** without duplicate dispatch, deduplicates top-most retry/cancel, and syncs terminal states two ways.

## Upstream PR readiness

**Issue first (full Board pitch only).** `upstream/main` has no Channel Board (`channel-board-store.ts` and `BoardPage.tsx` do not exist upstream), so none of items 2 through 6 can be opened as standalone PRs. Pitch the base Board first (building on `#10120`, `#21726`, `#8264`, `#22127`), or keep the suite in the fork.

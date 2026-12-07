# OBIP001: Orchestration and delegation features from t3code

| Field | Value |
| --- | --- |
| Status | Draft |
| Author | Declan Murphy (advisor and code review) |
| Date | 2026-12-07 |
| Compared | [pingdotgg/t3code](https://github.com/pingdotgg/t3code) `main` at `4ecbea7a` (2026-12-07) with this fork's `main` at `e21c4a6f7` |
| License | t3code is MIT (`LICENSE:12`). We can use its ideas, and its code with its copyright and permission notice. |

## Summary

t3code is ahead of this fork in two areas:

- Durable orchestration: work and workflow runs continue after a restart.
- Isolated delegation: a child task can run in its own git worktree, on another model, or on another
  machine, and it cannot get wider permissions than its parent.

This fork is ahead in teamwork: persistent named agents, channels, and automatic recovery of failed
tasks.

The first item to build is the continuation of turns that a restart stops (O1 with D1). It is small,
and on 2026-12-07 a restart stopped several agents and they did not continue.

## Method

- "Checked": we read the t3code source or documentation, and we searched this fork for an
  equivalent. Paths without a prefix are in this repository.
- "Partly checked" or "Not checked": the claim is from reading only, or we did not search this fork
  completely.
- We did not run t3code.

## Orchestration

| ID | t3code | This fork | Value | Effort |
| --- | --- | --- | --- | --- |
| O1 | **Restart continuation.** After a server restart, a turn that the restart stopped continues automatically. Its prompt tells the agent to make sure that a command that changes state did not already run before it runs it again. Loop guard: 3 continuations in 5 minutes. No continuation for archived or snoozed threads, or for a turn that waits for an approval. (`apps/server/src/orchestration-v2/RestartContinuation.ts`) | Own-chat turns cut mid-stream continue only when an active plan allows `requeueForPlan` (`src/backend/agent/boot-recovery.ts:330-358`, `src/backend/agent/turn-lifecycle.ts:700`); other cut or unanswered own-chat turns become `failed` (`:347-351`). `requeueAfterRestart` (`:360-364`, `src/backend/mailbox-store.ts:3739-3787`) re-queues only retryable routines and non-channel teammate results (`expectsReply === false`). Non-plan own-chat turns, side tasks, teammate requests, and channel task turns do not continue. Checked. | High | Small to medium |
| O2 | **Durable workflow runs.** The result of each step is saved, so after a restart the run continues from the last saved step. A failed code step (or an agent step that could not start while offline) pauses the run and tries again after 5, 20 and 80 minutes; an agent step that ran and gave up or timed out pauses for manual resume. `step.try` and `agent.try` return a failure as data, so the workflow can try another path, for example a stronger model. (`docs/user/workflows.md:88`, `skills/t3-workflows/SKILL.md:175`, `:390`) | A restart fails running `agent` and `llm` workflow steps (`src/backend/workflows/workflows.ts:760`, `:931`, `:1511-1517`); paid media jobs and pending `output` posts resume. Retry is manual only. Checked. | High | Medium for resume and retry; large for a full engine |
| O3 | **Workflow controls.** Durable `sleep`. `wait` for a signal from the CLI, a webhook, or another run (signals are kept for 7 days). `invoke` a child workflow and wait for its result. `pullRequests.wait` until the checks end or the PR merges. `onEnd` cleanup that always runs. `concurrency: N` for each workflow, and named locks (`within("builders", { limit: 1 })`). Question kinds, a required reason, tags, and a subject link on each run. A shared `store` between runs. Old versions stay available until their runs end. | Workflow step nodes: prompt, asset, llm, agent, image, trigger, condition, approval, output (`packages/contracts/src/ipc-workflows.ts:12`). We found no sleep, signal wait, child workflow, concurrency limit, or lock. Checked by search. | High for locks and PR wait; medium for the other controls | Medium for each |
| O4 | **Typed agent results.** An agent step must give data that agrees with a schema. The agent gets 2 correction prompts, then the step fails. Each try has a time limit. A `quiet` period lets an agent wait across turns. A turn that crashes gets 1 automatic retry. | We get JSON from the reply (`src/backend/structured-output.ts`). We did not find schema validation with correction prompts. Partly checked. | Medium | Small to medium |
| O5 | **PR watch.** A thread or workflow stops until the checks of a PR end, a review comes, or the PR merges. Then the agent continues. Only a top-level thread watches. (`apps/server/src/pullRequest/PullRequestWatchService.ts`) | No PR watch found. Agents check again and again. Checked by search. | Medium to high | Medium |
| O6 | **Checkpoints for each turn.** Git refs save the workspace before each turn. The Diff pane shows the changes of one turn, and the user can roll back a turn. A restore is refused while another run uses the same workspace. (`apps/server/src/orchestration-v2/CheckpointService.ts`, `CheckpointRestoreSafety.ts`) | No checkpoints for each turn, and no diff of one turn. Checked by search. | Medium to high | Large |
| O7 | **Workflow CLI.** `t3 workflow start/list/show/resume/cancel/signal/questions`, start keys that prevent duplicates, and `t3 thread start/send --wait --json`. | `openbot-cli` sends messages to agents and changes their models (`docs/automation.md`). It has no workflow commands. Checked. | Medium | Small to medium |

## Teamwork and delegation

### This fork is ahead (no action)

- Persistent named agents with roles, memory, models, and backup models. t3code gives work to child
  threads that have no name or memory.
- Channels: the request goes to the member whose area agrees with it. Channels also have a lead,
  subtasks with dependencies, transfer, and cancellation of a full task tree
  (`src/backend/channel-service.ts:1014`, `:3714`).
- Automatic recovery of a failed channel task: the task continues on each backup model of the agent,
  then moves to another member.
- People and agents in one chat. Steering of a queued message to another agent (`steerAgentMessage`).

### Gaps

| ID | t3code | This fork | Value | Effort |
| --- | --- | --- | --- | --- |
| D1 | **Delegation that continues after a restart or a usage limit.** A child that a restart stops is held until its continuation ends. A stopped result is offered again. When a child continues after a usage limit, the parent waits for that continuation. The parent waits until each finished child has reported. Results of children that end at the same time arrive in one wake. (Test names in `apps/server/src/orchestration-v2/DelegatedCompletionDelivery.test.ts`) | Non-channel teammate results (`expectsReply === false`) re-queue once (`src/backend/mailbox-store.ts:3747-3757`). Stopped teammate requests (`expectsReply === true`) send an immediate failure reply to the requester through `answerFailedRequest` (`src/backend/agent/boot-recovery.ts:372-378`), and stopped channel assignments pause the task (`src/backend/channel-service.ts:2998-3033`) instead of holding the parent for a continuation. Checked. | High | Medium. Build it with O1. |
| D2 | **A separate checkout for each child** (`isolation: "worktree"`). The checkout starts at the parent's commit, and each child can open its own PR. (`packages/contracts/src/orchestratorMcp.ts:181`) | Side tasks use the agent's workspace (guidance for `start_task` in `src/backend/agent/tool-guidance.ts`). Channel tasks that declare the same `workspace:` resource run one after the other, so parallel work waits. Checked. | High | Medium |
| D3 | **A permission ceiling in code.** A child cannot run with a wider mode than its parent. A message to a thread with wider modes than the sender is refused. (`packages/contracts/src/orchestratorMcp.ts:197`, `apps/server/src/mcp/threadAccess.ts:203`) | `create_agent` (`src/backend/agent/openbot-tool-router.ts:3717`) and `update_profile` (`:3857`) enforce `access` and `computerUse` limits. `send_message` (`:3530`, `:4063`) and `channel_assign` / `channel_transfer` (`src/backend/channel-service.ts:3649`) check only the person's `chat` level or channel membership, so cross-agent elevation across `access`, `computerUse`, and enabled MCP or browser capabilities is guarded only by prompt text (`src/backend/agent/developer-instructions.ts:511`). Checked. This is a security change and needs a security review. | Medium to high | Medium |
| D4 | **A model for one child.** The parent sets `target.model`, or the user writes `@opus` in a prompt. `orchestrator_capabilities` lists the models, and the result gives the model that ran. | A side task uses the agent's own model. For another model, you must make another agent. Checked. | Medium | Small to medium |
| D5 | **Delegation to another machine.** `target.environmentId` runs a child on a linked machine, and `t3_thread_handoff` moves a thread and its code. The parent continues when the remote child ends. | We did not find an agent tool that gives work to an agent on another server. Not fully checked. | Medium | Large |
| D6 | **Child questions in the parent.** Questions and approvals of a child show in the parent thread with the child's name. The user answers them there. | Channel messages show questions (`questionPrompt` in `src/backend/channel-service.ts`). For side tasks and `send_message`, the question stays in the chat of the other agent. Partly checked. | Medium | Small to medium |
| D7 | **Delegation rules in the prompt.** No polling, because completion wakes the parent. Each new review is a new task with the brief, findings, and objections. Cancel tasks that are not necessary. A child does not delegate unless its task says so. Each task has a role: implementation, research, review, design, test, or general. (`packages/provider-core/src/server/orchestrationInstructions.ts`, `packages/contracts/src/orchestratorMcp.ts:141`) | Our guidance has the no-polling and one-task-for-each-part rules, plus a narrower rule to delegate a user's request once and pass delegated work on only to a better fit (`src/backend/agent/developer-instructions.ts:511`), and side tasks cannot call `start_task` (`src/backend/agent-tasks/agent-tasks.ts:547`). It has no task roles or general ban on child delegation. Checked. | Low to medium | Small |
| D8 | **Guest links and viewers.** A person without an account can see one thread. Their messages wait for approval. The thread shows who looks at it. (`docs/user/guest-links.md`) | Not found. | Low to medium | Medium |

## Equivalents in this fork (no action)

- Compaction before the prompt cache expires (`src/backend/agent-service.ts:5577`; t3code:
  `IdleCompaction.ts`).
- History handoff when the provider changes (`src/backend/agent/handoff-history.ts`; t3code: a
  16,000-token budget). Compare the budgets, because the backup chain now changes models more
  frequently.
- Scheduled tasks are equivalent to routines. Webhook dedupe (`src/backend/webhook-route-store.ts`),
  usage, 1Password secrets, and HTML renders.

## Other features

| Feature | Description | Fit |
| --- | --- | --- |
| Git push hook prompt | Below full access, t3code's server-managed Git and PR push tool hashes local push hooks, asks first with their names, and runs them from an isolated folder (`apps/server/src/vcs/GitVcsDriverCore.ts:1312`, `apps/server/src/git/GitManager.ts:1051`, `apps/server/src/mcp/toolkits/pullRequests/handlers.ts:1258`). It does not intercept shell `git push` or non-push hooks. | Low unless OpenBot adds a managed Git/PR tool (agents run `git` and `gh` in the provider shell, where `.git/` write protection is the boundary for `workspace` access). Security review first. |
| Multi-repo projects and `t3.json` | One project has several repositories. A file in the repository keeps setup, test, and cleanup actions and worktree defaults. | Medium |
| Prompt links | A link opens the app with a draft. It never sends the draft. | Low to medium |
| Files in question answers | Attach files or images to an answer. | Low to medium |
| Managed policy | An administrator file limits permission modes, providers, and remote access for all users of a machine. | Low |
| Built-in triage | A thread with a procedure that reads the app's logs and state and writes a bug report. | Low: skills do this |
| Devices, SnapShots | Simulators and emulators next to a thread; capture of a window with its accessibility text. | Low |

## Proposed order

1. O1 and D1: continue turns and delegated work after a restart.
2. O2 resume and automatic retry for workflows, then O3 concurrency limits and locks.
3. D2: a separate worktree for side tasks and for channel subtasks in the same repository.
4. D3: a permission ceiling in code, after a security review.
5. O5 PR watch and O4 typed results.
6. D4 a model for one task, and the D7 prompt rules.
7. O6 checkpoints for each turn, as a separate project.

Each item is built on a branch, reviewed, and shipped with the scheduled fork update.

## Open questions

- O1: which tools are safe to continue without a person? t3code continues all of them with a warning
  in the prompt.
- D2: where do worktrees go, and when are they deleted?
- D3: channels intentionally pair restricted agents with human-added specialist members (for example,
  the browser member in `src/backend/agent/openbot-tool-router.ts:3478`). When a restricted agent
  delegates to a higher-privilege member, should OpenBot clamp the delegated turn to the caller's
  ceiling, require user approval on elevation, or refuse the handoff?

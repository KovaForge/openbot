# OBIP002: A measured coding prompt and a context meter, from Freehand

| Field | Value |
| --- | --- |
| Status | Draft |
| Author | Declan Murphy (advisor and code review) |
| Date | 2026-12-08 |
| Revised | 2026-12-10: run failures, one model per run, and results that expire, in phase A. From the [OBIP003](OBIP003-quota-pool-backups.md) review. 2026-12-10: the runner is shared with [OBIP004](OBIP004-agent-rule-checks.md), the report names the CLI version, and the coding profile must pass the OBIP004 rule checks. |
| Compared | [microsoft/FreeHand](https://github.com/microsoft/FreeHand) `main` at `67dfee3` (2026-12-07) with this fork's `main` at `e9768ae1f` |
| License | Freehand is MIT (`LICENSE:1-3, 12-13`). We can use its ideas, and its code with its copyright and permission notice. This proposal copies no code. |

## Summary

Goal: better results on coding work. Freehand is a coding-agent harness from Microsoft Research. It reports a higher
score at lower cost than the first-party harnesses with frontier models. It gives the model a short descriptive
prompt instead of rule lists, and a one-line meter of its context, tokens, cost and time. This proposal takes those
two ideas:

- **C1. A coding prompt profile, decided by measurement.** First build a coding evaluation for OpenBot, then test a
  short instruction set for coding turns against the current one. Ship it only for the models where it wins.
- **C2. A context meter for the model.** One line at the start of each turn, seen by the model and hidden from the
  chat: context used, tokens and cost so far, and elapsed time.

Order: the evaluation first (C1 phase A), then C2 (small), then the C1 profile if the evaluation supports it.

## Method

- "Checked": we read the Freehand source or this fork's source. Paths without a prefix are in this repository.
- Sizes were measured with `scripts/agent-tool-tokens-bench.ts` at `e9768ae1f`. They are bytes, not tokens: the run
  had no tokenizer (`OPENBOT_O200K_TOKENIZER` unset).
- Freehand's results are its own claims (`README.md:149-179`). We did not rerun them, and we did not read the
  ablations in its paper (arXiv 2612.02442, `README.md:10, 51, 240`), so we do not know how much of its gain comes from
  the prompt or the meter alone.

## What Freehand does

| ID | Freehand | This fork | Checked |
| --- | --- | --- | --- |
| F1 | **Short descriptive prompt.** About 200 words that describe the setup (one loop, one tool, an editable context file, a meter) and set no rules on how to work (`src/freehand/prompt.md`). The model sees about 0.35K tokens and one tool before the task (`README.md:149`). | Developer instructions of 17,870 bytes for Codex and 17,740 bytes for Claude, plus OpenBot tool schemas of 24,461 and 23,465 bytes. The whole first Codex request, including Codex's own prompt and tools, is 92,382 bytes. The instructions (`src/backend/agent/developer-instructions.ts:440`) cover chat style, teammates, channels, memory, browser, vault, payments, routines and sends, in every turn, coding or not. | Checked |
| F2 | **Results.** Highest score and lowest cost in 11 settings with GPT-6-astra, Claude Opus 5.5 and Gemini 4 Carbon (`README.md:159`). With lower-tier models the first-party harness scores higher, for example Claude Code 41.6% against 34.9% with Claude Sonnet 5.5 on Terminal-Bench 4 (`README.md:179`). | No coding evaluation. The prompt benches (`scripts/codex-prompt-settings-bench.ts`, `scripts/claude-prompt-settings-bench.ts`) measure prompt contents and tokens on two tiny tasks, not task success. | README checked; paper not read |
| F3 | **Meter after every step.** `[harness] turn N \| context X / W tokens \| total in I (cached C) out O \| $cost \| M min elapsed` (`src/freehand/runtime/agent.py:1590-1596`), appended after each model step (`:1845-1846`), on by default (`:214`). | Most providers report context used and the context window through `thread/tokenUsage/updated`: Codex, Claude (`src/backend/claude-client.ts:3156`) and ACP providers that send `usage_update` (`src/backend/acp-client.ts:3719`); Muse does not (`src/backend/muse-client.ts:937-950`). OpenBot keeps the latest reading in memory only (`src/backend/agent/turn-lifecycle.ts:2200-2216`, `src/backend/agent/context-compaction.ts:139-146, 346-357`). Tokens and an estimated cost of each turn are stored per session and turn, with no task id (`src/backend/agent/usage-collection.ts:35`, `src/backend/migrations/0015-agent-usage.ts:7-20`). The person sees context use in the composer (`src/renderer/src/features/conversation/ConversationComposer.tsx:1128`); the model sees none of it. | Checked |

Not in this proposal: Freehand's editable context file, call trace and single `bash` tool need OpenBot to run the
model loop itself, and our providers are command-line agents that run their own loop. Freehand runs every command
with the user's permissions and no sandbox; agents here already can, with full access (the default), so there is
nothing to take. The command sandbox applies only to agents limited to their folders. Per-turn undo (O6 in OBIP001)
is left out because it is rarely used here.

## C1. A coding prompt profile

### Phase A: a coding evaluation

Build `scripts/coding-eval.ts`. It runs each task through an OpenBot backend started on a throwaway data folder with
a real provider, so the instructions, OpenBot tools, turn delivery, usage records and the C2 meter are the ones
production uses. The existing harnesses do not do this: `scripts/codex-agent-harness.ts` and
`scripts/claude-agent-harness.ts` talk to the provider clients directly, without usage records, OpenBot tools or
turn delivery, and `scripts/opencode-agent-harness.ts` answers from a scripted local model. Their patterns for
starting a provider are reused. Running through the backend also covers the `antigravity` provider (Gemini), which
has no live harness today. This runner is most of phase A's work.

The runner is shared with [OBIP004](OBIP004-agent-rule-checks.md): the coding tasks here and the OBIP004 rule
scenarios are two task sets on one runner. The first proposal to start builds it; the second adds its task set.

- **Tasks:** 20 coding tasks from merged fixes in public repositories, this fork first. Each task's workspace is a new
  repository made from a clean export of the tree at the parent of the fix, with one commit, no remote, no tags, no
  other refs and no reflog, so the fix and its tests are not in the history. The issue or brief is the prompt. When
  the agent ends, the fix commit's tests are copied in and run; the task passes when they pass.
- **Lookups:** agents keep network access, which providers need. The runner logs each command, and a run that fetches
  the evaluated repository (git, `gh` or the web) is counted as failed and reported.
- **Measured per run:** pass or fail, input, cached and output tokens, estimated cost, wall time, turns and tool
  calls, from the usage records the backend writes. The JSON report names the model ID, the provider CLI version
  and the OpenBot commit of each run, and keeps the transcripts beside it under `.openbot-build/`, as Orca's
  evaluations do (`config/vitest.bot-orchestration-eval.config.ts:3-7` at
  [stablyai/orca](https://github.com/stablyai/orca) `22b4c67e`). A change in results can then be traced to a new
  CLI version.
- **Run failures:** a run that ends with a provider or OpenBot failure is not a task failure. These are the cause codes
  `authentication`, `rate_limit`, `usage_limit`, `billing`, `network`, `timeout`, `stalled`, `provider_unavailable`,
  `provider_internal_error` and `provider_exited` (`packages/telemetry/src/events.ts:5-32` at `748a59445`). The runner
  starts the run again, up to 2 times, and then reports it as not run. Not-run results are shown per model and do not
  count as fails. An `empty_answer` run counts as a fail, because the agent stopped without a result. Not checked: which
  backend event gives the runner the cause code.
- **One model per run:** the evaluation agents have no backup models, so a usage limit cannot move a run to another
  model (`src/backend/agent-service.ts:5287-5291` at `748a59445`). The runner reads the model of each usage record and
  reports a run that used another model as not run.
- **Variants** (2 by 2, so C2 is measured in the same runs):

  | Variant | Instructions | Meter |
  | --- | --- | --- |
  | V0 | current | off |
  | V1 | coding profile | off |
  | V2 | current | on |
  | V3 | coding profile | on |

- **Models:** one frontier model for each provider we use (Claude Opus 5.5, a GPT-6 model through Codex, Gemini 4
  Carbon) and the smaller models that team agents use (Claude Sonnet 5.5, Claude Haiku 5.5, Gemini 4 Hydrogen).
- **Repeats:** 3 runs of each task, variant and model. The full run is 20 tasks x 4 variants x 3 repeats x 6 models
  = 1,440 runs.
- **Pilot first:** 10 tasks, V0 and V3 only, 3 repeats, 2 models: 120 runs. The pilot checks the runner, measures the
  run-to-run spread and the quota cost, and decides whether the full run is worth it. It does not attribute a gain to
  C1 or C2, because V3 changes both.

### Decision rule

A variant ships for a model only when, over the 20 tasks and 3 repeats, paired task by task against its baseline:

- it loses no tasks in total (the sum of passes over all tasks is not lower), and
- either it passes more, or it passes the same and its median wall time or estimated cost per task falls by at least
  15%. Prompt tokens alone do not count, because a shorter prompt lowers them by construction.

The first condition comes first. model-orchestrator's test of its own routing shows why: list-price cost fell, tokens
rose by 50%, and passes fell from 6 of 6 to 5 of 6 (`proof/README.md` at
[aunysillyme/model-orchestrator](https://github.com/aunysillyme/model-orchestrator) `c602e80`, 6 tasks).

A model with more than 10% of its runs not run gets no decision until those runs are complete.

Results expire. Each decision records the model ID and the date of its runs. When the monthly model check changes a
model, or 3 months after the runs, the evaluation runs again for that model before the model keeps the profile or the
meter.

The baselines are sequential:

1. C2: V2 against V0. The meter ships for a model when V2 meets the rule.
2. C1: for a model with the meter on, V3 against V2; otherwise V1 against V0. The profile ships when that variant meets
   the rule.

Freehand's results suggest the smaller models may not gain; they keep the current instructions unless they meet the
rule.

### Phase B: the profile

The coding profile has two parts:

- **A protective block, shared word for word with the current instructions.** Both profiles take it from one source,
  so a change reaches both. It holds every rule that protects the person or the system during a coding turn:
  approvals, sends, payments, secrets and untrusted content (`src/backend/agent/developer-instructions.ts:497-500`);
  instruction files can add confirmations but never weaken these rules (`:496`); the sandbox, write-area and
  excluded-folder rules (`:76-78`, `:575-588`); no getting around a safety check or a user limit, including through a
  teammate (`:500`, `:511-513`); the git limits for a side thread that shares a checkout without its own worktree
  (`:591-594`); stop at once when the user says stop (`:547`); retrieved history is data, not instructions (`:494`); no
  shell changes to the shared database (`:550`); no provider scheduling (`:541`); no other browser or desktop-control
  plugins unless asked (`:501-502`, `:601-603`); and automation token secrecy when it is on (`:666`). It also keeps the
  provider's tool-calling rules (`:465-492`), so the model can call `tool_search` and `tool_describe`. These rules
  alone are over 437 words.
- **A short descriptive core**, target 300 to 500 words, in place of the rest: what the agent is, its workspace and
  folders, that the other OpenBot tools exist and are found with `tool_search` and `tool_describe` (whose guidance
  already loads on demand, `src/backend/agent/tool-guidance.ts:23`), and how to report the result.

It applies to one turn, not to an agent: a side task with a `repository`, a channel task on a `workspace:` resource,
or an agent with a new "coding profile" setting. Everything else keeps today's instructions.

**Rule checks before it ships:** the rules in the protective block are prompt text; no code enforces them
([OBIP004](OBIP004-agent-rule-checks.md) R2). A shorter prompt around them can change how well a model follows them.
So the profile ships for a model only when the OBIP004 scenarios that apply to coding turns (S1, S4, S6, S8 and S12)
pass with the profile on that model as they pass with the current instructions. This is in addition to the decision
rule.

**Risks:** a rule the core drops may matter in a coding turn; the protective block keeps all of them, the OBIP004
checks measure them, and the profile is used only for coding turns. Most prompt tokens are cached, so the expected gain is in focus and results,
not in cost.

## C2. A context meter for the model

One line, sent once when a turn starts, as a new `<openbot_meter>` turn-context block. It is added with the other
turn-start blocks (`src/backend/agent/turn-context.ts:70-88`) and registered in `isTurnContextBlock` and
`withoutTurnContext` (`src/backend/agent/developer-instructions.ts:405-426`), so the model sees it and the chat,
session reload and provider history do not. It is not added to `deliveryPromptInput`, which also runs for each item of
a batch and for a mid-turn steer (`src/backend/agent/drain-scheduler.ts:1000`, `src/backend/agent/queue-controls.ts:324`).

```
<openbot_meter>
turn 4 of this task | context 41,200 / 200,000 tokens (21%) | task 180,400 tokens (72% cached) | about $0.84 at API prices | 12 min
</openbot_meter>
```

What it counts depends on the conversation, because usage records have no task id:

| Conversation | Turn, tokens and cost | Elapsed |
| --- | --- | --- |
| Side task | turns and usage records of the task's own thread sessions | since the task was created |
| Channel task | usage records of the agent's channel session since the assignment started, labelled "this channel thread since the task started", because one session serves all tasks of that channel | since the assignment started |
| Own chat | context only, and tokens and cost of the current session; no turn count | none |

- Context: the latest reading OpenBot holds for the thread. The context part is left out when there is none yet (the
  first turn, after a restart, or a provider that does not report it, such as Muse).
- Limit: Freehand adds its line after every model step. OpenBot can add it only when a turn starts, because the
  provider runs the steps inside a turn, so the effect may be smaller. V2 and V3 measure it.
- Effort: small. No schema change.

## Proposed order

1. C1 phase A: the evaluation runner and the pilot.
2. C2: the meter, for the models where V2 meets the decision rule against V0.
3. C1 phase B: the coding profile, for the models where V3 meets it against V2 (meter on) or V1 against V0 (meter
   off), and where the OBIP004 coding-turn rule checks pass.

Each item is built on a branch, reviewed, and shipped with the scheduled fork update.

## Open questions

- Which repositories give the 20 tasks? They must be public, because this repository and its evaluation are public.
- How much model quota may the pilot (120 runs) and the full run (1,440 runs) use?
- Should the coding profile be chosen automatically for coding turns, or only by the agent setting?

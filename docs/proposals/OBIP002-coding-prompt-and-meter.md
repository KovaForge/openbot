# OBIP002: A measured coding prompt and a context meter, from Freehand

| Field | Value |
| --- | --- |
| Status | Draft |
| Author | Declan Murphy (advisor and code review) |
| Date | 2026-12-08 |
| Compared | [microsoft/FreeHand](https://github.com/microsoft/FreeHand) `main` at `67dfee3` (2026-12-07) with this fork's `main` at `e9768ae1f` |
| License | Freehand is MIT. We can use its ideas, and its code with its copyright and permission notice. This proposal copies no code. |

## Summary

Goal: better results on coding work. Freehand is a coding-agent harness from Microsoft Research. It reports a higher
score at lower cost than the first-party harnesses with frontier models. It gives the model a short descriptive
prompt instead of rule lists, and a one-line meter of its context, tokens, cost and time. This proposal takes those
two ideas:

- **C1. A coding prompt profile, decided by measurement.** First build a coding evaluation for OpenBot, then test a
  short instruction set for coding turns against the current one. Ship it only for the models where it wins.
- **C2. A context meter for the model.** One model-only line at the start of each turn: context used, tokens and cost
  so far, and elapsed time. OpenBot already collects all of it.

Order: the evaluation first (C1 phase A), then C2 (small), then the C1 profile if the evaluation supports it.

## Method

- "Checked": we read the Freehand source or this fork's source. Paths without a prefix are in this repository.
- Sizes were measured with `scripts/agent-tool-tokens-bench.ts` at `e9768ae1f`. They are bytes, not tokens: the run
  had no tokenizer (`OPENBOT_O200K_TOKENIZER` unset).
- Freehand's results are its own claims (README). We did not rerun them, and we did not read the ablations in its
  paper (arXiv 2612.02442), so we do not know how much of its gain comes from the prompt or the meter alone.

## What Freehand does

| ID | Freehand | This fork | Checked |
| --- | --- | --- | --- |
| F1 | **Short descriptive prompt.** About 200 words that describe the setup (one loop, one tool, an editable context file, a meter) and set no rules on how to work (`src/freehand/prompt.md`). The model sees about 0.35K tokens and one tool before the task (`README.md:149`). | Developer instructions of 17,870 bytes for Codex and 17,740 bytes for Claude, plus OpenBot tool schemas of 24,461 and 23,465 bytes. The whole first Codex request, including Codex's own prompt and tools, is 92,382 bytes. The instructions (`src/backend/agent/developer-instructions.ts:440`) cover chat style, teammates, channels, memory, browser, vault, payments, routines and sends, in every turn, coding or not. | Checked |
| F2 | **Results.** Highest score and lowest cost in 11 settings with GPT-6-astra, Claude Opus 5.5 and Gemini 4 Carbon (`README.md:159`). With lower-tier models the first-party harness scores higher, for example Claude Code 41.6% against 34.9% with Claude Sonnet 5.5 on Terminal-Bench 4 (`README.md:179`). | No coding evaluation. The prompt benches (`scripts/codex-prompt-settings-bench.ts`, `scripts/claude-prompt-settings-bench.ts`) measure prompt contents and tokens on two tiny tasks, not task success. | README checked; paper not read |
| F3 | **Meter after every step.** `[harness] turn N \| context X / W tokens \| total in I (cached C) out O \| $cost \| M min elapsed` (`src/freehand/runtime/agent.py:1590-1596`), appended after each model step (`:1845-1846`), on by default (`:214`). | Every provider reports context used and the context window through `thread/tokenUsage/updated` (`src/backend/agent/usage-collection.ts:35`, `src/backend/agent/context-compaction.ts:347-357`, `src/backend/claude-client.ts:3156`). Tokens and an estimated cost of each turn are stored (`src/backend/migrations/0015-agent-usage.ts:7`). The person sees context use in the composer (`src/renderer/src/features/conversation/ConversationComposer.tsx:1128`); the model sees none of it. | Checked |

Not in this proposal: Freehand's editable context file, call trace and single `bash` tool need OpenBot to run the
model loop itself, and our providers are command-line agents that run their own loop. Freehand runs every command
with the user's permissions and no sandbox; agents here already can, with full access (the default), so there is
nothing to take. The command sandbox applies only to agents limited to their folders. Per-turn undo (O6 in OBIP001)
is left out because it is rarely used here.

## C1. A coding prompt profile

### Phase A: a coding evaluation

Build `scripts/coding-eval.ts` on the existing provider harnesses (`scripts/codex-agent-harness.ts`,
`scripts/claude-agent-harness.ts`, `scripts/opencode-agent-harness.ts`), which already start a real provider agent
in a git workspace.

- **Tasks:** 20 coding tasks from merged fixes in public repositories, this fork first. Each task resets the
  repository to the parent of the fix, gives the agent the issue or brief, and passes when the fix commit's tests
  pass. The agent does not see those tests.
- **Measured per run:** pass or fail, input, cached and output tokens, estimated cost, wall time, turns and tool
  calls, from the usage OpenBot already records.
- **Variants** (2 by 2, so C2 is measured in the same runs):

  | Variant | Instructions | Meter |
  | --- | --- | --- |
  | V0 | current | off |
  | V1 | coding profile | off |
  | V2 | current | on |
  | V3 | coding profile | on |

- **Models:** one frontier model for each provider we use (Claude Opus 5.5, a GPT-6 model through Codex, Gemini 4
  Carbon) and the smaller models that team agents use (Claude Sonnet 5.5, Claude Haiku 5.5, Gemini 4 Hydrogen).
- **Pilot first:** 10 tasks, V0 and V3 only, 2 repeats, 2 models: 80 runs. The pilot measures the run-to-run spread
  and the quota cost, and decides whether the full run is worth it.

### Phase B: the profile

The coding profile is a short, descriptive instruction set for coding turns, target 300 to 500 words:

- what the agent is, its workspace and folders, how to report the result;
- that the other OpenBot tools exist and are found with `tool_search` and `tool_describe`, whose guidance already
  loads on demand (`src/backend/agent/tool-guidance.ts:23`);
- the rules that protect the person stay in full: approvals, sends, payments, secrets, untrusted content.

It applies to one turn, not to an agent: a side task with a `repository`, a channel task on a `workspace:` resource,
or an agent with a new "coding profile" setting. Everything else keeps today's instructions.

**Decision rule:** ship V1 for a model only when its pass rate is not lower than V0 by more than the pilot's
run-to-run spread, and its tokens or time fall. Keep V0 for every model where it does not. Freehand's results suggest
the smaller models may lose.

**Risks:** a rule that the profile drops may matter outside coding; the profile keeps every protective rule and is
used only for coding turns. Most prompt tokens are cached, so the expected gain is in focus and results, not in cost.

## C2. A context meter for the model

One model-only line at the start of each turn of a side task, channel task or own-chat turn, added in
`deliveryPromptInput` (`src/backend/agent/delivery-content.ts:433`) like the task worktree note (`:488`):

```
[meter] turn 4 of this task | context 41,200 / 200,000 tokens (21%) | task 180,400 tokens (72% cached) | about $0.84 at API prices | 12 min
```

- Data: the last `thread/tokenUsage/updated` of the thread for context, the task's usage records for tokens and cost,
  and the task's start time.
- Limit: Freehand adds its line after every model step. OpenBot can add it only when a turn starts, because the
  provider runs the steps inside a turn, so the effect may be smaller. V2 and V3 measure it.
- Effort: small. No schema change.

## Proposed order

1. C1 phase A: the evaluation and the pilot.
2. C2: the meter, kept on for the models where V2 is not worse than V0.
3. C1 phase B: the coding profile, for the models where V1 or V3 wins.

Each item is built on a branch, reviewed, and shipped with the scheduled fork update.

## Open questions

- Which repositories give the 20 tasks? They must be public, because this repository and its evaluation are public.
- How much model quota may the pilot and the full run use?
- Should the coding profile be chosen automatically for coding turns, or only by the agent setting?

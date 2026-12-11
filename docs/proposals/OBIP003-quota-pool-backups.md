# OBIP003: Backup models that skip a spent quota group, from model-orchestrator

| Field | Value |
| --- | --- |
| Status | Draft |
| Author | Declan Murphy (advisor and code review) |
| Date | 2026-12-10 |
| Compared | [aunysillyme/model-orchestrator](https://github.com/aunysillyme/model-orchestrator) `main` at `c602e80` (2026-12-07) with this fork's `main` at `748a59445` |
| License | model-orchestrator is MIT (`LICENSE:1-3`). We can use its ideas, and its code with its copyright and permission notice. This proposal copies no code. |

## Summary

model-orchestrator writes routing rules, helper agents and a command runner that send each task to a model tier. Its
runner moves to a fallback lane when a lane reaches its quota, and skips each fallback that spends the same billing
pool. This fork moves an agent to its backup models on a usage limit, but it holds only the model that reached the
limit. A backup on the same account that spends the same quota is still "ready", so OpenBot tries it and it fails too.

- **Q1. Hold the whole quota group on a usage limit.** When a model reaches its usage limit, OpenBot also holds the
  other models of the same account that spend the same known quota, until the same reset time. Backup choice then skips
  them with no other change.

## Method

- "Checked": we read the model-orchestrator source or this fork's source. Paths without a prefix are in this
  repository.
- We did not install or run model-orchestrator, and we did not reproduce the gap live. The gap is read from the source.

## What model-orchestrator does

| ID | model-orchestrator | This fork | Checked |
| --- | --- | --- | --- |
| M1 | **Fallback by billing pool.** Each lane lists its fallbacks and the pool that each one spends (`agensi/model-router-intermediate/rules/fallbacks.json`). After a quota failure, `selectFallback` skips each fallback whose pool is already spent in this call (`bin/cli-run.mjs:1537-1575`). | A usage limit is stored per provider, account and model (`src/backend/agent/usage-limit-gate.ts:625-627`, `src/backend/agent-service.ts:9167-9169`). Backup choice skips only a choice whose own key is held (`src/backend/agent-service.ts:5293-5301, 5310-5324, 5416-5419`). The provider readings already know quota groups: Antigravity reports Gemini, Gemini Carbon, Gemini Argon and "Claude & GPT" buckets (`src/backend/antigravity-usage.ts:322-331`), and `usageQuotaForModel` finds the group of a model (`packages/contracts/src/agent-providers.ts:695-717`). Backup choice does not use them. | Checked |
| M2 | **Fixed failure types.** The runner sorts a failed run into sign-in, quota, rejected, refused, cut short or empty result, from the provider's error output, not the model's answer (`bin/cli-run.mjs:34-55, 683-690`). | Already here, with more types: 26 cause codes, including `usage_limit`, `rate_limit`, `billing` and `empty_answer` (`packages/telemetry/src/events.ts:5-32`), set by each provider client (for example `src/backend/acp-client.ts:3090-3218`). | Checked |
| M3 | **Read-only verifiers.** One helper agent tries to disprove each review finding (CONFIRMED, NOT_REPRODUCED, INCONCLUSIVE), and one checks a definition of done against its artifact (MET, NOT_MET, UNVERIFIABLE) (`plugin/agents/finding-verifier.md`, `plugin/agents/done-verifier.md`). | A team process, not product code. It is outside this repository. | Checked |
| M4 | **Measurements that expire.** Each measured result has a date and an expiry, and the test suite refuses a result with a future date or missing fields (`proof/README.md`). | Taken into [OBIP002](OBIP002-coding-prompt-and-meter.md): its evaluation results expire. | Checked |

Not taken: the keyword task classifier (`aunx route`) and the installer, which adds a hook to each prompt and changes
project files. OpenBot agents have a fixed model, an owner and a role, so a classifier for each task adds nothing. The
project's cost claim (62.8% lower list-price cost) comes from 6 tasks priced with its own model prices
(`proof/README.md`), so this proposal does not use it.

## Q1. Hold the whole quota group on a usage limit

### The gap

Example: an agent uses Claude through Antigravity, with an Antigravity GPT model as its first backup and a Gemini
model as its second. Both Claude and GPT spend the "Claude & GPT" bucket. When Claude reaches its usage limit:

1. OpenBot holds the key `antigravity / account / claude model` only.
2. `#readyBackup` finds the GPT backup ready, because its own key is not held.
3. The GPT turn fails with the same limit. The agent then moves to Gemini, one failed turn later.

OpenBot also reads no account usage for Antigravity Claude and GPT models (`packages/contracts/src/agent-providers.ts:684-688`,
`src/backend/agent/provider-runtime.ts:1302`), so a usage reading cannot catch this case today.

Not checked: how often this happens on real accounts, and whether a Claude subscription has a window that all its
models share. The design below uses only groups that OpenBot can name, so an unknown case keeps today's behavior.

### Change

1. **Quota group of a model choice:** provider, account and group. The group comes from, in order:
   - the provider's usage reading for the account, through `usageQuotaForModel`;
   - a fixed family map for a provider that names its buckets. The Antigravity map in
     `src/backend/antigravity-usage.ts:322-331` moves to `packages/contracts` so that the reading and the gate use one
     source;
   - otherwise unknown.
2. **On `usage_limit` only:** `UsageLimitGate` also holds each model choice of the same account in the same known
   group, with the same reset time. A `rate_limit`, `billing` or other cause keeps today's behavior.
3. **Release:** a group hold ends when the limit that made it ends, at the reset time or by the same recheck. Not
   checked: whether the idle recheck (`scripts/usage-limit-idle-recheck-e2e.ts`) reaches group holds; the build must
   make it do so.
4. **Backup choice:** no change. `#readyBackup`, `#nextBackup` and `#chainedBackup` already skip a held choice through
   `#usageLimitReady`.

Joined servers: the change is in the backend only, with no change to the Team API or the clients.

### Tests

E2E scripts, as the fork requires:

- Extend `scripts/antigravity-quota-failover-e2e.ts`: an agent on a "Claude & GPT" model with backups
  `[GPT model, Gemini model]` reaches its usage limit. The fake CLI log shows no GPT turn, and the agent continues on
  Gemini. A second case with a Gemini backup first shows today's path unchanged.
- Extend the same script: a `rate_limit` on the same agent does not hold the GPT model.
- Each run writes its JSON report under `.openbot-build/antigravity-quota-failover-e2e/`.

### Risks

- A wrong family map holds a model that still has quota. The agent then uses a later backup or waits for the reset.
  The map is used only where the provider names its buckets, and a usage reading takes precedence.
- An account with one model only gets no change.

## Proposed order

1. Q1, on a branch, reviewed and shipped with the scheduled fork update.
2. Upstream: Q1 is not fork-specific, so it is a candidate for an upstream issue after it runs here for one week.

## Open questions

- Which other providers report quota groups or one shared window? Antigravity is checked; Claude, Codex, Grok and the
  key-based providers are not.
- Should the backup settings show a note when a backup shares a known quota group with the main model?

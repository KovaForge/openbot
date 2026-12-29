# OBIP023: Quota orchestration, Ballast, Free-Reset Mode, and mixed model families

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group D: Fork-only product features (keep in fork) |
| Upstream PR | Keep in fork (specific multi-subscription policy, tier guardrails, and fork Board integration) |
| Author | KovaForge |
| Date | 2026-12-29 |
| Sources | Fork commits `273bf50be7`, `b2a27ee0a3`, `288a83002e`, `c2ec7918e8`, `3b044324ba`, `c7edd894de`, `ab641dafb6`, `1ee91a9a26` |

## Summary

Coordinates multi-provider subscription quotas and cross-family review guardrails inside the host process with zero LLM overhead. Unifies **Ballast** (dynamic dual-window quota load balancing), **Free-Reset Mode** (expiry surge near weekly resets), **Require mixed model families** (per-channel diversity enforcement with Board deferral), and conversation header mode badges.

## Scope and behavior

### 23.1 Ballast unified quota load-balancing engine (`1ee91a9a26`)

- Deterministic TypeScript controller (`src/main/ballast.ts`, `src/main/ballast-controller.ts`) reusing existing provider usage readings (`onQuotaReading`, zero extra provider polling).
- Tracks EMA burn rate (`perHour` / `perTurn`) across 5-hour and weekly windows, throttles cooling pools (`<= 10%` short window or unsustainable pace), boosts unspent weekly quota within 24 hours of reset (**Expiry Surge**) when the 5-hour window has `>= 20%` headroom, and allocates non-excluded seats proportionally while placing constrained seats first to preserve multi-family diversity.
- Enforces role-tier and pinned/excluded guardrails (`excludedAgentIds`, `pinnedAccountId`, pinned reserve seats stay untouched), applies a 40-minute cooldown and 15-point hysteresis outside emergency/exhausted pools, switches only between turns (revalidating eligibility at the write boundary), and bounds memory at 128 pools / 100 decisions / 500 pinned IDs.
- Persists `off` | `shadow` | `auto` (default `off`) in `openbot-ballast-settings-v1.json` over V10 capability `ballast-v1` with Desktop and Web Server Settings UI across all 18 locales.

### 23.2 Free-Reset Mode for weekly model resets (`c2ec7918e8`, `3b044324ba`, `c7edd894de`)

- Temporarily moves eligible local agents onto a model family with spare weekly quota before reset, saving original settings in `free-reset-mode.json`, keeping each agent's prior model first in backups, and restoring cleanly on expiry or manual Stop.
- Persists two server settings in `openbot-free-reset-mode-settings-v1.json` (capability `free-reset-mode-v1`, both default `true`): `overrideMixedModelFamilies` and `autoScheduleCrossModelReview` (which parks deduplicated `post-free-reset-review` Board cards released once free-reset ends and another family is available). Manual Free-Reset Mode takes precedence over Ballast Auto while active or restoring.

### 23.3 Require mixed model families and channel Board deferral (`273bf50be7`, `b2a27ee0a3`, `288a83002e`)

- Adds per-channel `requireMixedModelFamilies` (default `true`, capability `channel-mixed-models-v1`) and channel-scoped Board tools (`channel_board_status`, `channel_board_create`, `channel_board_update`).
- Counts only core model families (Anthropic, Google, OpenAI) toward mixed availability, holds idle Gemini agents sharing an exhausted quota group (`UsageLimitGate.quotaHold`), preserves the Claude Opus exception, and auto-releases `awaiting-mixed-models` Backlog cards when 2+ families are available or the setting is turned off.

### 23.4 Conversation header mode badges (`ab641dafb6`, `9c59ae4d9c`)

- Displays compact server-computed **Free reset** / **Ending free reset** (admin-visible) and **Mixed models** / **One model family** labels beside the model name in chat headers over V10 capability `channel-model-families-status-v1` and `free-reset-mode-changed`.

## Key files and tests

- `src/main/ballast.ts`, `src/main/ballast-controller.ts`, `src/main/ballast.test.ts`
- `src/renderer/src/features/servers/ServerBallastSetting.tsx`
- `src/backend/free-reset-mode.ts`, `src/backend/free-reset-mode.test.ts`
- `src/main/team-api/route-free-reset-mode.ts`, `src/main/team-api/route-free-reset-mode.test.ts`
- `src/backend/channel-model-families.ts`, `src/backend/channel-mixed-models.test.ts`
- `packages/ui/src/features/conversation/ConversationModeBadges.tsx`, `ConversationModeBadges.test.tsx`

## Upstream PR readiness

**Keep in fork.** Heavily tailored to multi-subscription quota rotation, role-tier/reserve guardrails, and the fork's Channel Board (`OBIP006`). Upstream would require a generic, unopinionated policy model rather than these house rules.

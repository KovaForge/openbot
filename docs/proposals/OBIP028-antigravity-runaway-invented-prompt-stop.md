# OBIP028: Stop runaway Antigravity invented-prompt answers

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (self-contained bug fix, no issue required under `CONTRIBUTING.md`) |
| Author | KovaForge |
| Date | 2026-12-30 |
| Sources | `src/backend/invented-prompt.ts`, `src/backend/acp-client.ts`, `src/backend/invented-prompt.test.ts`, `src/backend/acp-invented-prompt-loop.test.ts` |

## Summary

After starting a background command, Antigravity models can hallucinate fake `<SYSTEM_MESSAGE>`
blocks directly in their answer and repeat them until hitting the output token limit (hundreds of
thousands of characters). Because text keeps streaming, the 15-minute silence limit never fires,
and hiding the fake blocks alone does not stop the provider from burning tokens.

This fix detects bare `<SYSTEM_MESSAGE>` blocks followed by `[Message] timestamp=`, makes normal
text and text after a cut strictly O(1) per chunk with bounded state (an unclosed `<USER_REQUEST>`
block is still held as on `main`), and cancels and fails the turn once more than `50,000` dropped
characters accumulate in a single response.

## Scope and behavior

- **Bare invented-prompt detection (`src/backend/invented-prompt.ts`):**
  - Extends `matchAntigravityPrompt` to match `<SYSTEM_MESSAGE>` at the start of a line (optional
    trailing spaces/tabs, LF or CRLF) immediately followed on the next line by
    `[Message] timestamp=`.
  - Keeps `partial` matching working down to single-character chunks.
  - Does not match inside code fences, mid-sentence, when `[Message] timestamp=` is absent, or on
    provider `"output token limit"` / `"Retries remaining"` text.
- **Constant-time streaming filter (`src/backend/invented-prompt.ts`):**
  - Replaces the unbounded `#shown` string buffer and full-document `insideCodeFence` rescan in
    `InventedPromptFilter` with incremental code-fence and bounded last-line tracking for normal
    text.
  - Counts characters dropped after a cut with a single numeric `dropped` counter (reset on
    `end()`), keeping text after a cut strictly O(1) with zero text retention. An unclosed
    `<USER_REQUEST>` block is still held in `#held` as on `main`.
- **Runaway cut-off (`src/backend/acp-client.ts`):**
  - Tracks dropped characters per response via `turn.inventedPrompt.dropped`.
  - Resets the count at each response end (`#settleAnswerMarker` / `#clearMessage` calling
    `turn.inventedPrompt.end()`).
  - Once dropped characters exceed `50_000` in one response, cancels the ACP session and fails the
    turn with `error.agent.repetitionStopped`, `failureCause: "turn_limit"`, `stoppedBy: "openbot"`,
    and `openBotStop: "repetition"`.
  - Because `turn_limit` is excluded from `FAILOVER_CAUSES`, `TEMPORARY_REQUEST_CAUSES`,
    `CONTINUE_CAUSES`, and `POOL_PASS_OVER_CAUSES` in `TurnLifecycle`, the turn fails cleanly once
    with no automatic retry and no backup-model failover.
  - Does not add a general response-length cap.

## Key files and tests

- `src/backend/invented-prompt.ts`
- `src/backend/acp-client.ts`
- `src/backend/invented-prompt.test.ts`
- `src/backend/acp-invented-prompt-loop.test.ts`

## Upstream PR readiness

**Direct PR.** Zero schema, migration, IPC, or Team API changes, and reuses the existing translated
`error.agent.repetitionStopped` message and `openBotStop: "repetition"` handling already shared with
`PiAgentClient`. Fits `CONTRIBUTING.md` as a self-contained bug fix and resilience improvement.

# OBIP035: Routines may start outside cards after a safety check

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Issue-first feature candidate (needs Board) |
| Upstream PR | Issue first |
| Author | KovaForge |
| Date | 2027-01-02 |
| Sources | `src/backend/channel-board-outside-starts.ts`, `src/backend/channel-board-service.ts`, `src/backend/agent/board-agent-tools.ts` |

## Problem

A card that came from outside OpenBot (`external`) can be released only in a local person's turn. A daily
backlog routine can read and judge such cards but cannot start them.

## Design

A server setting, **Routines may start outside cards after a safety check**, is off by default. A person changes it
on the Board (**Outside cards**) and names the allowed scheduled agent routines. No agent tool changes it.

An allowed routine releases or completes an outside card with `board_update` and `safetyCheck`. All of these must
hold, or the call is refused:

- every delivery of the turn is a scheduled run (or a schedule test run) of an allowed routine of that agent;
- the agent leads the card's channel;
- the record says the source was read, the injection check and the fit check passed, and the verdict is pass,
  with a short reason;
- a new title and description replace the outside text;
- the card is outside, open, not started, and has no parent and no subtasks.

Channel turns, agent messages, webhooks, outside chats and other routines stay refused.

The card stays marked as outside. The started work gets the new brief, fixed limits (no public post, reply, close,
release, payment, deletion, permission or access change without a person's yes; no outside code before a security
review), and the old text only as quoted data.

The server picks the start. Starts are at least 30 minutes apart, with at most 6 in any 24 hours. The same rules are
checked again at dispatch, together with load (1-minute load above the CPU count) and quota (the channel lead has
10% or less left, or is at a usage limit).

The check is void, and the card returns to Backlog, if the card's text, channel, tags, source or subtasks change, if
an import brings different source text, or if the setting no longer allows the routine. The card shows who checked
it, when, the verdict and the reason.

## Limits

- The safety check is a judgment by the routine's model. The server enforces who may record it and what the
  started work is told, not whether the judgment is right.
- The limits in the brief are instructions to the model, not a sandbox.
- The routine is trusted by its id. Someone who can edit its instructions keeps that trust.
- A change to the source item is seen only when an outside tool imports it again.
- Windows reports no load average, so the load hold never applies there.

## Tests

`src/backend/channel-board-outside-starts.test.ts` and `src/backend/agent/openbot-tool-router-board.test.ts`.

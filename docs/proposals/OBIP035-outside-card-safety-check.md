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
- the run read the current outside text with `board_list` and the card's id;
- a new title and description replace the outside text. An unchanged title or description, or a description that
  contains the original (20 characters or more), is refused;
- the card is outside, open, not started, and has no parent and no subtasks.

Channel turns, agent messages, webhooks, outside chats and other routines stay refused.

When a person saves the setting, the server stores a hash of each allowed routine's instructions and check script.
A run counts only if the instructions it used and the current check script match. After a change, a person saves
the setting again. A test run that outside work started is refused.

The card stays marked as outside. The started work gets the new brief, fixed limits (no public post, reply, close,
release, payment, deletion, permission or access change without a person's yes; no outside code before a security
review), and the old text only as quoted data.

The server picks the start. Starts are at least 30 minutes apart, with at most 6 in any 24 hours. The same rules are
checked again at dispatch, together with load (1-minute load above the CPU count) and quota (the channel lead has
10% or less left, or is at a usage limit). Unknown load or quota also holds the card, and the card says why.

The check is void, and the card returns to Backlog, if the card's text, channel, tags, source or subtasks change, if
a person parks the card, an import brings different source text, or the setting no longer allows the routine. A
parked card shows the new source text. The card shows who checked
it, when, the verdict and the reason.

## Limits

- The safety check is a judgment by the routine's model. The server enforces who may record it and what the
  started work is told, not whether the judgment is right.
- The limits in the brief are instructions to the model, not a sandbox.
- The saved hash covers a routine's instructions and check script, not its model or other files it reads.
- The copy check stops copied text, not a hostile paraphrase.
- The hash covers the check script file, not other files that the script or the instructions read.
- A change to the source item is seen only when an outside tool imports it again.
- Windows reports no load average, so outside cards never start there.
- A provider that reports no usage keeps outside cards waiting.

## Tests

`src/backend/channel-board-outside-starts.test.ts` and `src/backend/agent/openbot-tool-router-board.test.ts`.

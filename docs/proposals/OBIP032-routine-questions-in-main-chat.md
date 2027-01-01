# OBIP032: Routine questions are answered in the main chat

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (changes where messages go) |
| Author | KovaForge |
| Date | 2027-01-01 |
| Sources | `src/renderer/src/features/conversation/RoutineRequestCards.tsx`, `routine-requests.ts`, `src/renderer/src/features/agent-threads/conversation-threads.ts` |

## Problem

A routine that reports in the chat still runs in its own thread. Its question showed in the main chat only as a row
that opened the thread, and a person who answered there often kept typing in the thread by mistake.

## Behavior

- A question, card, command approval or file approval of a chat routine shows in the main chat with its buttons and
  typed answer. It uses the same answer path as in the thread, so answering in one place closes it in the other. The
  run's row scrolls to the card. "Open thread" stays in the row's menu.
- Permission approvals stay in the thread, because some are payments with their own card. Browser takeovers too.
- Routines that run in their own thread keep their cards there.
- In any routine thread, a typed message goes to the agent's main chat with a first line that names the thread, and
  the main chat opens. A reply quotes the message that it answers. What a card or a button in the thread sends,
  such as "Test again" after a sign-in, stays in the thread. "Reply in this thread" keeps one message in the thread. A bar above the message box names the
  routine and has "Go to main chat".
- A message sent this way is an ordinary message of the person who typed it. Agents and routines cannot use this path.
- Channels do not change. The phone app does not have this yet.

## Tests

`src/renderer/src/features/conversation/routine-chat.test.tsx`

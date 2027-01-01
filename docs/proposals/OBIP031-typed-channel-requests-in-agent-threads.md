# OBIP031: Change channels from a typed message in an agent's or routine's thread

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (changes who can make an agent act) |
| Author | KovaForge |
| Date | 2027-01-01 |
| Sources | `src/backend/agent/openbot-tool-router.ts`, `src/backend/mailbox-store.ts` |

## Summary

An owner asked for a channel rename in a thread that a routine had opened. `update_channel` refused, because
it trusted only the main chat and threads that a person opened.

## Scope and behavior

- `create_channel` and `update_channel` also work in a thread that the agent or a routine started, when every
  message of the turn was typed there by an owner or admin.
- Refused as before: routine runs, agent messages, task reports, script deliveries, welcome, reminder and
  late takeover triggers, members who are not owner or admin, turns that mix any of these, and linked chat
  apps. Channel tasks keep their own check.
- A message that OpenBot queues under a person's name, but that they did not type, is now marked `notTyped`:
  a late card answer, an emoji reaction reply and a relayed live voice request. These are refused in such a
  thread, so text in a card answer cannot create a channel there.
- Webhook routines and every other permission keep their rule.

## Known limits

- The main chat and threads that a person opened keep their old rule, so a late card answer there still counts
  as that person's request.
- A message queued before this change carries no `notTyped` mark.
- A turn that an agent starts itself when background work finishes has no message on record, so only an
  admin's message that joins it is checked. The main chat already works this way.
- Pressing Continue on a connector sign-in card sends a fixed sentence as an ordinary message, so it counts as
  typed. It needs the person's click, and only the connector's name varies.

# OBIP019: Waiting cards stay open, stand out, and warn before typed answers

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (changes waiting-card lifecycle, visual styling, and composer behavior) |
| Author | KovaForge |
| Date | 2026-12-28 |
| Sources | Fork commits `fab02be11d`, `342f930eea`, `74b0e05e72`, `1d1dad5d82`, `72d0a95642`; `src/backend/agent/attention-registry.ts`, `packages/ui/src/features/conversation/WaitingCards.tsx`, `packages/ui/src/features/conversation/CardAttention.tsx` |

## Summary

Interactive cards waiting on user decisions (`ask_ui`, `ask_user`, API key forms) were easy to miss, accidentally dismissed by sending a follow-up message, or silently answered when typing in the composer. This group makes waiting cards persistent, visually unmistakable, and explicit about what Enter will submit.

## Scope and behavior

### 19.1 Waiting cards stay open after a message

- `staysOpenAfterMessage` in `src/backend/agent/attention-registry.ts` keeps `ask_ui` cards, `ask_user` / `AskUserQuestion` cards, and API key forms open when the user sends a normal chat message, telling the agent that the message is neither an answer nor an approval.
- A new card with the same title/header replaces the old one; cards that execute on press (email send, thread archive), timed cards, location/health cards, plan/permission prompts, and providers that cannot accept a note still close as upstream does.
- Adds an out-of-view `WaitingCards` bar above the composer whenever a waiting card's buttons are scrolled out of view.

### 19.2 High-visibility waiting-card styling

- Pending cards that wait for user input render with a high-visibility yellow border and `"Needs your answer"` header strip (`CardAttention.tsx`, `styles/card-attention.css`), or dark red when a confirm card is marked dangerous, unaffected by the agent's accent color.
- Answered, skipped, and closed cards return to the standard neutral appearance.

### 19.3 Notice before typed text answers a question card

- Whenever typing in the composer will answer an open question card's current question (or submit the whole card on the last question), a notice above the composer warns the user before they press Enter (`ConversationComposer.tsx`).

## Key files and tests

- `src/backend/agent/attention-registry.ts`
- `src/backend/agent/prompts.ts`
- `packages/ui/src/features/conversation/WaitingCards.tsx`
- `packages/ui/src/features/conversation/CardAttention.tsx`
- `packages/ui/src/features/conversation/styles/card-attention.css`
- `src/renderer/src/features/conversation/ConversationComposer.tsx`
- `src/renderer/src/features/conversation/ConversationTimeline.tsx`
- `scripts/ui-blocks-e2e.ts`
- `scripts/question-steer-order-e2e.ts`

## Upstream PR readiness

**Issue first.** Deliberately reverses upstream's default "new message dismisses waiting card" behavior and alters card styling across chats. Needs maintainer alignment on UX before submitting a PR.

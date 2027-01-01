# OBIP030: Hand a key to the agent, and let cards close when the matter is done

| Field | Value |
| --- | --- |
| Status | Accepted |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (new card button, new agent tool, contract fields) |
| Author | KovaForge |
| Date | 2027-01-01 |
| Sources | `src/backend/agent/attention-registry.ts`, `src/backend/agent/prompts.ts`, `packages/ui/src/features/conversation/ui-blocks/UiBlockCard.tsx` |

## Summary

An API key form asked the person to type a key. When the person wanted the agent to fetch it, or the
key arrived another way, the card stayed open with nothing useful to press. It builds on the cards that
stay open in [OBIP019](OBIP019-waiting-cards-persistence-and-visibility.md).

## Scope and behavior

### 30.1 "Get it for me" on the API key form

- The button sits between Skip and Submit, for a form that waits in a running turn and for one that is
  answered late. The card closes as "Handed to <agent>" and is stored as cancelled, never answered.
- The agent gets the person's request to obtain the key itself: sign-in steps stay with the person, the
  value is never shown, the key gets only the access it needs, and the press approves no payment, plan
  change or other key. Typed text is discarded: it is not sent, saved or logged.
- `RespondToPromptInput.handOver` is a separate signal from an empty answer (Skip). The server accepts it
  only for an API key form, from people who may answer it, and refuses teammates and automatic responders.
  Only a server that sends `uiBlock.handOver` shows the button.
- `save_api_key` keeps its own limits. In a channel it still takes only a key that the person wrote in the
  request, so there the agent stores the key where the work needs it or shows the form again.

### 30.2 `openbot.close_card`

- An agent closes a card that it opened in the same chat, with a short reason. The card reads
  "Closed by <agent>: <reason>". A close is never an answer or an approval and sends no user message.
- It covers only the cards that stay open after a message. It refuses cards that run an action on press,
  Vault item, location and health cards, plan and permission prompts, app sign-in forms, a card that is
  saving, a card for one member, and a card that a workflow step waits on. If the person answered first,
  the answer counts.
- The open-card notes name the card ID and the tool.

### 30.3 A key saved another way closes the form

- A form closes when the asking agent can read a new value for exactly that key name: saved on the Vault
  page, through another form, or by `save_api_key`.
- A person's save reaches the agent as the same late message as the form. When the asking agent saved the
  key itself, its form closes with no message.

### Limits

- The phone app does not show "Get it for me". It still has Skip and Submit.

## Key files and tests

- `src/backend/agent/attention-registry.ts`, `prompts.ts`, `openbot-tool-router.ts`
- `src/backend/agent-api-keys.ts` (`readable`), `src/main/vault-service.ts` (`onPersonSavedApiKey`)
- `scripts/agent-api-keys-e2e.ts`, `scripts/agent-channel-create-e2e.ts`,
  `src/renderer/src/features/conversation/UiBlockPrompt.test.tsx`, `src/backend/agent/finish-check.test.ts`

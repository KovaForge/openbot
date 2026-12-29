# OBIP008: Keep Send enabled during reconnect and self-heal stuck reconnects

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group A: Direct upstream PR candidates |
| Upstream PR | Direct PR (renderer bug fix, no issue required under `CONTRIBUTING.md`) |
| Author | KovaForge |
| Date | 2026-12-22 |
| Sources | Fork commit `24c18b372a`; `src/renderer/src/features/servers/server-scope.tsx`, `src/renderer/src/features/conversation/composer-send-readiness.ts` |

## Summary

A desktop client could get stuck showing "Reconnecting..." when a server connection sequence advanced or transport flickered mid-load, locking the chat composer even when the host was reachable. This fix tracks workspace load ownership so stale loading flags always clear, and keeps the Send button and Enter shortcut active during reconnects.

## Scope and behavior

- `readWorkspace` tracks active load ownership via `createWorkspaceLoadCoordinator`, clears stale `connection.loading` on early exits or superseded loads, triggers a bounded refresh when `connectionSequence` advances mid-flight, and self-heals if recovery settles `online` behind the current sequence.
- Across Channel, Agent, and Direct chats, the Send button and submit shortcuts stay enabled during `starting`/`restarting` and while `connectionReady` is false.
- Submitting while unloaded attempts the send immediately and nudges a non-blocking reconnect in the background.
- Real composer guards remain enforced: archived channels, active uploads/submits, voice capture, and required provider updates still block sending.

## Key files and tests

- `src/renderer/src/features/servers/server-scope.tsx`
- `src/renderer/src/features/servers/server-scope-state.ts`
- `src/renderer/src/features/conversation/composer-send-readiness.ts`
- `src/renderer/src/features/conversation/conversation-scope.ts`
- `src/renderer/src/features/conversation/ConversationComposer.tsx`
- `src/renderer/src/features/conversation/ConversationView.tsx`
- `src/renderer/src/features/conversation/WorkspaceConversation.tsx`
- `src/renderer/src/features/conversation/WorkspaceDirectConversation.tsx`
- `src/renderer/src/features/conversation/stores/composer-actions.ts`
- `src/renderer/src/features/channels/channel-send.ts`
- `src/renderer/src/features/channels/channel-conversation.tsx`
- `src/renderer/src/features/channels/WorkspaceChannelConversation.tsx`
- `packages/ui/src/features/conversation/DirectConversation.tsx`

## Upstream PR readiness

**Direct PR.** Pure renderer resilience bug fix with no wire protocol or database schema changes. High user impact and self-contained.

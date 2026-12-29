# OBIP013: Chat UX and desktop windowing improvements

| Field | Value |
| --- | --- |
| Status | Done |
| Group | Group B: Upstream issue-first feature candidates |
| Upstream PR | Issue first (4 small, independent UI PRs once approved) |
| Author | KovaForge |
| Date | 2026-12-26 |
| Sources | Fork commits `e2eae6dc29`, `e38922c655`, `a8492cae74`, `8e24180cd0`, `8d5368f486` |

## Summary

Four small, self-contained desktop/web conversation UX upgrades that make multi-agent chats easier to read, forward, inspect, and arrange across windows without changing database schemas or core protocols.

## Scope and behavior

### 13.1 Always-visible local message timestamps

- Shows local `message.time` (`opacity: 1`, muted, `tabular-nums`, `datetime={message.createdAt}`) on every chat message regardless of `compactMessageActions`.
- Places the timestamp left of `AgentStepsDisclosure` when steps appear above the bubble (including standalone step rows and side threads), above the bubble for 1-on-1 replies without steps, right-aligned above your own messages (outside `.message-action-row`), left of the author name in channels, and aligned in the message column on channel continuations, with no duplicate hover timestamp.

### 13.2 Add an optional message with Send to channel

- Clicking **Send to channel** opens a small confirmation dialog (`SendToChannelDialog.tsx`) where you can write an optional note above the forwarded text and send with **Send** or `Ctrl+Enter`.
- Extends **Send to channel** to channel messages as well, forwarding to any other channel using the existing channel `send` command (text only; renderer-only change).

### 13.3 Open a channel in a new window

- Adds **Open in new window** to the sidebar channel context menu and an open-in-window indicator matching existing agent pop-out windows.
- Opens or focuses a top-level desktop window (`?window=channel&server=<serverId>&channel=<channelId>`), registers its server ID for live remote sync even when the main window switches servers, syncs `document.title` to the channel name, closes automatically if the channel is deleted or archived, isolates `localStorage` selection, and opens clicked agents in their own chat window.

### 13.4 Channel agent hover tooltip (provider, model, effort, and quota)

- Hovering over an agent in a channel shows its provider, active model, supported effort level, and remaining quota via `LabelTooltip`.

## Key files and tests

- Timestamps: `packages/ui/src/features/conversation/AgentSteps.tsx`, `ChatMessageRow.tsx`, `AgentThreadView.tsx`, `styles/messages.css`, `styles/agent-steps.css`, `src/renderer/src/features/conversation/ConversationTimeline.tsx`
- Send to channel: `src/renderer/src/features/conversation/SendToChannelDialog.tsx`, `SendToChannelDialog.test.tsx`, `send-to-channel.ts`, `src/renderer/src/features/channels/send-to-channel-targets.ts`
- Pop-out channel windows: `packages/contracts/src/ipc-app-auth.ts`, `src/main/main-window.ts`, `src/main/renderer-forwarders.ts`, `src/preload/index.ts`, `packages/ui/src/features/sidebar/SidebarChannelContextMenu.tsx`, `src/renderer/src/WorkspaceShell.tsx`
- Hover tooltip: `packages/ui/src/features/conversation/ChatMessageRow.tsx`, `packages/ui/src/features/team/team-rows.ts`, `src/renderer/src/features/team/team-rows.test.ts`

## Upstream PR readiness

**Issue first (each as a small, independent feature request).** Under `CONTRIBUTING.md`, UI appearance changes and new windowing/forwarding flows need an `approved` issue before code. Once approved, 13.1, 13.2, and 13.3 are clean, low-risk PRs; 13.4 should be decoupled from the fork's `team-rows.ts` helper before upstreaming.

import type { AgentEvent, ConversationMessage, ConversationPage, ConversationPageInfo } from "@openbot/contracts/ipc";
import {
  type ConversationPageMerge,
  mergeConversationPage,
  windowedSnapshotMessages,
} from "../features/conversation/conversation-merge";
import {
  type ConversationDeltaEvent,
  createLiveText,
  streamingMessage,
  withLiveText,
} from "../features/conversation/live-text";

export const UNSUPPORTED_NOTICE = "Open the main window for this.";

export interface RowSource {
  id: string;
  author: string;
  status: string;
  text: string;
}

export function rowSource(message: ConversationMessage): RowSource {
  const unsupported = Boolean(
    message.questionPrompt ||
      message.uiBlock ||
      message.attachments?.length ||
      message.voiceRecording ||
      message.imageGeneration ||
      message.videoGeneration ||
      message.skillSuggestion ||
      message.nearPayment,
  );
  const text = unsupported ? [message.text, `_${UNSUPPORTED_NOTICE}_`].filter(Boolean).join("\n\n") : message.text;
  return { id: message.id, author: message.author, status: message.status, text };
}

export function createTranscript(agentId: string) {
  const live = createLiveText();
  let messages: ConversationMessage[] = [];
  let pageInfo: ConversationPageInfo = { hasOlder: false, olderCursor: null };
  let revision = -1;
  let pageRevision = -1;
  let threadId: string | null = null;

  return {
    messages: (): readonly ConversationMessage[] => messages,
    pageInfo: (): ConversationPageInfo => pageInfo,
    threadId: (): string | null => threadId,

    applyPage(page: ConversationPage, merge: ConversationPageMerge): boolean {
      if (page.agentId !== agentId) return true;
      threadId = page.threadId;
      if (merge === "older") {
        messages = mergeConversationPage(messages, page.messages, merge);
        pageInfo = page.pageInfo;
        return true;
      }
      if (page.revision < pageRevision || !live.covers(page)) return false;
      const newer = live.newerThan(page);
      const shown = withLiveText(page, newer, "latest");
      const keepsOlder = merge === "latest" && messages.some((message) => message.id === shown.messages[0]?.id);
      messages = mergeConversationPage(messages, shown.messages, merge);
      if (!keepsOlder) pageInfo = page.pageInfo;
      pageRevision = page.revision;
      revision = Math.max(revision, shown.revision);
      live.releaseThrough(agentId, page.revision);
      return true;
    },

    applySnapshot(event: Extract<AgentEvent, { type: "conversation" }>): boolean {
      const { snapshot } = event;
      if (snapshot.revision < revision) return false;
      revision = snapshot.revision;
      threadId = snapshot.threadId;
      pageRevision = snapshot.revision;
      live.releaseThrough(agentId, snapshot.revision);
      messages = windowedSnapshotMessages(messages, snapshot.messages, { mode: "latest", capped: pageInfo.hasOlder });
      return true;
    },

    applyDelta(event: ConversationDeltaEvent): { message: ConversationMessage; added: boolean } | null {
      if (event.revision <= revision || !live.keep(event)) return null;
      revision = event.revision;
      const index = messages.findLastIndex((message) => message.id === event.messageId);
      const existing = messages[index];
      if (!existing) {
        const message = streamingMessage(event);
        messages.push(message);
        return { message, added: true };
      }
      const message: ConversationMessage = { ...existing, text: existing.text + event.delta, status: "streaming" };
      messages[index] = message;
      return { message, added: false };
    },
  };
}

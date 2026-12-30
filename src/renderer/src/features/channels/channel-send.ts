import { leadingAddress } from "@openbot/contracts/chat-tag-references";
import type { ChannelCommand, ChannelPage } from "@openbot/contracts/ipc";
import { isConnectionDrop } from "../../ui-errors";
import type { SendMessageResult } from "../conversation/conversation-types";
import { laterSentChannelMessageId, sentChannelMessageId } from "./channel-conversation-rows";

export interface SendChannelMessageInput {
  channelId: string;
  body: string;
  attachmentDraftIds: string[];
  replyToMessageId: string | null;
  clientMessageId?: string | undefined;
  baseline: number | null;
  connectionReady: () => boolean;
  onReconnect?: (() => void) | undefined;
  readOnly: boolean;
  archivedError: string;
  sendErrorFallback: string;
  isOwnSender: (senderId: string) => boolean;
  send: (input: Extract<ChannelCommand, { type: "send" }>) => Promise<ChannelPage>;
  laterSentMessage: (channelId: string, find: (page: ChannelPage) => string | null) => Promise<string | null>;
  errorDetails: (error: unknown, fallback: string) => { message: string; reference?: string | null };
}

export async function sendChannelMessage(input: SendChannelMessageInput): Promise<SendMessageResult> {
  if (input.readOnly) return { error: input.archivedError };
  if (!input.connectionReady()) input.onReconnect?.();
  const sequenceBefore = input.baseline ?? 0;
  const mention = leadingAddress(input.body).mentions[0];
  try {
    const after = await input.send({
      type: "send",
      operationId: input.clientMessageId ?? crypto.randomUUID(),
      channelId: input.channelId,
      text: input.body,
      recipientAgentId: mention?.id ?? null,
      replyToMessageId: input.replyToMessageId,
      attachmentDraftIds: input.attachmentDraftIds,
    });
    const messageId =
      sentChannelMessageId(after, sequenceBefore, input.body, input.isOwnSender) ??
      (await input.laterSentMessage(input.channelId, (page) =>
        laterSentChannelMessageId(page, input.baseline, input.body, input.isOwnSender),
      ));
    return messageId ? { messageId } : { unconfirmed: true };
  } catch (error) {
    const details = input.errorDetails(error, input.sendErrorFallback);
    const failure = { error: details.message, reference: details.reference };
    return isConnectionDrop(error) ? { ...failure, connectionDrop: true } : failure;
  }
}

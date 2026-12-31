import type { BloodReader } from "@openbot/contracts/blood-chat";
import {
  type ChannelMessage,
  type ConversationMessage,
  isNonPersonChannelAuthorId,
  resolveChannelAuthorName,
  SIGNED_OUT_CHANNEL_MEMBER_ID,
} from "@openbot/contracts/ipc";

export interface Author {
  name: string;
  own: boolean;
}

function isReader(memberId: string, reader: BloodReader): boolean {
  if (isNonPersonChannelAuthorId(memberId)) return false;
  if (memberId === SIGNED_OUT_CHANNEL_MEMBER_ID) return reader.onOwnComputer;
  if (memberId === reader.memberId) return true;
  return reader.onOwnComputer && memberId.startsWith("local-user:");
}

export function directAuthor(
  message: ConversationMessage,
  chatAgentId: string,
  agentName: (agentId: string) => string,
  reader: BloodReader,
): Author {
  const other = (name: string): Author => ({ name, own: false });
  if (message.source === "routine") return other(message.routine?.name ?? message.senderMember?.name ?? "Routine");
  if (message.senderAgentId) return other(agentName(message.senderAgentId));
  if (message.author === "assistant") return other(agentName(chatAgentId));
  if (message.senderMember && !isReader(message.senderMember.id, reader)) return other(message.senderMember.name);
  if (message.author === "user") return { name: "You", own: true };
  return other(message.author === "agent" ? "Agent" : "OpenBot");
}

export function channelAuthor(author: ChannelMessage["author"], reader: BloodReader): Author {
  return { name: resolveChannelAuthorName(author), own: author.kind === "member" && isReader(author.id, reader) };
}

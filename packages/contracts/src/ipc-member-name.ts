import { INPUT_LIMITS } from "./input-limits";
import type { ConversationMessage, ConversationMessageSender } from "./ipc-conversation-messages";
import { isEmailAddress } from "./ipc-email";

export const TEAM_MEMBER_FALLBACK_NAME = "Team member";

const CHANNEL_NON_PERSON_PREFIXES = ["agent:", "routine:", "outside-board:"] as const;

export interface MemberNameSource {
  serverDisplayName?: string | null | undefined;
  name?: string | null | undefined;
  email?: string | null | undefined;
  username?: string | null | undefined;
}

export type MemberNameResolver = (memberId: string) => string | undefined;

function hasReadableCharacter(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value);
}

function capitalizeWord(word: string): string {
  const [first, ...rest] = Array.from(word);
  if (!first) return "";
  return `${first.toUpperCase()}${rest.join("").toLowerCase()}`;
}

export function shortNameFromEmail(value: string): string {
  const trimmed = value.trim();
  const atIndex = trimmed.indexOf("@");
  const local = (atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed).replace(/^op[._-]+/iu, "");
  const words = local
    .split(/[._+\-\s]+/u)
    .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(hasReadableCharacter)
    .map(capitalizeWord);
  const result = words.join(" ").trim();
  return result ? result.slice(0, INPUT_LIMITS.accountName) : TEAM_MEMBER_FALLBACK_NAME;
}

function isEmailText(value: string): boolean {
  return isEmailAddress(value);
}

export function readableMemberName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (isEmailText(trimmed)) {
    const shortened = shortNameFromEmail(trimmed);
    return shortened === TEAM_MEMBER_FALLBACK_NAME ? null : shortened;
  }
  return hasReadableCharacter(trimmed) ? trimmed.slice(0, INPUT_LIMITS.accountName) : null;
}

export function memberDisplayName(member: MemberNameSource): string {
  return (
    readableMemberName(member.serverDisplayName) ??
    readableMemberName(member.name) ??
    readableMemberName(member.email) ??
    readableMemberName(member.username) ??
    TEAM_MEMBER_FALLBACK_NAME
  );
}

export function isNonPersonChannelAuthorId(id: string): boolean {
  return CHANNEL_NON_PERSON_PREFIXES.some((prefix) => id.startsWith(prefix));
}

export function resolveMemberSender(
  sender: ConversationMessageSender,
  resolveName?: MemberNameResolver,
): ConversationMessageSender {
  const resolved = resolveName?.(sender.id) ?? readableMemberName(sender.name) ?? TEAM_MEMBER_FALLBACK_NAME;
  const bounded = resolved.slice(0, INPUT_LIMITS.accountName);
  return bounded === sender.name ? sender : { id: sender.id, name: bounded };
}

export function resolveConversationMessageSenders(
  message: ConversationMessage,
  resolveName?: MemberNameResolver,
): ConversationMessage {
  const senderMember = message.senderMember ? resolveMemberSender(message.senderMember, resolveName) : undefined;
  const respondedBy = message.uiBlock?.state.respondedBy;
  const nextRespondedBy = respondedBy ? resolveMemberSender(respondedBy, resolveName) : undefined;
  const senderChanged = message.senderMember !== undefined && senderMember !== message.senderMember;
  const respondedChanged = respondedBy !== undefined && nextRespondedBy !== respondedBy;
  if (!senderChanged && !respondedChanged) return message;
  return {
    ...message,
    ...(senderChanged && senderMember ? { senderMember } : {}),
    ...(respondedChanged && message.uiBlock && nextRespondedBy
      ? {
          uiBlock: {
            ...message.uiBlock,
            state: {
              ...message.uiBlock.state,
              respondedBy: nextRespondedBy,
            },
          },
        }
      : {}),
  };
}

export function resolveConversationMessagesSenders(
  messages: readonly ConversationMessage[],
  resolveName?: MemberNameResolver,
): ConversationMessage[] {
  let changed = false;
  const next = messages.map((message) => {
    const resolved = resolveConversationMessageSenders(message, resolveName);
    if (resolved !== message) changed = true;
    return resolved;
  });
  return changed ? next : [...messages];
}

export function resolveConversationReferencesSenders(
  references: Record<string, ConversationMessage>,
  resolveName?: MemberNameResolver,
): Record<string, ConversationMessage> {
  let changed = false;
  const next: Record<string, ConversationMessage> = {};
  for (const [id, message] of Object.entries(references)) {
    const resolved = resolveConversationMessageSenders(message, resolveName);
    if (resolved !== message) changed = true;
    next[id] = resolved;
  }
  return changed ? next : references;
}

export function resolveChannelAuthorName(
  author: { kind: "member" | "agent" | "coordinator"; id: string; name: string },
  resolveName?: MemberNameResolver,
): string {
  if (author.kind !== "member" || isNonPersonChannelAuthorId(author.id)) return author.name;
  return (resolveName?.(author.id) ?? readableMemberName(author.name) ?? TEAM_MEMBER_FALLBACK_NAME).slice(
    0,
    INPUT_LIMITS.accountName,
  );
}

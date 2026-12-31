import type { AgentMessage } from "../../data";

const SHOWN_TASK_REPORT_PREFIX = "task-report:";

export function shownReportTaskId(messageId: string): string | null {
  if (!messageId.startsWith(SHOWN_TASK_REPORT_PREFIX)) return null;
  const rest = messageId.slice(SHOWN_TASK_REPORT_PREFIX.length);
  const end = rest.lastIndexOf(":");
  return end > 0 ? rest.slice(0, end) : null;
}

export function threadAnswerRecipients(
  messages: readonly AgentMessage[],
  agentId: string,
): ReadonlyMap<string, string> {
  const personTurns = new Set<string>();
  const senders = new Map<string, string>();
  for (const message of messages) {
    if (!message.turnId) continue;
    if (message.author === "you") {
      personTurns.add(message.turnId);
      continue;
    }
    const { exchange } = message;
    if (exchange?.direction !== "incoming" || exchange.replyToMessageId || !exchange.senderAgentId) continue;
    if (exchange.senderAgentId === agentId || exchange.expectsReply !== false)
      senders.set(message.turnId, exchange.senderAgentId);
  }
  const answers = new Map<string, { messageId: string; recipient: string }>();
  let recipient: string | undefined;
  for (const message of messages) {
    if (!message.turnId) continue;
    recipient = personTurns.has(message.turnId) ? undefined : (senders.get(message.turnId) ?? recipient);
    if (!recipient || message.author !== "agent" || message.exchange || !message.body.trim()) continue;
    answers.set(message.turnId, { messageId: message.id, recipient });
  }
  return new Map([...answers.values()].map((answer) => [answer.messageId, answer.recipient]));
}

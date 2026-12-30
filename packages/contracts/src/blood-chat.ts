import type {
  AgentEvent,
  ConversationPage,
  ConversationPageAnchor,
  ConversationReadState,
  QueuedMessageReceipt,
} from "./ipc";

export interface BloodChatApi {
  agentId: string;
  serverId: string;
  readPage: (anchor: ConversationPageAnchor, limit: number) => Promise<ConversationPage>;
  send: (text: string, clientMessageId: string) => Promise<QueuedMessageReceipt>;
  markRead: (messageId: string) => Promise<ConversationReadState>;
  onEvent: (listener: (event: AgentEvent) => void) => void;
}

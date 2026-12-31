import type {
  AgentEvent,
  ChannelPage,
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
  onMissionState: (listener: (state: BloodMissionState) => void) => () => void;
}

export type BloodWorkStatus = "idle" | "working" | "blocked" | "waiting" | "done";

export interface BloodWorkState {
  status: BloodWorkStatus;
  streaming: boolean;
  approvals: number;
  questions: number;
  /** Why the assignment is blocked. Absent while it is not blocked. */
  reason?: string;
  /** When the running turn began. Absent when the window did not see it start. */
  startedAt?: number;
}

export interface BloodAgentState extends BloodWorkState {
  id: string;
  name: string;
  model: string;
  provider: string;
  /** The direct conversation alone, without work the agent does in channels. */
  direct: BloodWorkState;
  quota: { remainingPercent: number; windowMinutes: number | null; resetsAt: number | null }[];
}

export interface BloodChannelState extends BloodWorkState {
  id: string;
  name: string;
  agents: (BloodWorkState & { id: string })[];
  handoffs: { taskId: string; revision: number; fromAgentId: string; toAgentId: string }[];
}

export interface BloodMissionState {
  agents: BloodAgentState[];
  channels: BloodChannelState[];
  activityComplete: boolean;
  attentionComplete: boolean;
}

/** The mission window's bridge. One server, every conversation on it, and nothing else. */
export interface BloodMissionApi {
  /** The agent the window was opened on. Empty when none was named. */
  agentId: string;
  serverId: string;
  onState: (listener: (state: BloodMissionState) => void) => void;
  /** Reports the server connection. A return to connected means every page must be read again. */
  onConnection: (listener: (connected: boolean) => void) => void;
  onEvent: (listener: (event: AgentEvent) => void) => void;
  readDirect: (agentId: string, anchor: ConversationPageAnchor, limit: number) => Promise<ConversationPage>;
  sendDirect: (agentId: string, text: string, clientMessageId: string) => Promise<QueuedMessageReceipt>;
  markDirectRead: (agentId: string, messageId: string) => Promise<ConversationReadState>;
  readChannel: (channelId: string, beforeSequence?: number) => Promise<ChannelPage>;
  sendChannel: (channelId: string, text: string, operationId: string) => Promise<void>;
  markChannelRead: (channelId: string, throughSequence: number, operationId: string) => Promise<void>;
}

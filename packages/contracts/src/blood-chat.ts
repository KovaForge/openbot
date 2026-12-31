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
  onMissionState: (listener: (state: BloodMissionState) => void) => () => void;
}

export type BloodWorkStatus = "idle" | "working" | "blocked" | "waiting" | "done";

export interface BloodWorkState {
  status: BloodWorkStatus;
  streaming: boolean;
  approvals: number;
  questions: number;
}

export interface BloodAgentState extends BloodWorkState {
  id: string;
  name: string;
  model: string;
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

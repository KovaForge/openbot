import type {
  AgentEvent,
  AgentPromptQuestion,
  AgentReasoningEffort,
  AgentTask,
  AttachmentDataInput,
  ChannelPage,
  ChannelSideThread,
  ClientAgentModelOption,
  ConversationPage,
  ConversationPageAnchor,
  ConversationReadState,
  ConversationSearchPage,
  ConversationSnapshot,
  DraftAttachment,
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
  /** The running direct turn, which Stop interrupts. */
  turnId?: string;
}

export interface BloodAgentState extends BloodWorkState {
  id: string;
  name: string;
  model: string;
  provider: string;
  effort: string;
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
export interface BloodSendExtra {
  attachmentDraftIds?: string[];
  /** A side thread of the direct conversation. */
  taskId?: string;
}

export interface BloodMissionApi {
  /** The agent the window was opened on. Empty when none was named. */
  agentId: string;
  serverId: string;
  onState: (listener: (state: BloodMissionState) => void) => void;
  /** Reports the server connection. A return to connected means every page must be read again. */
  onConnection: (listener: (connected: boolean) => void) => void;
  onEvent: (listener: (event: AgentEvent) => void) => void;
  readDirect: (agentId: string, anchor: ConversationPageAnchor, limit: number) => Promise<ConversationPage>;
  sendDirect: (
    agentId: string,
    text: string,
    clientMessageId: string,
    extra?: BloodSendExtra,
  ) => Promise<QueuedMessageReceipt>;
  markDirectRead: (agentId: string, messageId: string) => Promise<ConversationReadState>;
  readChannel: (channelId: string, beforeSequence?: number) => Promise<ChannelPage>;
  sendChannel: (channelId: string, text: string, operationId: string, attachmentDraftIds?: string[]) => Promise<void>;
  interrupt: (agentId: string, turnId: string) => Promise<void>;
  stopChannelTask: (channelId: string, taskId: string, operationId: string) => Promise<void>;
  chooseAttachments: () => Promise<DraftAttachment[]>;
  importAttachments: (files: AttachmentDataInput[]) => Promise<DraftAttachment[]>;
  discardAttachment: (id: string) => Promise<void>;
  openAttachment: (id: string, name: string) => Promise<void>;
  transcribe: (audio: Uint8Array) => Promise<string>;
  listModels: () => Promise<ClientAgentModelOption[]>;
  setModel: (agentId: string, model: ClientAgentModelOption, effort: AgentReasoningEffort) => Promise<void>;
  listTasks: (agentId: string) => Promise<AgentTask[]>;
  readTask: (agentId: string, taskId: string) => Promise<ConversationSnapshot>;
  listSideThreads: () => Promise<ChannelSideThread[]>;
  search: (query: string, agentId?: string) => Promise<ConversationSearchPage>;
  openUrl: (url: string) => Promise<void>;
  markChannelRead: (channelId: string, throughSequence: number, operationId: string) => Promise<void>;
  onDecisions: (listener: (decisions: BloodDecision[]) => void) => void;
  respondApproval: (requestId: string | number, decision: "accept" | "decline") => Promise<void>;
  respondPrompt: (requestId: string | number, answers: Record<string, string[]>) => Promise<void>;
  resolveInbox: (id: string, status: "approved" | "declined" | "done") => Promise<void>;
  readOutcomes: () => Promise<BloodOutcomes>;
}

export type BloodOutcomeState = "open" | "blocked" | "delivered";

export interface BloodOutcome {
  id: string;
  title: string;
  owner: string;
  channel: string;
  state: BloodOutcomeState;
  blocker: string | null;
  updatedAt: string;
  deliveredAt: string | null;
  checks: { label: string; passed: boolean }[];
  evidence: { at: string; actor: string; summary: string }[];
}

export interface BloodOutcomes {
  /** False when the ledger could not be read, so an empty list is never shown as "nothing open". */
  available: boolean;
  items: BloodOutcome[];
  deliveredTotal: number;
}

export const BLOOD_OUTCOMES_CHANNEL = "blood-mission:outcomes";

interface BloodDecisionSource {
  key: string;
  agentId: string;
  /** The channel whose turn is asking. Null for a direct conversation. */
  channelId: string | null;
}

export type BloodDecision =
  | (BloodDecisionSource & {
      kind: "approval";
      requestId: string | number;
      what: "command" | "file-change" | "permissions";
      command: string | null;
      folder: string | null;
      reason: string | null;
      /** False when only the stock dialog shows the whole request. */
      answerable: boolean;
    })
  | (BloodDecisionSource & {
      kind: "question";
      requestId: string | number;
      questions: AgentPromptQuestion[];
      answerable: boolean;
    })
  | (BloodDecisionSource & { kind: "takeover"; requestId: string | number })
  | (BloodDecisionSource & {
      kind: "inbox";
      id: string;
      title: string;
      summary: string;
      recommendation: string | null;
      sourceLabel: string | null;
      choice: "approval" | "decision";
    });

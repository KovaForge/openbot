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
  reason?: string;
  startedAt?: number;
  turnId?: string;
}

export interface BloodAgentState extends BloodWorkState {
  id: string;
  name: string;
  model: string;
  provider: string;
  effort: string;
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

export interface BloodReader {
  memberId: string | null;
  onOwnComputer: boolean;
}

export interface BloodSendExtra {
  attachmentDraftIds?: string[];
  taskId?: string;
}

export interface BloodMissionApi {
  agentId: string;
  serverId: string;
  onState: (listener: (state: BloodMissionState) => void) => void;
  onConnection: (listener: (connected: boolean) => void) => void;
  reader: () => Promise<BloodReader>;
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
  available: boolean;
  items: BloodOutcome[];
  deliveredTotal: number;
}

export const BLOOD_OUTCOMES_CHANNEL = "blood-mission:outcomes";

interface BloodDecisionSource {
  key: string;
  agentId: string;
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

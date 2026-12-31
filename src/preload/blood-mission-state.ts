import { accountUsageCoversModel, usageGroupForModel, usageQuotaForModel } from "@openbot/contracts/agent-providers";
import type {
  BloodAgentState,
  BloodChannelState,
  BloodMissionState,
  BloodWorkState,
  BloodWorkStatus,
} from "@openbot/contracts/blood-chat";
import type {
  AccountUsageLimit,
  AgentRuntimeSnapshot,
  ChannelPage,
  ChannelSummary,
  ClientAgentSummary,
} from "@openbot/contracts/ipc";
import { DEFAULT_PROVIDER_ACCOUNT_ID, isAgentProvider } from "@openbot/contracts/ipc";

export type MissionChannel = Pick<
  ChannelSummary,
  | "id"
  | "name"
  | "title"
  | "threads"
  | "activeTasks"
  | "openTasks"
  | "workingAgentIds"
  | "failedWork"
  | "stoppedWork"
  | "lastMessage"
>;

export type MissionAgent = Pick<
  ClientAgentSummary,
  "id" | "name" | "threadId" | "provider" | "model" | "providerAccountId"
>;

export interface MissionAttention {
  kind: "approval" | "question" | "takeover";
  agentId: string;
  threadId: string;
}

interface MissionInput {
  agents: readonly MissionAgent[];
  channels: readonly MissionChannel[];
  pages: ReadonlyMap<string, ChannelPage>;
  runtime: AgentRuntimeSnapshot | null;
  attention: Iterable<MissionAttention>;
  usage: Iterable<AccountUsageLimit>;
  directTurns: ReadonlyMap<string, { status: BloodWorkStatus; streaming: boolean }>;
}

const PRIORITY = { idle: 0, done: 1, blocked: 2, working: 3, waiting: 4 };

function noWork(): BloodWorkState {
  return { status: "idle", streaming: false, approvals: 0, questions: 0 };
}

function activity(work: BloodWorkState, status: BloodWorkStatus): void {
  if (PRIORITY[status] > PRIORITY[work.status]) work.status = status;
}

function attention(work: BloodWorkState, kind: MissionAttention["kind"]): void {
  if (kind === "approval") work.approvals++;
  if (kind === "question") work.questions++;
  activity(work, "waiting");
}

function quota(agent: MissionAgent, readings: readonly AccountUsageLimit[]): BloodAgentState["quota"] {
  if (!isAgentProvider(agent.provider)) return [];
  const account = agent.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const limit = readings.find(
    (row) => row.id === agent.provider && (row.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) === account,
  );
  if (!limit || limit.readFailed) return [];
  const modelWindow = usageGroupForModel(limit.modelWindows ?? [], agent.model);
  const reading = modelWindow ?? usageQuotaForModel(limit, agent.model);
  if (reading === limit && !accountUsageCoversModel(agent.provider, agent.model)) return [];
  return [reading?.primary, reading?.secondary, reading && "tertiary" in reading ? reading.tertiary : null].flatMap(
    (window) =>
      window
        ? [
            {
              remainingPercent: Math.max(0, Math.min(100, 100 - window.usedPercent)),
              windowMinutes: window.windowDurationMins,
              resetsAt: window.resetsAt,
            },
          ]
        : [],
  );
}

export function projectMissionState(input: MissionInput): BloodMissionState {
  const { runtime } = input;
  const agents = new Map(input.agents.map((agent) => [agent.id, noWork()]));
  const standalone = (id: string) => agents.get(id) ?? noWork();
  const byChannel = new Map<string, Map<string, BloodWorkState>>();
  const threadChannels = new Map<string, string>();

  for (const channel of input.channels) {
    const work = new Map<string, BloodWorkState>();
    byChannel.set(channel.id, work);
    for (const thread of channel.threads ?? []) threadChannels.set(thread.threadId, channel.id);
  }

  function inChannel(channelId: string, agentId: string): BloodWorkState {
    const work = byChannel.get(channelId);
    const existing = work?.get(agentId);
    if (existing) return existing;
    const next = noWork();
    work?.set(agentId, next);
    return next;
  }

  for (const turn of runtime?.activeTurns ?? []) activity(standalone(turn.agentId), "working");
  for (const work of runtime?.work ?? []) {
    activity(standalone(work.agentId), work.status === "failed" ? "blocked" : "working");
  }
  for (const { agentId } of runtime?.workingAgents ?? []) activity(standalone(agentId), "working");
  for (const { agentId } of runtime?.failedTurns ?? []) activity(standalone(agentId), "blocked");
  for (const { agentId } of runtime?.usageLimits ?? []) activity(standalone(agentId), "blocked");
  for (const { agentId, channelId, threadId } of runtime?.channelTurns ?? []) {
    threadChannels.set(threadId, channelId);
    activity(inChannel(channelId, agentId), "working");
  }

  for (const request of input.attention) {
    attention(standalone(request.agentId), request.kind);
    const channelId = threadChannels.get(request.threadId);
    if (channelId) attention(inChannel(channelId, request.agentId), request.kind);
  }

  const channels = input.channels.map((channel): BloodChannelState => {
    const work = noWork();
    const page = input.pages.get(channel.id);
    const handoffs: BloodChannelState["handoffs"] = [];
    for (const id of channel.workingAgentIds ?? []) activity(inChannel(channel.id, id), "working");
    for (const item of [...(channel.failedWork ?? []), ...(channel.stoppedWork ?? [])]) {
      activity(inChannel(channel.id, item.agentId), "blocked");
    }
    if (page) {
      const taskById = new Map(page.tasks.map((task) => [task.id, task]));
      const requestAuthors = new Map(
        page.messages.flatMap((message) => (message.author.kind === "agent" ? [[message.id, message.author.id]] : [])),
      );
      const held = new Set(page.waits?.map((wait) => wait.taskId));
      for (const task of page.tasks) {
        if (!task.ownerAgentId) continue;
        const requestedBy = requestAuthors.get(task.requestMessageId);
        const parentOwner = task.parentTaskId ? taskById.get(task.parentTaskId)?.ownerAgentId : null;
        const sender = requestedBy ?? parentOwner;
        if (sender && sender !== task.ownerAgentId) {
          handoffs.push({
            taskId: task.id,
            revision: task.revision,
            fromAgentId: sender,
            toAgentId: task.ownerAgentId,
          });
        }
        if (task.state === "running" || (task.state === "queued" && !held.has(task.id))) {
          activity(inChannel(channel.id, task.ownerAgentId), "working");
        } else if (
          task.state === "waiting" ||
          task.state === "queued" ||
          task.state === "paused" ||
          task.state === "failed"
        ) {
          activity(inChannel(channel.id, task.ownerAgentId), "blocked");
        } else if (task.state === "completed") {
          activity(inChannel(channel.id, task.ownerAgentId), "done");
        }
      }
      for (const message of page.messages) {
        if (
          message.superseded ||
          message.author.kind !== "agent" ||
          message.message.author !== "assistant" ||
          message.message.status !== "streaming" ||
          message.message.itemType === "commentary"
        )
          continue;
        const row = inChannel(channel.id, message.author.id);
        if (row.status === "working") row.streaming = true;
      }
    }
    const last = channel.lastMessage;
    if (last?.author?.kind === "agent") {
      const row = inChannel(channel.id, last.author.id);
      if (last.status === "completed") activity(row, "done");
    }
    const participants = [...(byChannel.get(channel.id) ?? [])].map(([id, row]) => {
      activity(work, row.status);
      work.approvals += row.approvals;
      work.questions += row.questions;
      work.streaming ||= row.streaming;
      const agent = standalone(id);
      activity(agent, row.status);
      agent.streaming ||= row.streaming;
      return { id, ...row };
    });
    if (channel.activeTasks > 0 && participants.length === 0) activity(work, "working");
    return { id: channel.id, name: channel.title || channel.name, ...work, agents: participants, handoffs };
  });

  for (const [id, turn] of input.directTurns) {
    const work = standalone(id);
    activity(work, turn.status);
    work.streaming ||= turn.streaming;
  }
  const usage = [...input.usage];
  return {
    agents: input.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      model: agent.model,
      ...standalone(agent.id),
      quota: quota(agent, usage),
    })),
    channels,
    activityComplete: runtime !== null,
    attentionComplete: runtime?.attentionComplete === true,
  };
}

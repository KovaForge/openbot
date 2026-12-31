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
  ChannelTask,
  ChannelTaskWait,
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
> & { parentChannelId?: string };

export type MissionAgent = Pick<
  ClientAgentSummary,
  "id" | "name" | "threadId" | "provider" | "model" | "providerAccountId" | "reasoningEffort"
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
  directTurns: ReadonlyMap<string, { turnId: string; status: BloodWorkStatus; streaming: boolean }>;
  /** Assignment keys with the time their running turn was seen to start. */
  starts?: ReadonlyMap<string, number>;
}

export function assignmentKey(channelId: string | null, agentId: string): string {
  return JSON.stringify([channelId, agentId]);
}

const PRIORITY = { idle: 0, done: 1, blocked: 2, working: 3, waiting: 4 };

function noWork(): BloodWorkState {
  return { status: "idle", streaming: false, approvals: 0, questions: 0 };
}

function activity(work: BloodWorkState, status: BloodWorkStatus): void {
  if (PRIORITY[status] > PRIORITY[work.status]) work.status = status;
}

function block(work: BloodWorkState, reason: string): void {
  work.reason ??= reason;
  activity(work, "blocked");
}

function waitReason(wait: ChannelTaskWait): string {
  switch (wait.reason) {
    case "agent-busy":
      return `Busy in ${wait.channelName}`;
    case "channel-full":
      return "The channel is at its limit of working agents";
    case "resource":
      return wait.resource === "browser" ? "Waiting for the browser" : "Waiting for a folder";
    case "service-silent":
      return `${wait.service} is not answering`;
    case "queue-held":
      return "The queue is held";
    case "agent-working":
      return "Waiting for the agent to finish other work";
  }
}

function taskReason(task: ChannelTask, wait: ChannelTaskWait | undefined): string {
  if (wait) return waitReason(wait);
  const error = task.error?.split("\n", 1)[0]?.trim().slice(0, 140);
  if (error) return error;
  if (task.state === "paused") return "Paused";
  if (task.state === "failed") return "The run failed";
  return "Waiting on other work";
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
  const direct = new Map(input.agents.map((agent) => [agent.id, noWork()]));
  const directThreads = new Map(input.agents.map((agent) => [agent.id, agent.threadId]));
  const own = (id: string) => direct.get(id) ?? noWork();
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

  for (const turn of runtime?.activeTurns ?? []) {
    activity(standalone(turn.agentId), "working");
    if (directThreads.get(turn.agentId) === turn.threadId) {
      activity(own(turn.agentId), "working");
      own(turn.agentId).turnId = turn.turnId;
    }
  }
  for (const work of runtime?.work ?? []) {
    if (work.status === "failed") block(standalone(work.agentId), "The run failed");
    else activity(standalone(work.agentId), "working");
  }
  for (const { agentId } of runtime?.workingAgents ?? []) activity(standalone(agentId), "working");
  for (const { agentId } of runtime?.failedTurns ?? []) {
    block(standalone(agentId), "The last turn failed");
    block(own(agentId), "The last turn failed");
  }
  for (const { agentId } of runtime?.usageLimits ?? []) {
    block(standalone(agentId), "Usage limit reached");
    block(own(agentId), "Usage limit reached");
  }
  for (const { agentId, channelId, threadId } of runtime?.channelTurns ?? []) {
    threadChannels.set(threadId, channelId);
    activity(inChannel(channelId, agentId), "working");
  }

  for (const request of input.attention) {
    attention(standalone(request.agentId), request.kind);
    const channelId = threadChannels.get(request.threadId);
    if (channelId) attention(inChannel(channelId, request.agentId), request.kind);
    else attention(own(request.agentId), request.kind);
  }

  const channels = input.channels.map((channel): BloodChannelState => {
    const work = noWork();
    const page = input.pages.get(channel.id);
    const handoffs: BloodChannelState["handoffs"] = [];
    for (const id of channel.workingAgentIds ?? []) activity(inChannel(channel.id, id), "working");
    for (const item of [...(channel.failedWork ?? []), ...(channel.stoppedWork ?? [])]) {
      block(inChannel(channel.id, item.agentId), "Stopped before it finished");
    }
    if (page) {
      const taskById = new Map(page.tasks.map((task) => [task.id, task]));
      const requestAuthors = new Map(
        page.messages.flatMap((message) => (message.author.kind === "agent" ? [[message.id, message.author.id]] : [])),
      );
      const held = new Map(page.waits?.map((wait) => [wait.taskId, wait]));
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
          block(inChannel(channel.id, task.ownerAgentId), taskReason(task, held.get(task.id)));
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
    if (turn.status === "working") own(id).turnId = turn.turnId;
    else if (own(id).turnId === turn.turnId) delete own(id).turnId;
    for (const work of [standalone(id), own(id)]) {
      if (turn.status === "blocked") block(work, "The turn stopped before it finished");
      else activity(work, turn.status);
      work.streaming ||= turn.streaming;
    }
  }
  const usage = [...input.usage];
  const finish = (work: BloodWorkState, key: string) => {
    if (work.status !== "blocked") delete work.reason;
    const startedAt = input.starts?.get(key);
    if (work.status === "working" && startedAt !== undefined) work.startedAt = startedAt;
  };
  for (const [id, work] of direct) finish(work, assignmentKey(null, id));
  for (const work of agents.values()) if (work.status !== "blocked") delete work.reason;
  const folded = foldThreads(channels, input.channels);
  for (const channel of folded) {
    for (const row of channel.agents) finish(row, assignmentKey(channel.id, row.id));
    if (channel.status !== "blocked") delete channel.reason;
  }
  return {
    agents: input.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      model: agent.model,
      provider: agent.provider,
      effort: agent.reasoningEffort,
      ...standalone(agent.id),
      direct: own(agent.id),
      quota: quota(agent, usage),
    })),
    channels: folded,
    activityComplete: runtime !== null,
    attentionComplete: runtime?.attentionComplete === true,
  };
}

/** A side thread's work belongs to its parent channel's artery. */
function foldThreads(channels: BloodChannelState[], sources: readonly MissionChannel[]): BloodChannelState[] {
  const parents = new Map(sources.map((channel) => [channel.id, channel.parentChannelId]));
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  for (const channel of channels) {
    const parent = byId.get(parents.get(channel.id) ?? "");
    if (!parent) continue;
    activity(parent, channel.status);
    parent.approvals += channel.approvals;
    parent.questions += channel.questions;
    parent.streaming ||= channel.streaming;
    parent.handoffs.push(...channel.handoffs);
    for (const row of channel.agents) {
      const existing = parent.agents.find((item) => item.id === row.id);
      if (!existing) {
        parent.agents.push({ ...row });
        continue;
      }
      existing.approvals += row.approvals;
      existing.questions += row.questions;
      existing.streaming ||= row.streaming;
      if (row.reason) existing.reason ??= row.reason;
      activity(existing, row.status);
    }
  }
  return channels.filter((channel) => !byId.has(parents.get(channel.id) ?? ""));
}

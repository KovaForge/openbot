import {
  type AvatarColor,
  type AvatarHue,
  type ChannelSideThread,
  type ChannelSummary,
  type ChannelTask,
  type QueueSnapshot,
  queueHoldWorker,
} from "@openbot/contracts/ipc";
import type { AgentProfile } from "../../data";

export type GlobalActivityLocation =
  | { kind: "direct" }
  | { kind: "subagent" }
  | { kind: "background" }
  | { kind: "thread"; title: string }
  | { kind: "channel"; name: string }
  | { kind: "channel-thread"; channelName: string; title: string }
  | { kind: "channel-tasks"; count: number };

export type GlobalActivityTarget =
  | { kind: "agent"; agentId: string; threadId?: string | undefined }
  | { kind: "channel"; channelId: string };

export interface GlobalActivityEntry {
  id: string;
  agentId: string | null;
  agentName: string;
  avatarSeed?: string | undefined;
  avatarHue?: AvatarHue | null | undefined;
  avatarColor?: AvatarColor | null | undefined;
  avatarUrl?: string | null | undefined;
  location: GlobalActivityLocation;
  target: GlobalActivityTarget;
}

export interface GlobalActivityRunningTask {
  id: string;
  title: string;
}

export interface GlobalActivityOpenChannel {
  channelId: string;
  tasks: readonly Pick<ChannelTask, "ownerAgentId" | "state">[];
}

export interface GlobalAgentActivityInput {
  agents: readonly Pick<AgentProfile, "id" | "name" | "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl">[];
  activeTurns: Record<string, string | null>;
  subagentTurns?: Record<string, string> | undefined;
  backgroundWork?: Record<string, number> | undefined;
  queues: Record<string, QueueSnapshot>;
  workingAgentIds?: ReadonlySet<string> | undefined;
  runningTasks?: Record<string, readonly GlobalActivityRunningTask[]> | undefined;
  channels?:
    | readonly Pick<ChannelSummary, "id" | "name" | "archived" | "activeTasks" | "workingAgentIds">[]
    | undefined;
  channelThreads?:
    | readonly Pick<
        ChannelSideThread,
        "id" | "parentChannelId" | "title" | "archived" | "activeTasks" | "workingAgentIds"
      >[]
    | undefined;
  openChannel?: GlobalActivityOpenChannel | null | undefined;
}

interface BackgroundTasksIndexEntry {
  main: boolean;
  taskIds: string[];
}

function indexBackgroundWork(
  backgroundWork: Record<string, number> | undefined,
): Map<string, BackgroundTasksIndexEntry> | null {
  if (!backgroundWork) return null;
  const keys = Object.keys(backgroundWork);
  if (keys.length === 0) return null;
  const index = new Map<string, BackgroundTasksIndexEntry>();
  for (const key of keys) {
    const slash = key.indexOf("/");
    if (slash === -1) {
      const existing = index.get(key);
      if (existing) existing.main = true;
      else index.set(key, { main: true, taskIds: [] });
      continue;
    }
    const agentId = key.slice(0, slash);
    const taskId = key.slice(slash + 1);
    if (!agentId || !taskId) continue;
    const existing = index.get(agentId);
    if (existing) existing.taskIds.push(taskId);
    else index.set(agentId, { main: false, taskIds: [taskId] });
  }
  return index;
}

function agentAvatarFields(
  agent: Pick<AgentProfile, "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl">,
): Pick<GlobalActivityEntry, "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl"> {
  return {
    avatarSeed: agent.avatarSeed,
    avatarHue: agent.avatarHue,
    avatarColor: agent.avatarColor,
    avatarUrl: agent.avatarUrl,
  };
}

function runningOwnerIds(
  workingAgentIds: readonly string[] | undefined,
  channelId: string,
  openChannel: GlobalActivityOpenChannel | null | undefined,
): string[] {
  if (workingAgentIds && workingAgentIds.length > 0) return [...workingAgentIds];
  if (openChannel?.channelId !== channelId) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const task of openChannel.tasks) {
    if (task.state !== "running" || !task.ownerAgentId || seen.has(task.ownerAgentId)) continue;
    seen.add(task.ownerAgentId);
    ids.push(task.ownerAgentId);
  }
  return ids;
}

export function computeGlobalAgentActivity(input: GlobalAgentActivityInput): GlobalActivityEntry[] {
  const entries: GlobalActivityEntry[] = [];
  const agentById = new Map(input.agents.map((agent) => [agent.id, agent] as const));
  const attributedAgents = new Set<string>();
  const backgroundByAgent = indexBackgroundWork(input.backgroundWork);

  for (const agent of input.agents) {
    const runningTasks = input.runningTasks?.[agent.id] ?? [];
    const runningTaskIds = new Set<string>();
    for (const task of runningTasks) {
      runningTaskIds.add(task.id);
      attributedAgents.add(agent.id);
      const title = task.title.trim();
      entries.push({
        id: `task:${agent.id}:${task.id}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: title ? { kind: "thread", title } : { kind: "direct" },
        target: { kind: "agent", agentId: agent.id, threadId: task.id },
      });
    }

    const bg = backgroundByAgent?.get(agent.id);
    for (const taskId of bg?.taskIds ?? []) {
      if (runningTaskIds.has(taskId)) continue;
      attributedAgents.add(agent.id);
      entries.push({
        id: `bg:${agent.id}:${taskId}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "background" },
        target: { kind: "agent", agentId: agent.id, threadId: taskId },
      });
    }

    const queue = input.queues[agent.id];
    const hasRunningQueue =
      Boolean(queue?.deliveries.some((delivery) => delivery.status === "starting" || delivery.status === "running")) ||
      queueHoldWorker(queue?.hold) === agent.id;
    const hasMainTurn = Boolean(input.activeTurns[agent.id]);
    const hasSubagent = Boolean(input.subagentTurns?.[agent.id]);

    if (hasMainTurn || hasRunningQueue) {
      attributedAgents.add(agent.id);
      entries.push({
        id: `agent:${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "direct" },
        target: { kind: "agent", agentId: agent.id },
      });
    } else if (hasSubagent) {
      attributedAgents.add(agent.id);
      entries.push({
        id: `subagent:${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "subagent" },
        target: { kind: "agent", agentId: agent.id },
      });
    } else if (bg?.main) {
      attributedAgents.add(agent.id);
      entries.push({
        id: `bg:${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "background" },
        target: { kind: "agent", agentId: agent.id },
      });
    }
  }

  const activeChannels = (input.channels ?? []).filter((channel) => !channel.archived);
  const channelById = new Map(activeChannels.map((channel) => [channel.id, channel] as const));
  const channelsWithEntries = new Set<string>();

  for (const channel of activeChannels) {
    const owners = runningOwnerIds(channel.workingAgentIds, channel.id, input.openChannel);
    for (const agentId of owners) {
      const agent = agentById.get(agentId);
      if (!agent) continue;
      attributedAgents.add(agentId);
      channelsWithEntries.add(channel.id);
      entries.push({
        id: `channel:${channel.id}:${agentId}`,
        agentId,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "channel", name: channel.name },
        target: { kind: "channel", channelId: channel.id },
      });
    }
  }

  const threadsByParent = new Map<string, number>();
  for (const thread of input.channelThreads ?? []) {
    if (thread.archived) continue;
    const parent = channelById.get(thread.parentChannelId);
    if (!parent) continue;
    if (thread.activeTasks > 0) {
      threadsByParent.set(parent.id, (threadsByParent.get(parent.id) ?? 0) + thread.activeTasks);
    }
    const owners = runningOwnerIds(thread.workingAgentIds, thread.id, input.openChannel);
    for (const agentId of owners) {
      const agent = agentById.get(agentId);
      if (!agent) continue;
      attributedAgents.add(agentId);
      channelsWithEntries.add(parent.id);
      const title = thread.title.trim();
      entries.push({
        id: `channel-thread:${thread.id}:${agentId}`,
        agentId,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: title
          ? { kind: "channel-thread", channelName: parent.name, title }
          : { kind: "channel", name: parent.name },
        target: { kind: "channel", channelId: thread.id },
      });
    }
  }

  for (const channel of activeChannels) {
    if (channelsWithEntries.has(channel.id)) continue;
    const count = channel.activeTasks + (threadsByParent.get(channel.id) ?? 0);
    if (count <= 0) continue;
    entries.push({
      id: `channel:${channel.id}`,
      agentId: null,
      agentName: channel.name,
      location: { kind: "channel-tasks", count },
      target: { kind: "channel", channelId: channel.id },
    });
  }

  if (input.workingAgentIds) {
    for (const agent of input.agents) {
      if (!input.workingAgentIds.has(agent.id) || attributedAgents.has(agent.id)) continue;
      entries.push({
        id: `working:${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        ...agentAvatarFields(agent),
        location: { kind: "direct" },
        target: { kind: "agent", agentId: agent.id },
      });
    }
  }

  return entries;
}

export function clampActivityIndex(current: number, count: number): number {
  if (count <= 0) return 0;
  return ((current % count) + count) % count;
}

export function nextActivityIndex(current: number, count: number): number {
  if (count <= 1) return 0;
  return (clampActivityIndex(current, count) + 1) % count;
}

function sameLocation(left: GlobalActivityLocation, right: GlobalActivityLocation): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "thread" && right.kind === "thread") return left.title === right.title;
  if (left.kind === "channel" && right.kind === "channel") return left.name === right.name;
  if (left.kind === "channel-thread" && right.kind === "channel-thread") {
    return left.channelName === right.channelName && left.title === right.title;
  }
  if (left.kind === "channel-tasks" && right.kind === "channel-tasks") return left.count === right.count;
  return true;
}

function sameTarget(left: GlobalActivityTarget, right: GlobalActivityTarget): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "agent" && right.kind === "agent") {
    return left.agentId === right.agentId && left.threadId === right.threadId;
  }
  if (left.kind === "channel" && right.kind === "channel") return left.channelId === right.channelId;
  return false;
}

function sameEntry(left: GlobalActivityEntry, right: GlobalActivityEntry): boolean {
  return (
    left.id === right.id &&
    left.agentId === right.agentId &&
    left.agentName === right.agentName &&
    left.avatarSeed === right.avatarSeed &&
    left.avatarHue === right.avatarHue &&
    left.avatarColor === right.avatarColor &&
    left.avatarUrl === right.avatarUrl &&
    sameLocation(left.location, right.location) &&
    sameTarget(left.target, right.target)
  );
}

export function keepEqualActivityEntries(
  previous: GlobalActivityEntry[] | undefined,
  next: GlobalActivityEntry[],
): GlobalActivityEntry[] {
  if (!previous || previous.length !== next.length) return next;
  for (let index = 0; index < next.length; index += 1) {
    const left = previous[index];
    const right = next[index];
    if (!left || !right || !sameEntry(left, right)) return next;
  }
  return previous;
}

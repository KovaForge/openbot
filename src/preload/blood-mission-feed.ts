import type { BloodMissionState, BloodWorkStatus } from "@openbot/contracts/blood-chat";
import type {
  AccountUsage,
  AccountUsageLimit,
  AgentRuntimeSnapshot,
  ChannelPage,
  ScopedAgentEvent,
} from "@openbot/contracts/ipc";
import { AGENTS_SYNC_COLLECTION, CHANNELS_SYNC_COLLECTION } from "@openbot/contracts/team-protocol/sync-collections";
import {
  assignmentKey,
  type MissionAgent,
  type MissionAttention,
  type MissionChannel,
  projectMissionState,
} from "./blood-mission-state";

export interface MissionBridge {
  readAgents: () => Promise<MissionAgent[]>;
  readChannels: () => Promise<MissionChannel[]>;
  readChannel: (id: string) => Promise<ChannelPage>;
  readRuntime: () => Promise<AgentRuntimeSnapshot | null>;
  readUsage: () => Promise<AccountUsage>;
  onEvent: (listener: (event: ScopedAgentEvent) => void) => () => void;
  onRosterChange: (listener: (serverId: string, name: string) => void) => () => void;
}

interface DirectTurn {
  turnId: string;
  status: BloodWorkStatus;
  streaming: boolean;
}

export function subscribeMissionState(
  bridge: MissionBridge,
  serverId: string,
  chatAgentId: string,
  listener: (state: BloodMissionState) => void,
): () => void {
  let stopped = false;
  let pendingPublish = false;
  let lastState = "";
  let agents: MissionAgent[] = [];
  let channels: MissionChannel[] = [];
  let runtime: AgentRuntimeSnapshot | null = null;
  let runtimePushed = false;
  let readingRuntime = true;
  let rosterVersion = 0;
  let usageVersion = 0;
  let channelsDirty = false;
  let channelsRunning = false;
  const dirtyPages = new Set<string>();
  const changedUsage = new Set<string>();
  const pages = new Map<string, ChannelPage>();
  const usage = new Map<string, AccountUsageLimit>();
  const attention = new Map<string, MissionAttention>();
  const resolvedDuringRead = new Set<string>();
  const directTurns = new Map<string, DirectTurn>();
  // A turn that was running when the window opened has no known start, so only a later
  // change into "working" gets one.
  const starts = new Map<string, number>();
  let seen = new Set<string>();
  let settled = false;

  function publish(): void {
    if (pendingPublish || stopped) return;
    pendingPublish = true;
    queueMicrotask(() => {
      pendingPublish = false;
      if (stopped) return;
      const state = stamp({
        agents,
        channels,
        runtime,
        pages,
        usage: usage.values(),
        attention: attention.values(),
        directTurns,
        starts,
      });
      const serialized = JSON.stringify(state);
      if (serialized === lastState) return;
      lastState = serialized;
      listener(state);
    });
  }

  function stamp(input: Parameters<typeof projectMissionState>[0]): BloodMissionState {
    const state = projectMissionState(input);
    const working = new Set<string>();
    for (const agent of state.agents) {
      if (agent.direct.status === "working") working.add(assignmentKey(null, agent.id));
    }
    for (const channel of state.channels) {
      for (const row of channel.agents) {
        if (row.status === "working") working.add(assignmentKey(channel.id, row.id));
      }
    }
    let added = false;
    for (const key of working) {
      if (!settled || seen.has(key)) continue;
      starts.set(key, Date.now());
      added = true;
    }
    for (const key of starts.keys()) if (!working.has(key)) starts.delete(key);
    seen = working;
    return added ? projectMissionState(input) : state;
  }

  function putAttention(
    kind: MissionAttention["kind"],
    input: { agentId: string; threadId: string; requestId: string | number },
  ): void {
    const key = requestKey(kind, input.agentId, input.requestId);
    resolvedDuringRead.delete(key);
    attention.set(key, {
      kind,
      agentId: input.agentId,
      threadId: input.threadId,
    });
  }

  function resolveAttention(kind: MissionAttention["kind"], agentId: string, requestId: string | number): void {
    const key = requestKey(kind, agentId, requestId);
    attention.delete(key);
    if (readingRuntime) resolvedDuringRead.add(key);
  }

  function setRuntime(snapshot: AgentRuntimeSnapshot): void {
    runtime = snapshot;
    attention.clear();
    for (const item of snapshot.pendingApprovals) putAttention("approval", item);
    for (const item of snapshot.pendingPrompts) {
      if (!item.teammateAsked) putAttention("question", item);
    }
    for (const item of snapshot.pendingBrowserTakeovers) putAttention("takeover", item);
  }

  function setAgents(next: MissionAgent[]): void {
    const threads = new Map(next.map((agent) => [agent.id, agent.threadId]));
    for (const old of agents) {
      if (threads.get(old.id) !== old.threadId) directTurns.delete(old.id);
    }
    agents = next;
  }

  function loadAgents(): void {
    const version = ++rosterVersion;
    void bridge
      .readAgents()
      .then((next) => {
        if (stopped || rosterVersion !== version) return;
        setAgents(next);
        publish();
      })
      .catch(() => undefined);
  }

  function refreshChannels(id?: string): void {
    if (id) dirtyPages.add(id);
    channelsDirty = true;
    if (channelsRunning) return;
    channelsRunning = true;
    queueMicrotask(() => void loadChannels());
  }

  async function loadChannels(): Promise<void> {
    try {
      while (channelsDirty && !stopped) {
        channelsDirty = false;
        const changed = new Set(dirtyPages);
        dirtyPages.clear();
        const next = await bridge.readChannels().catch(() => null);
        if (stopped || next === null) continue;
        const visible = new Set(next.map((channel) => channel.id));
        for (const id of pages.keys()) {
          if (!visible.has(id)) pages.delete(id);
        }
        channels = next;
        publish();
        for (const channel of next) {
          if (stopped) break;
          // Each channel is read once, so a blocked task in a quiet channel shows from the start.
          if (!changed.has(channel.id) && pages.has(channel.id)) continue;
          const page = await bridge.readChannel(channel.id).catch(() => null);
          if (stopped || dirtyPages.has(channel.id)) continue;
          if (page?.channel.id === channel.id) pages.set(channel.id, page);
          else pages.delete(channel.id);
          publish();
        }
        settleSoon();
      }
    } finally {
      channelsRunning = false;
    }
  }

  function settleSoon(): void {
    if (settled || readingRuntime) return;
    // After the queued publication, so the first complete state is the baseline.
    queueMicrotask(() => {
      settled = true;
    });
  }

  function setDirectTurn(agentId: string, turn: DirectTurn): void {
    const before = directTurns.get(agentId);
    if (before?.turnId === turn.turnId && before.status === turn.status && before.streaming === turn.streaming) return;
    directTurns.set(agentId, turn);
    publish();
  }

  const unlisten = bridge.onEvent(({ serverId: eventServer, event }) => {
    if (eventServer !== serverId || stopped) return;
    switch (event.type) {
      case "runtime-snapshot":
        runtimePushed = true;
        setRuntime(event.snapshot);
        break;
      case "agents-changed":
        rosterVersion++;
        setAgents(event.agents);
        break;
      case "channels-changed":
        refreshChannels(event.channelId);
        return;
      case "usage-changed":
        if (event.usage.limits.length === 0) {
          usageVersion++;
          usage.clear();
          changedUsage.clear();
        }
        for (const item of event.usage.limits) {
          const key = usageKey(item);
          changedUsage.add(key);
          usage.set(key, item);
        }
        break;
      case "approval":
        putAttention("approval", event.approval);
        break;
      case "prompt":
        if (!event.teammateAsked) putAttention("question", event);
        break;
      case "browser-takeover-requested":
        putAttention("takeover", event.request);
        break;
      case "agent-input-resolved":
        resolveAttention(event.kind === "prompt" ? "question" : "approval", event.agentId, event.requestId);
        break;
      case "browser-takeover-resolved":
        resolveAttention("takeover", event.agentId, event.requestId);
        break;
      case "turn-started":
      case "turn-completed":
      case "conversation-delta": {
        const agent = agents.find((item) => item.id === event.agentId);
        if (agent?.threadId !== event.threadId) return;
        const current = directTurns.get(event.agentId);
        if (event.type === "conversation-delta") {
          if (
            event.agentId === chatAgentId &&
            event.itemType !== "commentary" &&
            (current?.turnId !== event.turnId || current.status === "working")
          ) {
            setDirectTurn(event.agentId, { turnId: event.turnId, status: "working", streaming: true });
          }
        } else if (event.type === "turn-started") {
          setDirectTurn(event.agentId, { turnId: event.turnId, status: "working", streaming: false });
        } else if (!current || current.turnId === event.turnId) {
          const status = event.continues
            ? "working"
            : event.status === "completed"
              ? "done"
              : event.status === "failed" || event.endReason === "usage_limit" || event.endReason === "sign_in"
                ? "blocked"
                : "idle";
          setDirectTurn(event.agentId, { turnId: event.turnId, status, streaming: false });
        }
        return;
      }
      default:
        return;
    }
    publish();
  });
  const unsync = bridge.onRosterChange((eventServer, name) => {
    if (eventServer !== serverId || stopped) return;
    if (name === AGENTS_SYNC_COLLECTION.name) loadAgents();
    if (name === CHANNELS_SYNC_COLLECTION.name) refreshChannels();
  });

  loadAgents();
  refreshChannels();
  void bridge
    .readRuntime()
    .then((initial) => {
      if (!stopped && !runtimePushed && initial) {
        const pending = [...attention.entries()];
        const resolved = [...resolvedDuringRead];
        setRuntime(initial);
        for (const [key, value] of pending) attention.set(key, value);
        for (const key of resolved) attention.delete(key);
        publish();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      readingRuntime = false;
      resolvedDuringRead.clear();
      if (!channelsRunning) settleSoon();
    });
  const initialUsageVersion = usageVersion;
  void bridge
    .readUsage()
    .then((initial) => {
      if (stopped || initialUsageVersion !== usageVersion) return;
      for (const item of initial.limits) {
        if (!changedUsage.has(usageKey(item))) usage.set(usageKey(item), item);
      }
      publish();
    })
    .catch(() => undefined);
  publish();

  return () => {
    stopped = true;
    unlisten();
    unsync();
  };
}

function requestKey(kind: MissionAttention["kind"], agentId: string, requestId: string | number): string {
  return JSON.stringify([kind, agentId, requestId]);
}

function usageKey(item: AccountUsageLimit): string {
  return JSON.stringify([item.id, item.accountId]);
}

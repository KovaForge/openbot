import type { ChannelSideThread, ChannelSummary, QueueSnapshot } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { SidebarActivityStatus } from "@openbot/ui/features/sidebar/SidebarActivityStatus";
import {
  computeGlobalAgentActivity,
  type GlobalActivityEntry,
  keepEqualActivityEntries,
} from "@openbot/ui/features/sidebar/sidebar-activity-status";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const AGENTS: Pick<AgentProfile, "id" | "name" | "avatarSeed" | "avatarHue" | "avatarColor" | "avatarUrl">[] = [
  {
    id: "agent-vladislava",
    name: "Vladislava",
    avatarSeed: "vladislava",
    avatarHue: null,
    avatarColor: null,
    avatarUrl: null,
  },
  { id: "agent-mikhail", name: "Mikhail", avatarSeed: "mikhail", avatarHue: null, avatarColor: null, avatarUrl: null },
  { id: "agent-declan", name: "Declan", avatarSeed: "declan", avatarHue: null, avatarColor: null, avatarUrl: null },
];

function makeChannel(overrides: Partial<ChannelSummary> & { id: string; name: string }): ChannelSummary {
  return {
    title: "",
    instructions: "",
    members: [{ agentId: "agent-mikhail" }, { agentId: "agent-declan" }],
    leadAgentId: "agent-vladislava",
    archived: false,
    revision: 1,
    createdAt: "2026-12-29T00:00:00.000Z",
    unreadCount: 0,
    activeTasks: 0,
    lastMessage: null,
    ...overrides,
  };
}

function makeChannelThread(
  overrides: Partial<ChannelSideThread> & { id: string; parentChannelId: string; title: string },
): ChannelSideThread {
  return {
    archived: false,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    unreadCount: 0,
    activeTasks: 0,
    openTasks: 0,
    lastMessage: null,
    threads: [],
    ...overrides,
  };
}

function makeQueue(agentId: string, status: "queued" | "starting" | "running" | "failed"): QueueSnapshot {
  return {
    agentId,
    hold: null,
    deliveries: [
      {
        id: `del-${agentId}`,
        recipientAgentId: agentId,
        messageId: `msg-${agentId}`,
        turnId: "turn-q",
        status,
        createdAt: "2026-12-29T00:00:00.000Z",
        text: "Work",
        attachments: [],
        replyToMessageId: null,
        position: 0,
        sender: { kind: "user" },
        error: null,
      },
    ],
  };
}

function mockReducedMotion(matches: boolean): () => void {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: (_event: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_event: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: vi.fn(),
  }));
  return () => {
    window.matchMedia = original;
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("computeGlobalAgentActivity", () => {
  it("returns an empty list when all agents and channels are idle", () => {
    const entries = computeGlobalAgentActivity({
      agents: AGENTS,
      activeTurns: { "agent-vladislava": null },
      subagentTurns: {},
      backgroundWork: {},
      queues: {},
      workingAgentIds: new Set(),
      runningTasks: {},
      channels: [makeChannel({ id: "ch-1", name: "OpenBot Dev", activeTasks: 0 })],
      channelThreads: [],
    });

    expect(entries).toEqual([]);
  });

  it("derives active direct turns, subagent turns, background tasks, running side threads, and channel tasks", () => {
    const entries = computeGlobalAgentActivity({
      agents: AGENTS,
      activeTurns: { "agent-vladislava": "turn-1" },
      subagentTurns: { "agent-mikhail": "sub-1" },
      backgroundWork: { "agent-declan": 1000, "agent-mikhail/task-bg": 2000 },
      queues: {},
      workingAgentIds: new Set(["agent-vladislava", "agent-mikhail", "agent-declan"]),
      runningTasks: {
        "agent-vladislava": [{ id: "task-1", title: "Release audit" }],
      },
      channels: [
        makeChannel({
          id: "ch-openbot",
          name: "OpenBot Dev",
          activeTasks: 1,
          workingAgentIds: ["agent-mikhail"],
        }),
        makeChannel({
          id: "ch-sharex",
          name: "ShareX-GPUI",
          activeTasks: 1,
          workingAgentIds: ["agent-declan"],
        }),
      ],
      channelThreads: [
        makeChannelThread({
          id: "ch-thread-1",
          parentChannelId: "ch-openbot",
          title: "Perf pass",
          activeTasks: 1,
          workingAgentIds: ["agent-vladislava"],
        }),
      ],
    });

    expect(
      entries.map((entry) => ({
        id: entry.id,
        agent: entry.agentName,
        location: entry.location,
        target: entry.target,
      })),
    ).toEqual([
      {
        id: "task:agent-vladislava:task-1",
        agent: "Vladislava",
        location: { kind: "thread", title: "Release audit" },
        target: { kind: "agent", agentId: "agent-vladislava", threadId: "task-1" },
      },
      {
        id: "agent:agent-vladislava",
        agent: "Vladislava",
        location: { kind: "direct" },
        target: { kind: "agent", agentId: "agent-vladislava" },
      },
      {
        id: "bg:agent-mikhail:task-bg",
        agent: "Mikhail",
        location: { kind: "background" },
        target: { kind: "agent", agentId: "agent-mikhail", threadId: "task-bg" },
      },
      {
        id: "subagent:agent-mikhail",
        agent: "Mikhail",
        location: { kind: "subagent" },
        target: { kind: "agent", agentId: "agent-mikhail" },
      },
      {
        id: "bg:agent-declan",
        agent: "Declan",
        location: { kind: "background" },
        target: { kind: "agent", agentId: "agent-declan" },
      },
      {
        id: "channel:ch-openbot:agent-mikhail",
        agent: "Mikhail",
        location: { kind: "channel", name: "OpenBot Dev" },
        target: { kind: "channel", channelId: "ch-openbot" },
      },
      {
        id: "channel:ch-sharex:agent-declan",
        agent: "Declan",
        location: { kind: "channel", name: "ShareX-GPUI" },
        target: { kind: "channel", channelId: "ch-sharex" },
      },
      {
        id: "channel-thread:ch-thread-1:agent-vladislava",
        agent: "Vladislava",
        location: { kind: "channel-thread", channelName: "OpenBot Dev", title: "Perf pass" },
        target: { kind: "channel", channelId: "ch-thread-1" },
      },
    ]);
  });

  it("falls back cleanly for older hosts without channel workingAgentIds and preserves equality", () => {
    const first = computeGlobalAgentActivity({
      agents: AGENTS,
      activeTurns: {},
      queues: { "agent-vladislava": makeQueue("agent-vladislava", "running") },
      workingAgentIds: new Set(["agent-declan"]),
      channels: [
        makeChannel({ id: "ch-open", name: "OpenBot Dev", activeTasks: 1 }),
        makeChannel({ id: "ch-bg", name: "ShareX-GPUI", activeTasks: 2 }),
      ],
      openChannel: {
        channelId: "ch-open",
        tasks: [{ ownerAgentId: "agent-mikhail", state: "running" }],
      },
    });

    expect(first.map((entry) => ({ agent: entry.agentName, location: entry.location }))).toEqual([
      { agent: "Vladislava", location: { kind: "direct" } },
      { agent: "Mikhail", location: { kind: "channel", name: "OpenBot Dev" } },
      { agent: "ShareX-GPUI", location: { kind: "channel-tasks", count: 2 } },
      { agent: "Declan", location: { kind: "direct" } },
    ]);

    const second = computeGlobalAgentActivity({
      agents: AGENTS,
      activeTurns: {},
      queues: { "agent-vladislava": makeQueue("agent-vladislava", "running") },
      workingAgentIds: new Set(["agent-declan"]),
      channels: [
        makeChannel({ id: "ch-open", name: "OpenBot Dev", activeTasks: 1 }),
        makeChannel({ id: "ch-bg", name: "ShareX-GPUI", activeTasks: 2 }),
      ],
      openChannel: {
        channelId: "ch-open",
        tasks: [{ ownerAgentId: "agent-mikhail", state: "running" }],
      },
    });

    expect(keepEqualActivityEntries(first, second)).toBe(first);
  });
});

const SAMPLE_ENTRIES: GlobalActivityEntry[] = [
  {
    id: "channel:ch-openbot:agent-mikhail",
    agentId: "agent-mikhail",
    agentName: "Mikhail",
    avatarSeed: "mikhail",
    location: { kind: "channel", name: "OpenBot Dev" },
    target: { kind: "channel", channelId: "ch-openbot" },
  },
  {
    id: "channel:ch-sharex:agent-declan",
    agentId: "agent-declan",
    agentName: "Declan",
    avatarSeed: "declan",
    location: { kind: "channel", name: "ShareX-GPUI" },
    target: { kind: "channel", channelId: "ch-sharex" },
  },
  {
    id: "agent:agent-vladislava",
    agentId: "agent-vladislava",
    agentName: "Vladislava",
    avatarSeed: "vladislava",
    location: { kind: "direct" },
    target: { kind: "agent", agentId: "agent-vladislava" },
  },
];

describe("SidebarActivityStatus", () => {
  it("shows All caught up when idle and displays a single active agent with no rotation timer", () => {
    vi.useFakeTimers();
    const restoreMotion = mockReducedMotion(false);
    const intervalSpy = vi.spyOn(window, "setInterval");
    const [entries, setEntries] = createSignal<GlobalActivityEntry[]>([]);

    render(() => <SidebarActivityStatus entries={entries()} compact={false} />);

    expect(screen.getByRole("status", { name: "All caught up" })).toHaveTextContent("All caught up");
    expect(intervalSpy).not.toHaveBeenCalled();

    setEntries(SAMPLE_ENTRIES.slice(0, 1));
    flush();
    const trigger = screen.getByRole("button", { name: "Show working agents: Mikhail · OpenBot Dev" });
    expect(trigger).toHaveTextContent("Mikhail");
    expect(trigger).toHaveTextContent("OpenBot Dev");
    expect(trigger).not.toHaveTextContent("1/1");
    expect(intervalSpy).not.toHaveBeenCalled();

    setEntries([]);
    flush();
    expect(screen.getByRole("status", { name: "All caught up" })).toHaveTextContent("All caught up");
    restoreMotion();
  });

  it("rotates across multiple active agents, pauses on hover or open popover, and resets to All caught up on idle", async () => {
    vi.useFakeTimers();
    const restoreMotion = mockReducedMotion(false);
    const clearSpy = vi.spyOn(window, "clearInterval");
    const onSelect = vi.fn();
    const [entries, setEntries] = createSignal<GlobalActivityEntry[]>(SAMPLE_ENTRIES);

    render(() => <SidebarActivityStatus entries={entries()} compact={false} onSelect={onSelect} />);

    const trigger = () => screen.getByRole("button", { name: /^Show working agents:/ });
    expect(trigger()).toHaveTextContent("Mikhail");
    expect(trigger()).toHaveTextContent("OpenBot Dev");
    expect(trigger()).toHaveTextContent("1/3");

    vi.advanceTimersByTime(3800);
    flush();
    expect(trigger()).toHaveTextContent("Declan");
    expect(trigger()).toHaveTextContent("ShareX-GPUI");
    expect(trigger()).toHaveTextContent("2/3");

    vi.advanceTimersByTime(3800);
    flush();
    expect(trigger()).toHaveTextContent("Vladislava");
    expect(trigger()).toHaveTextContent("Direct chat");
    expect(trigger()).toHaveTextContent("3/3");

    vi.advanceTimersByTime(3800);
    flush();
    expect(trigger()).toHaveTextContent("Mikhail");
    expect(trigger()).toHaveTextContent("1/3");

    fireEvent.pointerEnter(trigger());
    flush();
    vi.advanceTimersByTime(7600);
    flush();
    expect(trigger()).toHaveTextContent("Mikhail");
    expect(trigger()).toHaveTextContent("1/3");

    fireEvent.pointerLeave(trigger());
    flush();
    vi.advanceTimersByTime(3800);
    flush();
    expect(trigger()).toHaveTextContent("Declan");
    expect(trigger()).toHaveTextContent("2/3");

    fireEvent.click(trigger());
    flush();
    vi.advanceTimersByTime(7600);
    flush();
    expect(trigger()).toHaveTextContent("Declan");

    const jumpRow = await screen.findByRole("button", { name: "Open Vladislava in Direct chat" });
    fireEvent.click(jumpRow);
    flush();
    expect(onSelect).toHaveBeenCalledWith(SAMPLE_ENTRIES[2]);

    const clearsBeforeIdle = clearSpy.mock.calls.length;
    setEntries([]);
    flush();
    await waitFor(() => {
      expect(screen.getByRole("status", { name: "All caught up" })).toHaveTextContent("All caught up");
    });
    expect(clearSpy.mock.calls.length).toBeGreaterThan(clearsBeforeIdle);
    restoreMotion();
  });

  it("resumes CCTV rotation after hovering across an active -> idle -> multi-agent active transition", () => {
    vi.useFakeTimers();
    const restoreMotion = mockReducedMotion(false);
    const [entries, setEntries] = createSignal<GlobalActivityEntry[]>(SAMPLE_ENTRIES.slice(0, 2));

    render(() => <SidebarActivityStatus entries={entries()} compact={false} />);

    const trigger = () => screen.getByRole("button", { name: /^Show working agents:/ });
    fireEvent.pointerEnter(trigger());
    flush();

    setEntries([]);
    flush();
    expect(screen.getByRole("status", { name: "All caught up" })).toHaveTextContent("All caught up");

    setEntries(SAMPLE_ENTRIES);
    flush();
    expect(trigger()).toHaveTextContent("Mikhail");
    expect(trigger()).toHaveTextContent("1/3");

    vi.advanceTimersByTime(3800);
    flush();
    expect(trigger()).toHaveTextContent("Declan");
    expect(trigger()).toHaveTextContent("2/3");
    restoreMotion();
  });

  it("stops rotation under prefers-reduced-motion", () => {
    vi.useFakeTimers();
    const restoreMotion = mockReducedMotion(true);
    const intervalSpy = vi.spyOn(window, "setInterval");

    render(() => <SidebarActivityStatus entries={SAMPLE_ENTRIES} compact={false} />);

    const trigger = screen.getByRole("button", { name: /Mikhail · OpenBot Dev/ });
    expect(trigger).toHaveTextContent("1/3");
    expect(intervalSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(7600);
    flush();
    expect(trigger).toHaveTextContent("Mikhail");
    expect(trigger).toHaveTextContent("1/3");
    restoreMotion();
  });

  it("skips rotation timers in compact rail mode and opens jump list cleanly", async () => {
    vi.useFakeTimers();
    const restoreMotion = mockReducedMotion(false);
    const intervalSpy = vi.spyOn(window, "setInterval");
    const onSelect = vi.fn();

    render(() => <SidebarActivityStatus entries={SAMPLE_ENTRIES} compact onSelect={onSelect} />);

    const trigger = screen.getByRole("button", { name: /Mikhail · OpenBot Dev/ });
    expect(trigger).toHaveTextContent("3");
    expect(intervalSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(7600);
    expect(trigger).toHaveAttribute("aria-label", expect.stringContaining("Mikhail · OpenBot Dev"));

    fireEvent.click(trigger);
    const row = await screen.findByRole("button", { name: "Open Declan in ShareX-GPUI" });
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(SAMPLE_ENTRIES[1]);
    restoreMotion();
  });
});

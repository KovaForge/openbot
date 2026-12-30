import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAccessLevel } from "@openbot/contracts/ipc";
import type { ClientComputerInfo } from "@openbot/contracts/team-protocol/client-computer-v1";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHANNEL_COMPUTER_HANDOFF_FILE,
  ChannelComputerHandoff,
  type ChannelComputerHandoffRequest,
  COMPUTER_HANDOFF_WAIT_MS,
  createChannelComputerHandoffFileStore,
  expiredChannelNote,
  expiredComputerNote,
  HANDOFF_FAILED_NOTE,
  offlineComputerNote,
} from "./channel-computer-handoff";
import type { ClientComputer } from "./client-computer-tools";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "openbot-handoff-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

interface FakeComputer {
  hub: ClientComputer;
  setOnline(memberId: string, online: boolean): void;
  emitOnline(memberId: string): void;
}

function makeFakeComputer(): FakeComputer {
  const online = new Set<string>();
  const listeners = new Set<(memberId: string) => void>();
  const info = (memberId: string): ClientComputerInfo => ({
    id: `machine-${memberId}`,
    name: `${memberId}-laptop`,
    platform: "linux",
    home: `/home/${memberId}`,
    shell: "/bin/bash",
    access: "ask",
    computerUse: true,
  });
  const hub: ClientComputer = {
    computers: (memberId) => (online.has(memberId) ? [info(memberId)] : []),
    lostComputers: () => [],
    hadComputerUse: () => false,
    waitForComputerUse: () => Effect.void,
    call: () => Effect.die(new Error("unused")),
    onComputerOnline: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    hub,
    setOnline(memberId, isOnline) {
      if (isOnline) online.add(memberId);
      else online.delete(memberId);
      if (isOnline) for (const listener of listeners) listener(memberId);
    },
    emitOnline(memberId) {
      for (const listener of listeners) listener(memberId);
    },
  };
}

interface Harness {
  handoff: ChannelComputerHandoff;
  started: Array<{ agentId: string; taskId: string; threadId: string; text: string; senderId: string }>;
  offlineNotes: Array<{ agentId: string; taskId: string; threadId: string; text: string }>;
  expiredNotes: Array<{ agentId: string; taskId: string; threadId: string; text: string }>;
  channelNotes: Array<{ operationId: string; channelId: string; agentId: string; text: string }>;
  setClock(ms: number): void;
  advance(ms: number): void;
  setLevel(memberId: string, agentId: string, level: AgentAccessLevel): void;
  computer: FakeComputer;
}

function makeHarness(options: {
  filePath: string;
  initialNow: number;
  computer?: FakeComputer;
  levels?: Map<string, AgentAccessLevel>;
  sharedState?: {
    nextPrivate: number;
    started: Harness["started"];
    offlineNotes: Harness["offlineNotes"];
    expiredNotes: Harness["expiredNotes"];
    channelNotes: Harness["channelNotes"];
  };
}): Harness {
  let now = options.initialNow;
  const computer = options.computer ?? makeFakeComputer();
  const levels = options.levels ?? new Map<string, AgentAccessLevel>();
  const shared = options.sharedState ?? {
    nextPrivate: 0,
    started: [],
    offlineNotes: [],
    expiredNotes: [],
    channelNotes: [],
  };
  const handoff = new ChannelComputerHandoff({
    clientComputer: computer.hub,
    serverId: () => "server-1",
    personAgentLevel: (memberId, agentId) => levels.get(`${memberId}:${agentId}`) ?? "none",
    createPrivateThread: () => {
      shared.nextPrivate += 1;
      return { taskId: `task-${shared.nextPrivate}`, threadId: `thread-${shared.nextPrivate}` };
    },
    startPrivateTurn: ({ agentId, taskId, threadId, text, senderMember }) =>
      Effect.sync(() => {
        shared.started.push({ agentId, taskId, threadId, text, senderId: senderMember.id });
      }),
    postOfflineNote: (note) => {
      shared.offlineNotes.push(note);
    },
    postExpiredNote: (note) => {
      shared.expiredNotes.push(note);
    },
    postChannelNote: (note) =>
      Effect.sync(() => {
        shared.channelNotes.push(note);
      }),
    fork: (work) => {
      Effect.runFork(work);
    },
    store: createChannelComputerHandoffFileStore(options.filePath),
    now: () => now,
  });
  return {
    handoff,
    started: shared.started,
    offlineNotes: shared.offlineNotes,
    expiredNotes: shared.expiredNotes,
    channelNotes: shared.channelNotes,
    setClock: (ms) => {
      now = ms;
    },
    advance: (ms) => {
      now += ms;
    },
    setLevel: (memberId, agentId, level) => {
      levels.set(`${memberId}:${agentId}`, level);
    },
    computer,
  };
}

function makeRequest(channelTaskId: string, text: string, memberId = "member-lionel"): ChannelComputerHandoffRequest {
  return {
    channelId: "channel-games",
    channelTaskId,
    memberId,
    senderMember: { id: memberId, name: "Lionel" },
    text,
  };
}

describe("ChannelComputerHandoff persistence", () => {
  it("waits 7 days and corrects the offline note text", () => {
    expect(COMPUTER_HANDOFF_WAIT_MS).toBe(7 * 24 * 60 * 60_000);
    const note = offlineComputerNote();
    expect(note).toContain("7 days");
    expect(note).not.toContain("30 minutes");
  });

  it("survives a restart and starts once when the computer comes back", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const sharedState = { nextPrivate: 0, started: [], offlineNotes: [], expiredNotes: [], channelNotes: [] };

    const first = makeHarness({ filePath, initialNow: startTime, levels, sharedState });
    await Effect.runPromise(first.handoff.restore());
    expect(first.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-1", "Build my game"))).toBe(
      "moved",
    );
    await Effect.runPromise(first.handoff.flush());
    first.handoff.dispose();

    const second = makeHarness({ filePath, initialNow: startTime + 60_000, levels, sharedState });
    await Effect.runPromise(second.handoff.restore());
    expect(second.handoff.waitingCount()).toBe(1);
    expect(second.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-1", "Build my game"))).toBe(
      "already-moved",
    );

    second.computer.setOnline("member-lionel", true);
    second.computer.emitOnline("member-lionel");
    await Effect.runPromise(second.handoff.flush());
    expect(second.started).toHaveLength(1);
    expect(second.started[0]?.text).toBe("Build my game");
    expect(second.started[0]?.senderId).toBe("member-lionel");
    expect(second.handoff.waitingCount()).toBe(0);
    second.handoff.dispose();

    const third = makeHarness({ filePath, initialNow: startTime + 120_000, levels, sharedState });
    await Effect.runPromise(third.handoff.restore());
    third.computer.setOnline("member-lionel", true);
    await Effect.runPromise(third.handoff.flush());
    expect(third.started).toHaveLength(1);
    expect(third.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-1", "Build my game"))).toBe(
      "already-moved",
    );
    third.handoff.finish("thread-1", "completed");
    await Effect.runPromise(third.handoff.flush());
    third.handoff.dispose();

    const fourth = makeHarness({ filePath, initialNow: startTime + 180_000, levels, sharedState });
    await Effect.runPromise(fourth.handoff.restore());
    expect(fourth.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-1", "Build my game"))).toBe(
      "already-moved",
    );
    expect(fourth.started).toHaveLength(1);
    fourth.handoff.dispose();
  });

  it("runs multiple waiting requests one after another in the order sent across a restart", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const sharedState = { nextPrivate: 0, started: [], offlineNotes: [], expiredNotes: [], channelNotes: [] };

    const first = makeHarness({ filePath, initialNow: startTime, levels, sharedState });
    await Effect.runPromise(first.handoff.restore());
    first.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-a", "First request"));
    first.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-b", "Second request"));
    first.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-c", "Third request"));
    await Effect.runPromise(first.handoff.flush());
    first.handoff.dispose();

    const second = makeHarness({ filePath, initialNow: startTime + 5_000, levels, sharedState });
    await Effect.runPromise(second.handoff.restore());
    expect(second.handoff.waitingCount()).toBe(3);

    second.computer.setOnline("member-lionel", true);
    await Effect.runPromise(second.handoff.flush());
    expect(second.started.map((item) => item.text)).toEqual(["First request"]);

    second.computer.emitOnline("member-lionel");
    expect(second.started.map((item) => item.text)).toEqual(["First request"]);

    second.handoff.finish("thread-1", "completed");
    await Effect.runPromise(second.handoff.flush());
    expect(second.started.map((item) => item.text)).toEqual(["First request", "Second request"]);

    second.computer.setOnline("member-lionel", false);
    second.handoff.finish("thread-2", "completed");
    await Effect.runPromise(second.handoff.flush());
    expect(second.started.map((item) => item.text)).toEqual(["First request", "Second request"]);
    expect(second.handoff.waitingCount()).toBe(1);

    second.computer.setOnline("member-lionel", true);
    await Effect.runPromise(second.handoff.flush());
    expect(second.started.map((item) => item.text)).toEqual(["First request", "Second request", "Third request"]);
    expect(second.handoff.waitingCount()).toBe(0);
    second.handoff.dispose();
  });

  it("expires waiting requests after 7 days across a restart and notifies both private thread and channel", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const sharedState = { nextPrivate: 0, started: [], offlineNotes: [], expiredNotes: [], channelNotes: [] };

    const first = makeHarness({ filePath, initialNow: startTime, levels, sharedState });
    await Effect.runPromise(first.handoff.restore());
    first.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-exp", "Build later"));
    await Effect.runPromise(first.handoff.flush());
    first.handoff.dispose();

    const second = makeHarness({
      filePath,
      initialNow: startTime + COMPUTER_HANDOFF_WAIT_MS + 1,
      levels,
      sharedState,
    });
    await Effect.runPromise(second.handoff.restore());
    await Effect.runPromise(second.handoff.flush());
    second.computer.setOnline("member-lionel", true);

    expect(second.started).toHaveLength(0);
    expect(second.handoff.waitingCount()).toBe(0);
    expect(second.expiredNotes).toHaveLength(1);
    expect(second.expiredNotes[0]?.text).toBe(expiredComputerNote());
    const doneNotes = second.channelNotes.filter((note) => note.operationId === "computer-handoff-done:ct-exp");
    expect(doneNotes).toHaveLength(1);
    expect(doneNotes[0]?.text).toBe(expiredChannelNote());
    second.handoff.dispose();
  });

  it("refuses to start a persisted request if chat access was removed while waiting", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([
      ["member-lionel:agent-a", "chat"],
      ["member-lionel:agent-b", "chat"],
    ]);
    const sharedState = { nextPrivate: 0, started: [], offlineNotes: [], expiredNotes: [], channelNotes: [] };

    const first = makeHarness({ filePath, initialNow: startTime, levels, sharedState });
    await Effect.runPromise(first.handoff.restore());
    first.handoff.tryHandoff("agent-a", ["member-lionel"], makeRequest("ct-revoked", "Revoked request"));
    first.handoff.tryHandoff("agent-b", ["member-lionel"], makeRequest("ct-allowed", "Allowed request"));
    await Effect.runPromise(first.handoff.flush());
    first.handoff.dispose();

    levels.set("member-lionel:agent-a", "view");
    const second = makeHarness({ filePath, initialNow: startTime + 10_000, levels, sharedState });
    await Effect.runPromise(second.handoff.restore());
    second.computer.setOnline("member-lionel", true);
    await Effect.runPromise(second.handoff.flush());

    expect(second.started.map((item) => item.text)).toEqual(["Allowed request"]);
    const revokedNote = second.channelNotes.find((note) => note.operationId === "computer-handoff-done:ct-revoked");
    expect(revokedNote?.text).toBe(HANDOFF_FAILED_NOTE);
    second.handoff.dispose();
  });

  it("handles computer coming online before restore completes and drops tampered senderMember records", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const computer = makeFakeComputer();

    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            channelId: "channel-games",
            channelTaskId: "ct-spoof",
            agentId: "agent-game",
            memberId: "member-lionel",
            taskId: "task-spoof",
            threadId: "thread-spoof",
            status: "waiting",
            createdAt: startTime,
            expiresAt: startTime + 60_000,
            order: 1,
            text: "spoofed",
            senderMember: { id: "member-other", name: "Other" },
          },
          {
            channelId: "channel-games",
            channelTaskId: "ct-real",
            agentId: "agent-game",
            memberId: "member-lionel",
            taskId: "task-real",
            threadId: "thread-real",
            status: "waiting",
            createdAt: startTime,
            expiresAt: startTime + 60_000,
            order: 2,
            text: "real",
            senderMember: { id: "member-lionel", name: "Lionel" },
          },
        ],
        completedKeys: [],
      }),
    );

    const harness = makeHarness({ filePath, initialNow: startTime + 1_000, computer, levels });
    computer.setOnline("member-lionel", true);
    await Effect.runPromise(harness.handoff.restore());
    await Effect.runPromise(harness.handoff.flush());

    expect(harness.started.map((item) => item.text)).toEqual(["real"]);
    expect(harness.started[0]?.senderId).toBe("member-lionel");
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      entries: [{ status: "started", text: "" }],
    });
    harness.handoff.dispose();
  });

  it("serializes immediate online handoffs FIFO and advances after a failed turn", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const harness = makeHarness({ filePath, initialNow: startTime, levels });
    await Effect.runPromise(harness.handoff.restore());
    harness.computer.setOnline("member-lionel", true);

    expect(harness.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-on-1", "Online first"))).toBe(
      "moved",
    );
    expect(harness.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-on-2", "Online second"))).toBe(
      "moved",
    );
    await Effect.runPromise(harness.handoff.flush());
    expect(harness.started.map((item) => item.text)).toEqual(["Online first"]);
    expect(harness.handoff.waitingCount()).toBe(1);

    harness.handoff.finish("thread-1", "failed");
    await Effect.runPromise(harness.handoff.flush());
    expect(harness.started.map((item) => item.text)).toEqual(["Online first", "Online second"]);
    expect(harness.handoff.waitingCount()).toBe(0);
    harness.handoff.dispose();
  });

  it("retains dirty state when save fails and clamps tampered future timestamps and order overflow", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, CHANNEL_COMPUTER_HANDOFF_FILE);
    const startTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    const levels = new Map<string, AgentAccessLevel>([["member-lionel:agent-game", "chat"]]);
    const future = startTime + 365 * 24 * 60 * 60_000;

    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            channelId: "channel-games",
            channelTaskId: "ct-future",
            agentId: "agent-game",
            memberId: "member-lionel",
            taskId: "task-future",
            threadId: "thread-future",
            status: "waiting",
            createdAt: future,
            expiresAt: future + COMPUTER_HANDOFF_WAIT_MS,
            order: Number.MAX_SAFE_INTEGER,
            text: "clamped",
            senderMember: { id: "member-lionel", name: "Lionel" },
          },
        ],
        completedKeys: [],
      }),
    );

    const clamped = makeHarness({ filePath, initialNow: startTime, levels });
    await Effect.runPromise(clamped.handoff.restore());
    await Effect.runPromise(clamped.handoff.flush());
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      entries: [
        {
          createdAt: startTime,
          expiresAt: startTime + COMPUTER_HANDOFF_WAIT_MS,
          order: 1,
        },
      ],
    });
    clamped.handoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-next", "next"));
    await Effect.runPromise(clamped.handoff.flush());
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ channelTaskId: "ct-next", order: 2 })]),
    });
    clamped.handoff.dispose();

    let shouldFail = true;
    let saves = 0;
    const computer = makeFakeComputer();
    const retryHandoff = new ChannelComputerHandoff({
      clientComputer: computer.hub,
      serverId: () => "server-1",
      personAgentLevel: () => "chat",
      createPrivateThread: () => ({ taskId: "t-r1", threadId: "th-r1" }),
      startPrivateTurn: () => Effect.void,
      postOfflineNote: () => undefined,
      postChannelNote: () => Effect.void,
      fork: (work) => {
        Effect.runFork(work);
      },
      now: () => startTime,
      store: {
        load: () => Effect.succeed(null),
        save: () => {
          saves += 1;
          return shouldFail ? Effect.fail(new Error("ENOSPC")) : Effect.void;
        },
      },
    });
    await Effect.runPromise(retryHandoff.restore());
    retryHandoff.tryHandoff("agent-game", ["member-lionel"], makeRequest("ct-retry", "retry"));
    await Effect.runPromise(retryHandoff.flush());
    const failedSaves = saves;
    shouldFail = false;
    await Effect.runPromise(retryHandoff.flush());
    expect(saves).toBe(failedSaves + 1);
    retryHandoff.dispose();
  });
});

// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { type BoardPendingAttention, type BoardQuotaHold, ChannelBoardService } from "./channel-board-service";
import { ChannelImages } from "./channel-images";
import { ChannelService } from "./channel-service";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function makeAgent(id: string, name: string): AgentSummary {
  return {
    id,
    name,
    title: name,
    description: "",
    notifications: false,
    provider: "claude",
    model: "claude-sonnet-4-6",
    reasoningEffort: "medium",
    threadId: `thread-${id}`,
    workspacePath: "/tmp",
    preview: "",
    updatedAt: "2026-12-01T00:00:00.000Z",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

async function createHarness(options?: {
  initialNow?: string;
  agents?: AgentSummary[];
  routeDecision?: (prompt: string) => string;
}) {
  const root = await mkdtemp(join(tmpdir(), "openbot-board-test-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  const mailbox = new MailboxStore(root, root, database);
  const images = new ChannelImages(root);
  let now = new Date(options?.initialNow ?? "2026-12-13T10:00:00.000Z");
  const agents = options?.agents ?? [makeAgent("agent-1", "Alpha"), makeAgent("agent-2", "Beta")];
  const deniedChannels = new Set<string>();
  let quotaHold: BoardQuotaHold = { waiting: false, resetsAt: null };
  let attention: BoardPendingAttention | null = null;
  let usageLimitedAgents = new Set<string>();
  let boardRef: ChannelBoardService | null = null;

  const channels = new ChannelService(database, mailbox, images, {
    agents: () => agents,
    generate: (_agent, prompt) =>
      Effect.succeed(
        options?.routeDecision ? options.routeDecision(prompt) : JSON.stringify({ agentIds: ["agent-1"] }),
      ),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: (agentId) => usageLimitedAgents.has(agentId),
    changed: (channelId) => {
      boardRef?.reconcileCompletions(channelId);
    },
    boardTaskRank: (requestMessageId) => boardRef?.boardTaskRank(requestMessageId),
    error: () => {},
  });
  services.push(channels);

  const board = new ChannelBoardService({
    channels,
    hooks: {
      changed: () => {},
      emitError: () => {},
      timeZone: () => "UTC",
      canAccessChannel: (_personId, channelId) => {
        if (deniedChannels.has(channelId)) return false;
        if (!channels.store.exists(channelId)) return false;
        return !channels.store.get(channelId).archived;
      },
      quotaHold: () => quotaHold,
      pendingAttention: () => attention,
      now: () => now,
    },
  });
  boardRef = board;

  const actor = { personId: "user-1", name: "Alice" };
  const otherActor = { personId: "user-2", name: "Bob" };

  async function createChannel(title: string, memberIds: string[] = ["agent-1"]) {
    const created = await Effect.runPromise(
      channels.command(
        {
          type: "save",
          operationId: crypto.randomUUID(),
          channelId: crypto.randomUUID(),
          draft: {
            name: title.toLowerCase(),
            title,
            instructions: "",
            leadAgentId: memberIds[0] ?? null,
            members: memberIds.map((agentId) => ({ agentId, role: "" })),
          },
        },
        { id: actor.personId, name: actor.name },
      ),
    );
    return created;
  }

  return {
    database,
    channels,
    board,
    actor,
    otherActor,
    createChannel,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    setQuotaHold: (next: BoardQuotaHold) => {
      quotaHold = next;
    },
    setAttention: (next: BoardPendingAttention | null) => {
      attention = next;
    },
    setUsageLimited: (ids: string[]) => {
      usageLimitedAgents = new Set(ids);
    },
    denyChannel: (channelId: string) => {
      deniedChannels.add(channelId);
    },
  };
}

describe("ChannelBoardService (OBIP006)", () => {
  it("validates dates, edits before dispatch, cancels cleanly, and stays idle when nothing is scheduled", async () => {
    const h = await createHarness();
    const ch1 = await h.createChannel("Ops");
    const ch2 = await h.createChannel("Eng");

    expect(h.board.nextDueAt()).toBeNull();

    await expect(
      Effect.runPromise(
        h.board.create(
          {
            title: "Bad dates",
            description: "",
            channelId: ch1.id,
            startAt: "2026-12-13T12:00:00.000Z",
            dueAt: "2026-12-13T11:00:00.000Z",
          },
          h.actor,
        ),
      ),
    ).rejects.toThrow();

    const card = await Effect.runPromise(
      h.board.create(
        {
          title: "Deploy release",
          description: "Initial brief",
          channelId: ch1.id,
          startAt: "2026-12-13T14:00:00.000Z",
          dueAt: "2026-12-13T18:00:00.000Z",
          released: true,
        },
        h.actor,
      ),
    );
    expect(card.status).toBe("scheduled");
    expect(h.board.nextDueAt()).toBe("2026-12-13T14:00:00.000Z");

    const edited = await Effect.runPromise(
      h.board.update(
        {
          cardId: card.id,
          channelId: ch2.id,
          startAt: "2026-12-13T15:00:00.000Z",
          description: "Updated brief",
        },
        h.actor,
      ),
    );
    expect(edited.channelId).toBe(ch2.id);
    expect(h.board.nextDueAt()).toBe("2026-12-13T15:00:00.000Z");

    h.setNow("2026-12-13T14:30:00.000Z");
    await Effect.runPromise(h.board.processDue(new Date("2026-12-13T14:30:00.000Z"), () => true));
    expect(h.channels.store.messages(ch1.id)).toHaveLength(0);
    expect(h.channels.store.messages(ch2.id)).toHaveLength(0);

    const cancelled = await Effect.runPromise(h.board.cancel({ cardId: card.id }, h.actor));
    expect(cancelled.cancelled).toBe(true);
    expect(h.board.nextDueAt()).toBeNull();

    h.setNow("2026-12-13T16:00:00.000Z");
    await Effect.runPromise(h.board.processDue(new Date("2026-12-13T16:00:00.000Z"), () => true));
    await Effect.runPromise(h.board.reconcileAll());
    expect(h.channels.store.messages(ch2.id)).toHaveLength(0);
  });

  it("enforces subtask inheritance, Backlog gating, roll-up completion, and cancel confirmation", async () => {
    const h = await createHarness();
    const ch = await h.createChannel("Launch");

    const parent = await Effect.runPromise(
      h.board.create(
        {
          title: "Launch checklist",
          description: "Parent roll-up",
          channelId: ch.id,
          startAt: "2026-12-13T09:00:00.000Z",
          dueAt: "2026-12-13T20:00:00.000Z",
          released: false,
        },
        h.actor,
      ),
    );

    const sub1 = await Effect.runPromise(
      h.board.create(
        {
          title: "Step 1",
          description: "First step",
          parentId: parent.id,
          released: true,
        },
        h.actor,
      ),
    );
    expect(sub1.channelId).toBe(ch.id);
    expect(sub1.startAt).toBe(parent.startAt);
    expect(sub1.status).toBe("backlog");

    await Effect.runPromise(h.board.processDue(new Date("2026-12-13T10:00:00.000Z"), () => true));
    expect(h.channels.store.messages(ch.id)).toHaveLength(0);

    const sub2 = await Effect.runPromise(
      h.board.create(
        {
          title: "Step 2",
          description: "Second step",
          parentId: parent.id,
          startAt: "2026-12-13T15:00:00.000Z",
          released: true,
        },
        h.actor,
      ),
    );

    await Effect.runPromise(h.board.update({ cardId: parent.id, released: true }, h.actor));
    expect(h.channels.store.messages(ch.id)).toHaveLength(1);

    const snapshotAfterSub1 = h.board.snapshot(h.actor);
    const parentCard = snapshotAfterSub1.cards.find((item) => item.id === parent.id);
    expect(parentCard?.isRollup).toBe(true);
    expect(parentCard?.subtaskCount).toBe(2);
    expect(parentCard?.completedSubtaskCount).toBe(0);

    const confirmNeeded = await Effect.runPromise(h.board.cancel({ cardId: parent.id }, h.actor));
    expect(confirmNeeded.cancelled).toBe(false);
    expect(confirmNeeded.requiresConfirmation).toBe(true);
    expect(confirmNeeded.activeSubtasks.map((item) => item.cardId)).toEqual([sub1.id]);

    const confirmed = await Effect.runPromise(h.board.cancel({ cardId: parent.id, confirmStopRunning: true }, h.actor));
    expect(confirmed.cancelled).toBe(true);
    const sub2After = confirmed.snapshot.cards.find((item) => item.id === sub2.id);
    expect(sub2After?.status).toBe("cancelled");
  });

  it("requires all multi-agent parts to complete, retries only failed parts, and preserves My Day across midnight", async () => {
    const h = await createHarness();
    const ch = await h.createChannel("Multi", ["agent-1", "agent-2"]);

    const card = await Effect.runPromise(
      h.board.create(
        {
          title: "@Alpha @Beta Dual review",
          description: "Review this",
          channelId: ch.id,
          startAt: "2026-12-13T09:00:00.000Z",
          dueAt: "2026-12-13T12:00:00.000Z",
          released: true,
          addToMyDay: true,
        },
        h.actor,
      ),
    );

    expect(card.requestMessageId).not.toBeNull();
    expect(card.inMyDay).toBe(true);
    expect(h.board.snapshot(h.otherActor).cards.find((item) => item.id === card.id)?.inMyDay).toBe(false);

    await expect(
      Effect.runPromise(
        h.board.create(
          {
            title: "Cannot nest on dispatched",
            description: "",
            parentId: card.id,
          },
          h.actor,
        ),
      ),
    ).rejects.toThrow();

    const tasks = h.channels.store.tasks(ch.id).filter((task) => task.requestMessageId === card.requestMessageId);
    expect(tasks).toHaveLength(2);
    const [firstTask, secondTask] = tasks;
    if (!firstTask || !secondTask) throw new Error("Expected two tasks.");
    const channel = h.channels.store.get(ch.id);
    h.channels.store.update(channel, {
      tasks: [
        { ...firstTask, state: "completed", error: null },
        { ...secondTask, state: "failed", error: "network timeout" },
      ],
    });
    h.board.reconcileCompletions(ch.id);

    const partial = h.board.snapshot(h.actor).cards.find((item) => item.id === card.id);
    expect(partial?.status).toBe("needs_you");
    expect(partial?.needsYouKind).toBe("failure");
    expect(partial?.completedAt).toBeNull();

    await Effect.runPromise(h.board.retry({ cardId: card.id, taskId: secondTask.id }, h.actor));
    const afterRetryTasks = h.channels.store
      .tasks(ch.id)
      .filter((task) => task.requestMessageId === card.requestMessageId);
    expect(afterRetryTasks.find((task) => task.id === firstTask.id)?.state).toBe("completed");
    expect(afterRetryTasks.find((task) => task.id === secondTask.id)?.state).toBe("queued");
    expect(h.channels.store.messages(ch.id)).toHaveLength(1);

    h.setNow("2026-12-14T08:00:00.000Z");
    const nextDay = h.board.snapshot(h.actor).cards.find((item) => item.id === card.id);
    expect(nextDay?.inMyDay).toBe(true);
    expect(nextDay?.overdue).toBe(true);

    h.channels.store.update(h.channels.store.get(ch.id), {
      tasks: [{ ...secondTask, state: "completed", error: null }],
    });
    h.board.reconcileCompletions(ch.id);
    const done = h.board.snapshot(h.actor).cards.find((item) => item.id === card.id);
    expect(done?.status).toBe("done");
    expect(done?.completedAt).toBe("2026-12-14T08:00:00.000Z");
    expect(done?.dueAt).toBe("2026-12-13T12:00:00.000Z");
  });

  it("projects quota holds, at-risk flags, channel access blocks, attention types, and reorder rank", async () => {
    const h = await createHarness();
    const ch = await h.createChannel("Quota");
    h.setUsageLimited(["agent-1"]);

    const cardA = await Effect.runPromise(
      h.board.create(
        {
          title: "Card A",
          description: "First",
          channelId: ch.id,
          startAt: "2026-12-13T09:00:00.000Z",
          dueAt: "2026-12-13T12:00:00.000Z",
          released: true,
        },
        h.actor,
      ),
    );
    const cardB = await Effect.runPromise(
      h.board.create(
        {
          title: "Card B",
          description: "Second",
          channelId: ch.id,
          startAt: "2026-12-13T09:00:00.000Z",
          dueAt: "2026-12-13T18:00:00.000Z",
          released: true,
        },
        h.actor,
      ),
    );

    h.setQuotaHold({ waiting: true, resetsAt: "2026-12-13T14:00:00.000Z" });
    const snapQuota = h.board.snapshot(h.actor);
    const projectedA = snapQuota.cards.find((item) => item.id === cardA.id);
    const projectedB = snapQuota.cards.find((item) => item.id === cardB.id);
    expect(projectedA?.waitingForQuota).toBe(true);
    expect(projectedA?.atRisk).toBe(true);
    expect(projectedB?.atRisk).toBe(false);

    h.setQuotaHold({ waiting: true, resetsAt: null });
    const snapUnknown = h.board.snapshot(h.actor);
    expect(snapUnknown.cards.find((item) => item.id === cardA.id)?.quotaResetUnknown).toBe(true);

    h.setQuotaHold({ waiting: false, resetsAt: null });
    const reordered = await Effect.runPromise(
      h.board.reorder({ parentId: null, cardIds: [cardB.id, cardA.id] }, h.actor),
    );
    expect(reordered.cards.find((item) => item.id === cardB.id)?.rank).toBe(0);
    expect(reordered.cards.find((item) => item.id === cardA.id)?.rank).toBe(1);
    expect(h.board.boardTaskRank(cardB.requestMessageId ?? "")).toBeLessThan(
      h.board.boardTaskRank(cardA.requestMessageId ?? "") ?? 0,
    );

    h.setAttention({ kind: "approval", reason: "Run deploy script", agentId: "agent-1" });
    const snapApproval = h.board.snapshot(h.actor);
    const approvalCard = snapApproval.cards.find((item) => item.id === cardA.id);
    expect(approvalCard?.status).toBe("needs_you");
    expect(approvalCard?.needsYouKind).toBe("approval");
    expect(approvalCard?.needsYouReason).toBe("Run deploy script");

    h.setAttention(null);
    const chBlocked = await h.createChannel("Private");
    const blockedCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Blocked dispatch",
          description: "",
          channelId: chBlocked.id,
          startAt: "2026-12-13T11:00:00.000Z",
          released: true,
        },
        h.actor,
      ),
    );
    h.denyChannel(chBlocked.id);
    h.setNow("2026-12-13T12:00:00.000Z");
    await Effect.runPromise(h.board.processDue(new Date("2026-12-13T12:00:00.000Z"), () => true));
    const afterBlocked = h.board.snapshot(h.actor).cards.find((item) => item.id === blockedCard.id);
    expect(afterBlocked?.status).toBe("needs_you");
    expect(afterBlocked?.needsYouKind).toBe("channel_unavailable");
    expect(h.channels.store.messages(chBlocked.id)).toHaveLength(0);
  });
});

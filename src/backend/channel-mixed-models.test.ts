// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSummary,
  type BoardCard,
  CHANNEL_ASSIGNMENT_LIMIT,
  channelRequiresMixedModelFamilies,
  encodedModelId,
  isChannelDraft,
  parseChannelCommand,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  CHANNEL_MIXED_MODELS_CAPABILITY,
  withChannelDraftMixedModels,
  withChannelMixedModels,
} from "@openbot/contracts/team-protocol/channel-mixed-models-v1";
import { CHANNEL_ROUTES } from "@openbot/contracts/team-protocol/channels-v1";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelAccountUsage } from "./agent/account-usage";
import { UsageLimitGate } from "./agent/usage-limit-gate";
import { AgentStore } from "./agent-store";
import { AWAITING_MIXED_MODELS_TAG, ChannelBoardService } from "./channel-board-service";
import { ChannelHistory } from "./channel-history";
import { ChannelImages } from "./channel-images";
import { channelBoardTool, PERSON_REQUEST_REQUIRED } from "./channel-management";
import { type ChannelUsageLimitReader, channelModelFamilyAvailability, modelFamilyOf } from "./channel-model-families";
import { ChannelService } from "./channel-service";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

function expectDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

function expectRecord(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) {
    throw new Error("Expected an object result");
  }
  return value;
}

afterEach(async () => {
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function makeAgent(id: string, name: string, provider: AgentSummary["provider"], model: string): AgentSummary {
  return {
    id,
    name,
    title: name,
    description: "",
    notifications: false,
    provider,
    model,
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

function compactCard(card: BoardCard) {
  return {
    id: card.id,
    parentId: card.parentId,
    title: card.title,
    description: card.description,
    status: card.status,
    released: card.released,
    tags: card.tags,
    startAt: card.startAt,
    dueAt: card.dueAt,
    completedAt: card.completedAt,
  };
}

async function createHarness(options?: {
  initialNow?: string;
  agents?: AgentSummary[];
  usageLimits?: ChannelUsageLimitReader;
}) {
  const root = await mkdtemp(join(tmpdir(), "openbot-mixed-models-test-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  const mailbox = new MailboxStore(root, root, database);
  const images = new ChannelImages(root);
  const now = new Date(options?.initialNow ?? "2026-12-23T10:00:00.000Z");
  const agents = options?.agents ?? [
    makeAgent("a-opus", "Vladislava", "claude", "claude-opus-5-6"),
    makeAgent("a-helium", "Milena", "claude", "gemini-helium"),
    makeAgent("a-sol", "Mikhail", "codex", "gpt-6.2-sol"),
  ];
  const limited = new Map<string, number | null>();
  const settingChanges: string[] = [];
  let boardRef: ChannelBoardService | null = null;
  const usageLimits = options?.usageLimits ?? {
    quotaHold: (agentId: string) => (limited.has(agentId) ? { resetsAt: limited.get(agentId) ?? null } : null),
  };
  const localActor = { id: "owner-1", name: "Mike" };

  const channels = new ChannelService(database, mailbox, images, {
    agents: () => agents,
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["a-opus"] })),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: (agentId) => limited.has(agentId),
    localActor: () => localActor,
    mixedModelSettingChanged: (channelId) => {
      settingChanges.push(channelId);
    },
    board: {
      status: (channelId) => {
        const channel = channels.store.get(channelId);
        const modelFamilies = channelModelFamilyAvailability(channel, agents, usageLimits);
        const cards = boardRef
          ? boardRef.listChannelCards(channelId, { personId: localActor.id, name: localActor.name }).map(compactCard)
          : [];
        return { requireMixedModelFamilies: modelFamilies.requireMixedModelFamilies, modelFamilies, cards };
      },
      create: (input, actor) => {
        if (!boardRef) return Effect.fail(new Error("Board missing"));
        return boardRef.create(input, actor).pipe(Effect.map(compactCard));
      },
      update: (channelId, input, actor, access) => {
        if (!boardRef) return Effect.fail(new Error("Board missing"));
        return boardRef.updateForChannel(channelId, input, actor, access).pipe(Effect.map(compactCard));
      },
      canLeadCloseStopped: (channelId, cardId, agentId) =>
        boardRef?.canLeadCloseStopped(channelId, cardId, agentId) === true,
      closeStoppedForLead: (channelId, cardId, agentId, actor) => {
        if (!boardRef) throw new Error("Board is not ready.");
        return boardRef.closeStoppedForLead(channelId, cardId, agentId, actor).pipe(Effect.map(compactCard));
      },
    },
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
      canAccessChannel: (_personId, channelId) =>
        channels.store.exists(channelId) && !channels.store.get(channelId).archived,
      quotaHold: () => ({ waiting: false, resetsAt: null }),
      requireMixedModelFamilies: (channelId) =>
        channels.store.exists(channelId) && channelRequiresMixedModelFamilies(channels.store.get(channelId)),
      mixedModelFamiliesAvailable: (channelId) =>
        channels.store.exists(channelId) &&
        channelModelFamilyAvailability(channels.store.get(channelId), agents, usageLimits).mixedAvailable,
      now: () => now,
    },
  });
  boardRef = board;

  return { channels, board, agents, limited, settingChanges, localActor, usageLimits, now };
}

describe("modelFamilyOf and channelModelFamilyAvailability", () => {
  it("normalizes model families and avoids false substring matches", () => {
    expect(modelFamilyOf("claude", "claude-opus-5-6")).toBe("anthropic");
    expect(modelFamilyOf("opencode", "anthropic/sonnet-4")).toBe("anthropic");
    expect(modelFamilyOf("claude", "gemini-helium")).toBe("google");
    expect(modelFamilyOf("gemini", "custom-model")).toBe("google");
    expect(modelFamilyOf("google", "gemini-4-neon")).toBe("google");
    expect(modelFamilyOf("codex", "gpt-6.2-sol")).toBe("openai");
    expect(modelFamilyOf("openai", "o3-mini")).toBe("openai");
    expect(modelFamilyOf("codex", "gpt-6.3-astra")).toBe("openai");
    expect(modelFamilyOf("xai", "grok-4")).toBe("xai");
    expect(modelFamilyOf("MiniMax", "resolve-v2")).toBe("minimax");
    expect(modelFamilyOf("custom", "console-solution")).toBe("custom");
  });

  it("computes availability from channel members and UsageLimitGate", () => {
    const agents = [
      makeAgent("a1", "Opus", "claude", "claude-opus-5-6"),
      makeAgent("a2", "Helium", "claude", "gemini-helium"),
      makeAgent("a3", "Sol", "codex", "gpt-6.2-sol"),
    ];
    const channel = { members: [{ agentId: "a1" }, { agentId: "a2" }] };
    const resetUnix = Math.floor(Date.parse("2026-12-23T12:00:00.000Z") / 1_000);
    const single = channelModelFamilyAvailability(channel, agents, {
      quotaHold: (id) => (id === "a1" ? null : { resetsAt: resetUnix }),
    });
    expect(single.requireMixedModelFamilies).toBe(true);
    expect(single.availableFamilies).toEqual(["anthropic"]);
    expect(single.mixedAvailable).toBe(false);
    expect(single.members[1]?.resetsAt).toBe("2026-12-23T12:00:00.000Z");

    const mixed = channelModelFamilyAvailability(
      { members: [{ agentId: "a1" }, { agentId: "a2" }], requireMixedModelFamilies: false },
      agents,
      {
        quotaHold: () => null,
      },
    );
    expect(mixed.requireMixedModelFamilies).toBe(false);
    expect(mixed.availableFamilies).toEqual(["anthropic", "google"]);
    expect(mixed.mixedAvailable).toBe(true);
  });

  it("keeps mixed work deferred while the second family is unavailable or cooling", () => {
    const agents = [
      makeAgent("a1", "Opus", "claude", "claude-opus-5-6"),
      makeAgent("a2", "Sol", "codex", "gpt-6.2-sol"),
    ];
    const channel = { members: agents.map(({ id }) => ({ agentId: id })) };
    const limits = { quotaHold: () => null };
    const reset = Math.floor(Date.parse("2026-12-23T12:00:00.000Z") / 1_000);
    const signedOut = channelModelFamilyAvailability(channel, agents, limits, { ready: (agent) => agent.id === "a1" });
    expect(signedOut.mixedAvailable).toBe(false);
    const cooling = channelModelFamilyAvailability(channel, agents, limits, {
      observedQuotaHold: (agent) => (agent.id === "a2" ? { resetsAt: reset } : null),
    });
    expect(cooling.mixedAvailable).toBe(false);
    expect(cooling.members[1]?.resetsAt).toBe("2026-12-23T12:00:00.000Z");
    expect(channelModelFamilyAvailability(channel, agents, limits).mixedAvailable).toBe(true);
  });

  it("decodes b64:-encoded model IDs instead of falling back to provider", () => {
    const encodedOpus = encodedModelId("", "claude-opus-5-6");
    const encodedSonnet = encodedModelId("", "claude-sonnet-5-6");
    const encodedNeon = encodedModelId("", "gemini-4-neon");
    const encodedHelium = encodedModelId("", "gemini-helium");
    const encodedSol = encodedModelId("", "gpt-6.2-sol");

    expect(modelFamilyOf("antigravity", encodedOpus)).toBe("anthropic");
    expect(modelFamilyOf("antigravity", encodedSonnet)).toBe("anthropic");
    expect(modelFamilyOf("antigravity", encodedNeon)).toBe("google");
    expect(modelFamilyOf("opencode", encodedHelium)).toBe("google");
    expect(modelFamilyOf("antigravity", encodedSol)).toBe("openai");

    const sameFamilyAgents = [
      makeAgent("e1", "Opus", "antigravity", encodedOpus),
      makeAgent("e2", "Sonnet", "antigravity", encodedSonnet),
      makeAgent("e3", "Neon", "antigravity", encodedNeon),
    ];
    const openLimits = { quotaHold: () => null };

    const single = channelModelFamilyAvailability(
      { members: [{ agentId: "e1" }, { agentId: "e2" }] },
      sameFamilyAgents,
      openLimits,
    );
    expect(single.availableFamilies).toEqual(["anthropic"]);
    expect(single.mixedAvailable).toBe(false);

    const mixed = channelModelFamilyAvailability(
      { members: [{ agentId: "e1" }, { agentId: "e3" }] },
      sameFamilyAgents,
      openLimits,
    );
    expect(mixed.availableFamilies).toEqual(["anthropic", "google"]);
    expect(mixed.mixedAvailable).toBe(true);
  });

  it("ignores non-core low-tier models like MiniMax and Copilot Auto when counting mixed families", () => {
    const agents = [
      makeAgent("g1", "Vladislava", "claude", "gemini-4-neon"),
      makeAgent("g2", "Milena", "claude", "gemini-helium"),
      makeAgent("v1", "Viktor", "pi", "minimax/MiniMax-M3"),
      makeAgent("s1", "Sofia", "copilot", "auto"),
      makeAgent("o1", "Mikhail", "codex", "gpt-6.2-sol"),
    ];
    const openLimits = { quotaHold: () => null };

    const onlyGooglePlusLowTier = channelModelFamilyAvailability(
      { members: [{ agentId: "g1" }, { agentId: "g2" }, { agentId: "v1" }, { agentId: "s1" }] },
      agents,
      openLimits,
    );
    expect(onlyGooglePlusLowTier.availableFamilies).toEqual(["google"]);
    expect(onlyGooglePlusLowTier.mixedAvailable).toBe(false);
    expect(onlyGooglePlusLowTier.members.find((m) => m.agentId === "v1")?.family).toBe("pi");
    expect(onlyGooglePlusLowTier.members.find((m) => m.agentId === "s1")?.family).toBe("copilot");

    const withSecondCoreFamily = channelModelFamilyAvailability(
      { members: [{ agentId: "g1" }, { agentId: "v1" }, { agentId: "o1" }] },
      agents,
      openLimits,
    );
    expect(withSecondCoreFamily.availableFamilies).toEqual(["google", "openai"]);
    expect(withSecondCoreFamily.mixedAvailable).toBe(true);
  });
});

describe("requireMixedModelFamilies contracts, save, protocol, and prompt", () => {
  it("defaults to true when omitted and passes through team-protocol helpers", () => {
    expect(CHANNEL_MIXED_MODELS_CAPABILITY).toBe("channel-mixed-models-v1");
    expect(channelRequiresMixedModelFamilies({})).toBe(true);
    expect(channelRequiresMixedModelFamilies({ requireMixedModelFamilies: true })).toBe(true);
    expect(channelRequiresMixedModelFamilies({ requireMixedModelFamilies: false })).toBe(false);

    const draft = {
      name: "Dev",
      title: "",
      instructions: "",
      members: [{ agentId: "a1" }],
      leadAgentId: "a1",
      requireMixedModelFamilies: false,
    };
    expect(isChannelDraft(draft)).toBe(true);
    expect(isChannelDraft({ ...draft, requireMixedModelFamilies: "no" })).toBe(false);

    const parsed = parseChannelCommand({
      type: "save",
      operationId: "op-1",
      channelId: "ch-1",
      draft,
    });
    expect(parsed.type === "save" && parsed.draft.requireMixedModelFamilies).toBe(false);

    const saveReq = withChannelDraftMixedModels(
      CHANNEL_ROUTES.command,
      { type: "save", operationId: "op-1", channelId: "ch-1", draft: { name: "Dev" } },
      { type: "save", operationId: "op-1", channelId: "ch-1", draft },
    );
    expect(saveReq).toMatchObject({ draft: { requireMixedModelFamilies: false } });

    const readRes = withChannelMixedModels(
      CHANNEL_ROUTES.read,
      { channel: { id: "ch-1" } },
      { channel: { id: "ch-1", requireMixedModelFamilies: false } },
    );
    expect(readRes).toMatchObject({ channel: { requireMixedModelFamilies: false } });
  });

  it("preserves false across omitted saves and updates ChannelHistory prompt text", async () => {
    const h = await createHarness();
    const actor = { id: "owner-1", name: "Mike" };

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-1",
          channelId: "ch-1",
          draft: {
            name: "OpenBot Dev",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
            isolated: true,
          },
        },
        actor,
      ),
    );
    expect(channelRequiresMixedModelFamilies(h.channels.store.get("ch-1"))).toBe(true);

    const history = new ChannelHistory(h.channels.store, () => Effect.succeed(""), h.channels.memories);
    const requestTask = {
      id: "task-1",
      channelId: "ch-1",
      parentTaskId: null,
      rootTaskId: "task-1",
      ownerAgentId: "a-opus",
      requestMessageId: "msg-1",
      instruction: "Do work",
      attachmentDraftIds: [],
      expectedResult: "Done",
      sourceMessageIds: ["msg-1"],
      dependencies: [],
      resources: [],
      state: "running" as const,
      revision: 1,
      assignmentCount: 0,
      error: null,
    };

    const firstAgent = expectDefined(h.agents[0], "first agent");
    const onPacket = await Effect.runPromise(history.prepare(requestTask, firstAgent, null, []));
    expect(onPacket.channelFacts).toContain('"requireMixedModelFamilies":true');
    expect(onPacket.channelFacts.endsWith(',"isolated":true}')).toBe(true);
    expect(onPacket.text).toContain("channel_board_status");
    expect(onPacket.text).toContain("awaiting-mixed-models");

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "disable-1",
          channelId: "ch-1",
          draft: {
            name: "OpenBot Dev",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
            isolated: true,
            requireMixedModelFamilies: false,
          },
          update: true,
        },
        actor,
      ),
    );
    expect(h.channels.store.get("ch-1").requireMixedModelFamilies).toBe(false);
    expect(h.settingChanges).toEqual(["ch-1"]);

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "rename-1",
          channelId: "ch-1",
          draft: {
            name: "OpenBot Dev Renamed",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
            isolated: true,
          },
          update: true,
        },
        actor,
      ),
    );
    expect(h.channels.store.get("ch-1").requireMixedModelFamilies).toBe(false);

    const offPacket = await Effect.runPromise(
      history.prepare(
        requestTask,
        firstAgent,
        { throughSequence: 0, channelFacts: onPacket.channelFacts, channelMemories: onPacket.channelMemories },
        [],
      ),
    );
    expect(offPacket.channelFacts).toContain('"requireMixedModelFamilies":false');
    expect(offPacket.text).toContain("The mixed-model deferral guard is off for this channel");
  });
});

describe("channel Board tools and automatic release of deferred cards", () => {
  it("enforces cross-channel isolation and person-only create, while allowing routine status/update", async () => {
    const h = await createHarness();
    const actor = { id: "owner-1", name: "Mike" };

    for (const id of ["ch-a", "ch-b"]) {
      await Effect.runPromise(
        h.channels.command(
          {
            type: "save",
            operationId: `create-${id}`,
            channelId: id,
            draft: {
              name: id,
              title: "",
              instructions: "",
              members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
              leadAgentId: "a-opus",
            },
          },
          actor,
        ),
      );
    }

    const otherCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Other channel card",
          description: "Belongs to ch-b",
          channelId: "ch-b",
          startAt: h.now.toISOString(),
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );

    const boardPort = expectDefined(h.channels.hooks.board, "board hook");
    const created = expectRecord(
      await Effect.runPromise(
        channelBoardTool(
          boardPort,
          "ch-a",
          "channel_board_create",
          {
            title: "Deferred task",
            description: "Needs mixed models",
            tags: [AWAITING_MIXED_MODELS_TAG],
          },
          { personId: actor.id, name: actor.name },
        ),
      ),
    );
    const createdId = String(created.id);

    expect(created.released).toBe(false);
    expect(created.status).toBe("backlog");
    expect(created.tags).toEqual([AWAITING_MIXED_MODELS_TAG]);

    const status = expectRecord(
      await Effect.runPromise(
        channelBoardTool(boardPort, "ch-a", "channel_board_status", {}, { personId: actor.id, name: actor.name }),
      ),
    );
    expect(status.requireMixedModelFamilies).toBe(true);
    expect(expectRecord(status.modelFamilies).mixedAvailable).toBe(true);
    const statusCards = Array.isArray(status.cards) ? status.cards.map((card) => expectRecord(card).id) : [];
    expect(statusCards).toEqual([createdId]);

    await expect(
      Effect.runPromise(
        channelBoardTool(
          boardPort,
          "ch-a",
          "channel_board_update",
          { cardId: otherCard.id, title: "Cross-channel edit" },
          { personId: actor.id, name: actor.name },
        ),
      ),
    ).rejects.toThrow(/No Board card with that cardId exists in this channel/);

    const updated = expectRecord(
      await Effect.runPromise(
        channelBoardTool(
          boardPort,
          "ch-a",
          "channel_board_update",
          { cardId: createdId, title: "Updated deferred task" },
          { personId: actor.id, name: actor.name },
        ),
      ),
    );
    expect(updated.title).toBe("Updated deferred task");

    h.channels.store.update(h.channels.store.get("ch-a"), {
      messages: [
        {
          id: "routine-msg-1",
          channelId: "ch-a",
          sequence: 1,
          author: { kind: "member", id: "routine:r1", name: "Quota check" },
          taskId: "routine-task-1",
          superseded: false,
          message: {
            id: "routine-msg-1",
            author: "user",
            text: "Check board",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
      ],
      tasks: [
        {
          id: "routine-task-1",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "routine-task-1",
          ownerAgentId: "a-opus",
          requestMessageId: "routine-msg-1",
          instruction: "Check board",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["routine-msg-1"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
      assignments: [
        {
          id: "routine-assign-1",
          channelId: "ch-a",
          taskId: "routine-task-1",
          agentId: "a-opus",
          taskRevision: 1,
          requestMessageId: "routine-msg-1",
          resources: [],
          deliveryId: "del-1",
          turnId: "turn-1",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });

    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-1", "call-create-released", "channel_board_create", {
          title: "Should fail",
          released: true,
        }),
      ),
    ).rejects.toThrow(/unreleased Backlog cards/);

    const routineCreated = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-1", "call-create", "channel_board_create", {
          title: "Routine parked task",
          description: "Waiting for mixed models",
          tags: [AWAITING_MIXED_MODELS_TAG],
        }),
      ),
    );
    expect(routineCreated.released).toBe(false);
    expect(routineCreated.status).toBe("backlog");
    expect(routineCreated.tags).toEqual([AWAITING_MIXED_MODELS_TAG]);
    const routineCreatedId = String(routineCreated.id);

    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-1", "call-update-release", "channel_board_update", {
          cardId: routineCreatedId,
          released: true,
        }),
      ),
    ).rejects.toThrow(/cannot release Board cards/);

    const routineStatus = expectRecord(
      await runCauseEffect(h.channels.tool("ch-a", "a-opus", "turn-1", "call-status", "channel_board_status", {})),
    );
    const routineCardIds = Array.isArray(routineStatus.cards)
      ? routineStatus.cards.map((card) => expectRecord(card).id)
      : [];
    expect(routineCardIds).toEqual([createdId, routineCreatedId]);

    const routineUpdated = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-1", "call-update", "channel_board_update", {
          cardId: createdId,
          description: "Updated by routine",
        }),
      ),
    );
    expect(routineUpdated.description).toBe("Updated by routine");

    // Agent-initiated handoff tasks must still be rejected from creating Board cards.
    h.channels.store.update(h.channels.store.get("ch-a"), {
      messages: [
        {
          id: "agent-msg-1",
          channelId: "ch-a",
          sequence: 2,
          author: { kind: "member", id: "agent:a-helium", name: "Helium" },
          taskId: "agent-task-1",
          superseded: false,
          message: {
            id: "agent-msg-1",
            author: "user",
            text: "Handoff",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
      ],
      tasks: [
        {
          id: "agent-task-1",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "agent-task-1",
          ownerAgentId: "a-opus",
          requestMessageId: "agent-msg-1",
          instruction: "Handoff",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["agent-msg-1"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
      assignments: [
        {
          id: "agent-assign-1",
          channelId: "ch-a",
          taskId: "agent-task-1",
          agentId: "a-opus",
          taskRevision: 1,
          requestMessageId: "agent-msg-1",
          resources: [],
          deliveryId: "del-agent-1",
          turnId: "turn-agent-1",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });

    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent-1", "call-agent-create", "channel_board_create", {
          title: "Agent cannot create",
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);

    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent-1", "call-agent-release", "channel_board_update", {
          cardId: routineCreatedId,
          released: true,
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);

    const nativeDeferred = await runCauseEffect(
      h.board.create(
        {
          channelId: "ch-a",
          title: "Native deferred card",
          description: "Wait for mixed models",
          tags: ["awaiting-mixed-models"],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent-1", "call-agent-defer-add", "channel_board_update", {
          cardId: routineCreatedId,
          tags: ["awaiting-mixed-models"],
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent-1", "call-defer-edit", "channel_board_update", {
          cardId: nativeDeferred.id,
          title: "Rewritten by non-person turn",
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent-1", "call-plain-edit", "channel_board_update", {
          cardId: routineCreatedId,
          title: "Laundered text into native card",
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);

    // Reply tasks inside a person or routine turn must also be rejected when releasing a Backlog card.
    h.channels.store.update(h.channels.store.get("ch-a"), {
      tasks: [
        {
          id: "reply-task-1",
          channelId: "ch-a",
          parentTaskId: "routine-task-1",
          rootTaskId: "routine-task-1",
          ownerAgentId: "a-opus",
          requestMessageId: "channel-reply-1",
          instruction: "Quick reply",
          attachmentDraftIds: [],
          expectedResult: "Answer",
          sourceMessageIds: ["channel-reply-1"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
      assignments: [
        {
          id: "reply-assign-1",
          channelId: "ch-a",
          taskId: "reply-task-1",
          agentId: "a-opus",
          taskRevision: 1,
          requestMessageId: "channel-reply-1",
          resources: [],
          deliveryId: "del-reply-1",
          turnId: "turn-reply-1",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });

    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-reply-1", "call-reply-release", "channel_board_update", {
          cardId: routineCreatedId,
          released: true,
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);

    expect(CHANNEL_ASSIGNMENT_LIMIT).toBe(20);

    await Effect.runPromise(
      h.board.update({ cardId: createdId, released: true }, { personId: actor.id, name: actor.name }),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-1", "call-update-released", "channel_board_update", {
          cardId: createdId,
          description: "Should fail once released",
        }),
      ),
    ).rejects.toThrow(
      /Board card has already been dispatched|This card was already posted to its channel|Only unreleased Backlog cards/,
    );
  });

  it("supports channel_board_update completed: true across person turns, routines, scheduled cards, and outside cards", async () => {
    const h = await createHarness();
    const actor = { id: "owner-1", name: "Mike" };

    for (const id of ["ch-a", "ch-b"]) {
      await Effect.runPromise(
        h.channels.command(
          {
            type: "save",
            operationId: `create-complete-${id}`,
            channelId: id,
            draft: {
              name: id,
              title: "",
              instructions: "",
              members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
              leadAgentId: "a-opus",
            },
          },
          actor,
        ),
      );
    }

    h.channels.store.update(h.channels.store.get("ch-a"), {
      messages: [
        {
          id: "person-msg-1",
          channelId: "ch-a",
          sequence: 1,
          author: { kind: "member", id: actor.id, name: actor.name },
          taskId: "person-task-1",
          superseded: false,
          message: {
            id: "person-msg-1",
            author: "user",
            text: "Clean up finished cards",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
        {
          id: "routine-msg-lead",
          channelId: "ch-a",
          sequence: 2,
          author: { kind: "member", id: "routine:r-lead", name: "Lead check" },
          taskId: "routine-task-lead",
          superseded: false,
          message: {
            id: "routine-msg-lead",
            author: "user",
            text: "Lead routine",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
        {
          id: "routine-msg-member",
          channelId: "ch-a",
          sequence: 3,
          author: { kind: "member", id: "routine:r-member", name: "Member check" },
          taskId: "routine-task-member",
          superseded: false,
          message: {
            id: "routine-msg-member",
            author: "user",
            text: "Member routine",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
        {
          id: "agent-msg-handoff",
          channelId: "ch-a",
          sequence: 4,
          author: { kind: "member", id: "agent:a-sol", name: "Mikhail" },
          taskId: "agent-task-handoff",
          superseded: false,
          message: {
            id: "agent-msg-handoff",
            author: "user",
            text: "Agent handoff",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
      ],
      tasks: [
        {
          id: "person-task-1",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "person-task-1",
          ownerAgentId: "a-helium",
          requestMessageId: "person-msg-1",
          instruction: "Clean up",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["person-msg-1"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
        {
          id: "routine-task-lead",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "routine-task-lead",
          ownerAgentId: "a-opus",
          requestMessageId: "routine-msg-lead",
          instruction: "Lead check",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["routine-msg-lead"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
        {
          id: "routine-task-member",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "routine-task-member",
          ownerAgentId: "a-helium",
          requestMessageId: "routine-msg-member",
          instruction: "Member check",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["routine-msg-member"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
        {
          id: "agent-task-handoff",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "agent-task-handoff",
          ownerAgentId: "a-opus",
          requestMessageId: "agent-msg-handoff",
          instruction: "Handoff",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["agent-msg-handoff"],
          dependencies: [],
          resources: [],
          state: "running",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
      assignments: [
        {
          id: "assign-person",
          channelId: "ch-a",
          taskId: "person-task-1",
          agentId: "a-helium",
          taskRevision: 1,
          requestMessageId: "person-msg-1",
          resources: [],
          deliveryId: "del-person",
          turnId: "turn-person",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
        {
          id: "assign-lead",
          channelId: "ch-a",
          taskId: "routine-task-lead",
          agentId: "a-opus",
          taskRevision: 1,
          requestMessageId: "routine-msg-lead",
          resources: [],
          deliveryId: "del-lead",
          turnId: "turn-lead",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
        {
          id: "assign-member",
          channelId: "ch-a",
          taskId: "routine-task-member",
          agentId: "a-helium",
          taskRevision: 1,
          requestMessageId: "routine-msg-member",
          resources: [],
          deliveryId: "del-member",
          turnId: "turn-member",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
        {
          id: "assign-agent",
          channelId: "ch-a",
          taskId: "agent-task-handoff",
          agentId: "a-opus",
          taskRevision: 1,
          requestMessageId: "agent-msg-handoff",
          resources: [],
          deliveryId: "del-agent",
          turnId: "turn-agent",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    });

    const deferredBacklog = await Effect.runPromise(
      h.board.create(
        {
          channelId: "ch-a",
          title: "Deferred backlog",
          description: "Done elsewhere",
          tags: [AWAITING_MIXED_MODELS_TAG, "keep"],
          startAt: "2026-12-23T14:00:00.000Z",
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const doneBacklog = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-member", "call-done-backlog", "channel_board_update", {
          cardId: deferredBacklog.id,
          completed: true,
        }),
      ),
    );
    expect(doneBacklog.status).toBe("done");
    expect(doneBacklog.completedAt).toBe(h.now.toISOString());
    expect(doneBacklog.released).toBe(false);
    expect(doneBacklog.startAt).toBeNull();
    expect(doneBacklog.tags).toEqual(["keep"]);

    const scheduledCard = await Effect.runPromise(
      h.board.create(
        {
          channelId: "ch-a",
          title: "Scheduled future card",
          description: "Superseded",
          startAt: "2026-12-23T16:00:00.000Z",
          released: true,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-member", "call-member-sched", "channel_board_update", {
          cardId: scheduledCard.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow(/lead agent/i);

    const doneScheduledByLead = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-lead", "call-lead-sched", "channel_board_update", {
          cardId: scheduledCard.id,
          completed: true,
        }),
      ),
    );
    expect(doneScheduledByLead.status).toBe("done");
    expect(doneScheduledByLead.released).toBe(false);
    expect(doneScheduledByLead.startAt).toBeNull();

    const scheduledForPerson = await Effect.runPromise(
      h.board.create(
        {
          channelId: "ch-a",
          title: "Scheduled for person",
          description: "",
          startAt: "2026-12-23T18:00:00.000Z",
          released: true,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const doneScheduledByPerson = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-person", "call-person-sched", "channel_board_update", {
          cardId: scheduledForPerson.id,
          completed: true,
        }),
      ),
    );
    expect(doneScheduledByPerson.status).toBe("done");

    const [imported] = h.board.importCards([
      {
        dedupeKey: "outside:ch-a:1",
        source: null,
        title: "Outside task",
        description: "Untrusted",
        channelId: "ch-a",
      },
    ]);
    if (imported?.result !== "created") throw new Error("Expected imported card.");
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-lead", "call-routine-outside", "channel_board_update", {
          cardId: imported.card.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow(/local person turn/i);
    const doneOutside = expectRecord(
      await runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-person", "call-person-outside", "channel_board_update", {
          cardId: imported.card.id,
          completed: true,
        }),
      ),
    );
    expect(doneOutside.status).toBe("done");
    expect(doneOutside.completedAt).toBe(h.now.toISOString());

    const otherChannelCard = await Effect.runPromise(
      h.board.create(
        { channelId: "ch-b", title: "Other channel", description: "", released: false },
        { personId: actor.id, name: actor.name },
      ),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-person", "call-other-ch", "channel_board_update", {
          cardId: otherChannelCard.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow(/No Board card with that cardId exists in this channel/);

    const dispatchedCard = await Effect.runPromise(
      h.board.create(
        {
          channelId: "ch-a",
          title: "Dispatched card",
          description: "",
          startAt: "2026-12-23T09:00:00.000Z",
          released: true,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-person", "call-dispatched", "channel_board_update", {
          cardId: dispatchedCard.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow();

    const cancelledCard = await Effect.runPromise(
      h.board.create(
        { channelId: "ch-a", title: "Cancelled card", description: "", released: false },
        { personId: actor.id, name: actor.name },
      ),
    );
    await Effect.runPromise(h.board.cancel({ cardId: cancelledCard.id }, { personId: actor.id, name: actor.name }));
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-helium", "turn-person", "call-cancelled", "channel_board_update", {
          cardId: cancelledCard.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow();

    const agentHandoffTarget = await Effect.runPromise(
      h.board.create(
        { channelId: "ch-a", title: "Handoff blocked", description: "", released: false },
        { personId: actor.id, name: actor.name },
      ),
    );
    await expect(
      runCauseEffect(
        h.channels.tool("ch-a", "a-opus", "turn-agent", "call-handoff-done", "channel_board_update", {
          cardId: agentHandoffTarget.id,
          completed: true,
        }),
      ),
    ).rejects.toThrow(PERSON_REQUEST_REQUIRED);

    // A stopped dispatched card: the lead may close it from a turn no person or routine started.
    h.channels.store.update(h.channels.store.get("ch-a"), {
      messages: [
        {
          id: "stopped-msg",
          channelId: "ch-a",
          sequence: 90,
          author: { kind: "member", id: actor.id, name: actor.name },
          taskId: "stopped-task",
          superseded: false,
          message: {
            id: "stopped-msg",
            author: "user",
            text: "Shipped elsewhere",
            createdAt: h.now.toISOString(),
            status: "completed",
          },
        },
      ],
      tasks: [
        {
          id: "stopped-task",
          channelId: "ch-a",
          parentTaskId: null,
          rootTaskId: "stopped-task",
          ownerAgentId: "a-helium",
          requestMessageId: "stopped-msg",
          instruction: "Shipped elsewhere",
          attachmentDraftIds: [],
          expectedResult: "Done",
          sourceMessageIds: ["stopped-msg"],
          dependencies: [],
          resources: [],
          state: "paused",
          revision: 1,
          assignmentCount: 0,
          error: null,
        },
      ],
    });
    await Effect.runPromise(h.board.reconcileAll());
    const stoppedCard = h.board
      .snapshot({ personId: actor.id, name: actor.name })
      .cards.find((card) => card.requestMessageId === "stopped-msg");
    if (!stoppedCard) throw new Error("No card for the stopped work");
    const closeStopped = (agentId: string, turnId: string) =>
      runCauseEffect(
        h.channels.tool("ch-a", agentId, turnId, `call-close-${agentId}`, "channel_board_update", {
          cardId: stoppedCard.id,
          completed: true,
        }),
      );
    await expect(closeStopped("a-helium", "turn-member")).rejects.toThrow();
    expect(expectRecord(await closeStopped("a-opus", "turn-agent")).status).toBe("done");
  });

  it("auto-releases awaiting-mixed-models cards when mixed quota returns or guard turns off, never touching manual Backlog", async () => {
    const h = await createHarness();
    const actor = { id: "owner-1", name: "Mike" };
    h.limited.set("a-helium", null);

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-ch",
          channelId: "ch-1",
          draft: {
            name: "Dev",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
          },
        },
        actor,
      ),
    );

    const deferred = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred by guard",
          description: "Waiting for Google quota",
          channelId: "ch-1",
          startAt: "2026-12-25T10:00:00.000Z",
          tags: [AWAITING_MIXED_MODELS_TAG, "priority"],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const manual = await Effect.runPromise(
      h.board.create(
        {
          title: "Manual backlog",
          description: "Leave parked",
          channelId: "ch-1",
          startAt: h.now.toISOString(),
          tags: ["ideas"],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );

    await Effect.runPromise(h.board.processDue(h.now, () => true));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === deferred.id)?.released,
    ).toBe(false);
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === manual.id)?.released,
    ).toBe(false);

    h.limited.delete("a-helium");
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-1"));

    const afterMixed = h.board.snapshot({ personId: actor.id, name: actor.name }).cards;
    const releasedCard = afterMixed.find((c) => c.id === deferred.id);
    const manualCard = afterMixed.find((c) => c.id === manual.id);
    expect(releasedCard?.released).toBe(true);
    expect(releasedCard?.tags).toEqual(["priority"]);
    expect(releasedCard?.startAt).toBe(h.now.toISOString());
    expect(manualCard?.released).toBe(false);
    expect(manualCard?.tags).toEqual(["ideas"]);

    h.limited.set("a-helium", null);
    const secondDeferred = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred before toggle off",
          description: "Still single family",
          channelId: "ch-1",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await Effect.runPromise(h.board.processDue(h.now, () => true));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === secondDeferred.id)
        ?.released,
    ).toBe(false);

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "turn-off",
          channelId: "ch-1",
          draft: {
            name: "Dev",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
            requireMixedModelFamilies: false,
          },
          update: true,
        },
        actor,
      ),
    );
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-1"));
    const afterToggle = h.board.snapshot({ personId: actor.id, name: actor.name }).cards;
    expect(afterToggle.find((c) => c.id === secondDeferred.id)?.released).toBe(true);
    expect(afterToggle.find((c) => c.id === secondDeferred.id)?.tags).toEqual([]);
    expect(afterToggle.find((c) => c.id === manual.id)?.released).toBe(false);
  });

  it("does not release awaiting-mixed-models cards in deleted or archived channels", async () => {
    const h = await createHarness();
    const actor = { id: "owner-1", name: "Mike" };
    h.limited.set("a-helium", null);

    for (const id of ["ch-archived", "ch-deleted"]) {
      await Effect.runPromise(
        h.channels.command(
          {
            type: "save",
            operationId: `create-${id}`,
            channelId: id,
            draft: {
              name: id,
              title: "",
              instructions: "",
              members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
              leadAgentId: "a-opus",
            },
          },
          actor,
        ),
      );
    }

    const archivedCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Archived deferred",
          description: "Wait",
          channelId: "ch-archived",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const deletedCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Deleted deferred",
          description: "Wait",
          channelId: "ch-deleted",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );

    await Effect.runPromise(
      h.channels.command({ type: "archive", operationId: "archive-1", channelId: "ch-archived" }, actor),
    );
    h.channels.store.delete("ch-deleted");

    h.limited.delete("a-helium");
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals());
    await Effect.runPromise(h.board.processDue(h.now, () => true));

    const cards = h.board.snapshot({ personId: actor.id, name: actor.name }).cards;
    const archivedAfter = cards.find((c) => c.id === archivedCard.id);
    const deletedAfter = cards.find((c) => c.id === deletedCard.id);
    expect(archivedAfter?.released).toBe(false);
    expect(archivedAfter?.status).toBe("backlog");
    expect(archivedAfter?.tags).toEqual([AWAITING_MIXED_MODELS_TAG]);
    expect(deletedAfter?.released).toBe(false);
    expect(deletedAfter?.status).toBe("backlog");
    expect(deletedAfter?.tags).toEqual([AWAITING_MIXED_MODELS_TAG]);
  });

  it("triggers reconciliation on member additions, channel restore, and agent model/provider changes", async () => {
    const secondAnthropic = makeAgent("a-sonnet", "Second", "claude", "claude-sonnet-5-6");
    const h = await createHarness({
      agents: [
        makeAgent("a-opus", "Vladislava", "claude", "claude-opus-5-6"),
        secondAnthropic,
        makeAgent("a-helium", "Milena", "claude", "gemini-helium"),
      ],
    });
    const actor = { id: "owner-1", name: "Mike" };

    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-members",
          channelId: "ch-members",
          draft: {
            name: "Members",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }],
            leadAgentId: "a-opus",
          },
        },
        actor,
      ),
    );
    const memberCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Needs second member family",
          description: "Wait",
          channelId: "ch-members",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );

    // Rename without changing members or guard should not trigger reconciliation.
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "rename-members",
          channelId: "ch-members",
          draft: {
            name: "Members Renamed",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }],
            leadAgentId: "a-opus",
          },
          update: true,
        },
        actor,
      ),
    );
    expect(h.settingChanges).toEqual([]);

    // Adding a member from a second family triggers reconciliation and releases the card.
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "add-member-helium",
          channelId: "ch-members",
          draft: {
            name: "Members Renamed",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
          },
          update: true,
        },
        actor,
      ),
    );
    expect(h.settingChanges).toEqual(["ch-members"]);
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-members"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === memberCard.id)?.released,
    ).toBe(true);

    // Restoring an archived channel triggers reconciliation and releases when mixed families are available.
    h.limited.set("a-helium", null);
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-restore",
          channelId: "ch-restore",
          draft: {
            name: "Restore",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
          },
        },
        actor,
      ),
    );
    const restoreCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred before archive",
          description: "Wait",
          channelId: "ch-restore",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await Effect.runPromise(
      h.channels.command({ type: "archive", operationId: "archive-restore", channelId: "ch-restore" }, actor),
    );
    h.limited.delete("a-helium");
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-restore"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === restoreCard.id)?.released,
    ).toBe(false);

    await Effect.runPromise(
      h.channels.command({ type: "restore", operationId: "restore-1", channelId: "ch-restore" }, actor),
    );
    expect(h.settingChanges).toEqual(["ch-members", "ch-restore"]);
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-restore"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === restoreCard.id)?.released,
    ).toBe(true);

    // Agent provider/model switch enables mixed families and releases deferred card on reconciliation.
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-swap",
          channelId: "ch-swap",
          draft: {
            name: "Swap",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-sonnet" }],
            leadAgentId: "a-opus",
          },
        },
        actor,
      ),
    );
    const swapCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred until model change",
          description: "Wait",
          channelId: "ch-swap",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-swap"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === swapCard.id)?.released,
    ).toBe(false);

    h.agents[1] = { ...secondAnthropic, provider: "codex", model: "gpt-6.2-sol" };
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-swap"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === swapCard.id)?.released,
    ).toBe(true);

    // Same-provider model change (claude -> gemini-helium) also satisfies mixed families.
    h.agents[1] = secondAnthropic;
    const modelOnlyCard = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred until same-provider model change",
          description: "Wait",
          channelId: "ch-swap",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-swap"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === modelOnlyCard.id)?.released,
    ).toBe(false);

    h.agents[1] = { ...secondAnthropic, provider: "claude", model: "gemini-helium" };
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("ch-swap"));
    expect(
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((c) => c.id === modelOnlyCard.id)?.released,
    ).toBe(true);
  });
});

describe("model families of idle agents when a quota ends", () => {
  const minute = 60_000;
  const gates: UsageLimitGate[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.parse("2026-12-24T10:00:00.000Z") });
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const gate of gates.splice(0)) await Effect.runPromise(gate.dispose());
  });

  const reading = (usedPercent: number): ModelAccountUsage => ({
    limits: [
      {
        id: "quota",
        primary: null,
        secondary: {
          usedPercent,
          windowDurationMins: 10_080,
          resetsAt: Math.floor(Date.parse("2026-12-24T16:00:00.000Z") / 1_000),
        },
      },
    ],
  });

  async function gateFor(agents: AgentSummary[], usage: () => ModelAccountUsage, released: () => void = () => {}) {
    const root = await mkdtemp(join(tmpdir(), "openbot-mixed-models-gate-"));
    roots.push(root);
    const store = new AgentStore(root, root, new OpenBotDatabase(root));
    vi.spyOn(store, "list").mockImplementation(() => agents);
    const gate = new UsageLimitGate({
      store,
      hooks: {
        emit: () => {},
        emitRuntimeSnapshot: () => {},
        scheduleDrain: () => {},
        readUsage: () => Effect.sync(usage),
        held: () => Effect.void,
        waits: () => false,
        paused: () => Effect.void,
        released: () => Effect.sync(released),
        signInCoversAccount: () => false,
        readsUsage: () => true,
        offeredNoMore: () => {},
        sharedModels: () => [],
      },
    });
    gates.push(gate);
    return gate;
  }

  const team = () => [
    makeAgent("opus", "Vladislava", "claude", "claude-opus-5-6"),
    makeAgent("sonnet", "Mikhail", "claude", "claude-sonnet-5-6"),
    makeAgent("neon", "Aoife", "antigravity", "gemini-4-neon"),
    makeAgent("helium", "Milena", "antigravity", "gemini-helium"),
    makeAgent("carbon", "Nadia", "antigravity", "gemini-4-carbon"),
  ];
  const families = (agents: AgentSummary[], gate: UsageLimitGate, ids: string[]) =>
    channelModelFamilyAvailability({ members: ids.map((agentId) => ({ agentId })) }, agents, gate).availableFamilies;
  const quotaFailure = (gate: UsageLimitGate, agentId: string) =>
    gate.failed(agentId, null, null, false, false, false, null, false, true);

  it("counts out idle agents that share the Gemini quota, after the failed agent moves to a backup", async () => {
    const agents = team();
    const gate = await gateFor(agents, () => reading(100));
    quotaFailure(gate, "helium");
    const helium = expectDefined(agents[3], "helium");
    agents[3] = { ...helium, provider: "claude", model: "claude-opus-5-6" };

    expect(families(agents, gate, ["opus", "neon", "helium"])).toEqual(["anthropic"]);
    expect(families(agents, gate, ["opus", "carbon"])).toEqual(["anthropic", "google"]);
  });

  it("counts out idle Gemini agents when another agent reaches a held limit", async () => {
    const agents = team();
    const gate = await gateFor(agents, () => reading(100));
    const resetsAt = Math.floor(Date.now() / 1_000) + 3_600;
    await Effect.runPromise(gate.reached("helium", resetsAt));

    expect(gate.quotaHold("neon")).toEqual({ resetsAt });
    expect(families(agents, gate, ["opus", "neon"])).toEqual(["anthropic"]);
  });

  it("does not count out other Claude models or agents with a temporary provider error", async () => {
    const agents = team();
    const gate = await gateFor(agents, () => reading(100));
    quotaFailure(gate, "opus");
    gate.failed("neon");

    expect(families(agents, gate, ["opus", "neon"])).toEqual(["google"]);
    expect(families(agents, gate, ["sonnet", "neon"])).toEqual(["anthropic", "google"]);
  });

  it("checks the quota of a saved return model after a restart", async () => {
    const agents = team();
    const helium = expectDefined(agents[3], "helium");
    agents[3] = {
      ...helium,
      provider: "claude",
      model: "claude-opus-5-6",
      usageLimitReturn: { provider: "antigravity", model: "gemini-helium", reasoningEffort: "high" },
    };
    let used = 100;
    const gate = await gateFor(agents, () => reading(used));

    expect(families(agents, gate, ["opus", "neon"])).toEqual(["anthropic"]);
    await vi.advanceTimersByTimeAsync(minute);
    expect(families(agents, gate, ["opus", "neon"])).toEqual(["anthropic"]);
    used = 5;
    await vi.advanceTimersByTimeAsync(20 * minute);
    expect(families(agents, gate, ["opus", "neon"])).toEqual(["anthropic", "google"]);
  });

  it("keeps a parked card until the Gemini quota returns, then releases it", async () => {
    const agents = team();
    let used = 100;
    let reconcile: () => void = () => {};
    const gate = await gateFor(
      agents,
      () => reading(used),
      () => reconcile(),
    );
    const h = await createHarness({ agents, usageLimits: gate });
    const actor = h.localActor;
    const reconciles: Promise<void>[] = [];
    reconcile = () => reconciles.push(Effect.runPromise(h.board.reconcileMixedModelDeferrals()));
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-quota-channel",
          channelId: "quota",
          draft: {
            name: "Quota",
            title: "",
            instructions: "",
            members: [{ agentId: "opus" }, { agentId: "neon" }],
            leadAgentId: "opus",
          },
        },
        actor,
      ),
    );
    quotaFailure(gate, "helium");
    const card = await Effect.runPromise(
      h.board.create(
        {
          title: "Wait for Gemini",
          description: "",
          channelId: "quota",
          startAt: h.now.toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const isReleased = () =>
      h.board.snapshot({ personId: actor.id, name: actor.name }).cards.find((item) => item.id === card.id)?.released;

    await vi.advanceTimersByTimeAsync(60 * minute);
    await Promise.all(reconciles);
    expect(reconciles.length).toBeGreaterThan(0);
    expect(isReleased()).toBe(false);

    used = 5;
    await vi.advanceTimersByTimeAsync(16 * minute);
    await Promise.all(reconciles);
    expect(isReleased()).toBe(true);
  });

  it("auto-staggers multiple null-startAt deferred cards when releasing them together", async () => {
    const h = await createHarness();
    const actor = h.localActor;
    h.limited.set("a-helium", null);
    await Effect.runPromise(
      h.channels.command(
        {
          type: "save",
          operationId: "create-batch-defer",
          channelId: "batch-ch",
          draft: {
            name: "Batch",
            title: "",
            instructions: "",
            members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
            leadAgentId: "a-opus",
          },
        },
        actor,
      ),
    );
    const first = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred one",
          description: "",
          channelId: "batch-ch",
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const second = await Effect.runPromise(
      h.board.create(
        {
          title: "Deferred two",
          description: "",
          channelId: "batch-ch",
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    expect(first.startAt).toBeNull();
    expect(second.startAt).toBeNull();

    h.limited.delete("a-helium");
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals("batch-ch"));

    const cards = h.board.snapshot({ personId: actor.id, name: actor.name }).cards;
    const releasedOne = cards.find((card) => card.id === first.id);
    const releasedTwo = cards.find((card) => card.id === second.id);
    expect(releasedOne?.released).toBe(true);
    expect(releasedTwo?.released).toBe(true);
    expect(releasedOne?.startAt).toBe(h.now.toISOString());
    expect(releasedTwo?.startAt).toBe(new Date(h.now.getTime() + 90 * minute).toISOString());
  });

  it("staggers null-startAt deferred cards past earlier explicit-startAt cards released in the same pass", async () => {
    const h = await createHarness();
    const actor = h.localActor;
    h.limited.set("a-helium", null);
    for (const [channelId, name] of [
      ["mixed-batch-other", "MixedBatchOther"],
      ["mixed-batch-main", "MixedBatchMain"],
    ] as const) {
      await Effect.runPromise(
        h.channels.command(
          {
            type: "save",
            operationId: `create-${channelId}`,
            channelId,
            draft: {
              name,
              title: "",
              instructions: "",
              members: [{ agentId: "a-opus" }, { agentId: "a-helium" }],
              leadAgentId: "a-opus",
            },
          },
          actor,
        ),
      );
    }
    const firstNullOther = await Effect.runPromise(
      h.board.create(
        {
          title: "First null other channel",
          description: "",
          channelId: "mixed-batch-other",
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const middleExplicitMain = await Effect.runPromise(
      h.board.create(
        {
          title: "Middle explicit main channel",
          description: "",
          channelId: "mixed-batch-main",
          startAt: new Date(h.now.getTime() - 10 * minute).toISOString(),
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );
    const thirdNullMain = await Effect.runPromise(
      h.board.create(
        {
          title: "Third null main channel",
          description: "",
          channelId: "mixed-batch-main",
          tags: [AWAITING_MIXED_MODELS_TAG],
          released: false,
        },
        { personId: actor.id, name: actor.name },
      ),
    );

    h.limited.delete("a-helium");
    await Effect.runPromise(h.board.reconcileMixedModelDeferrals());

    const cards = h.board.snapshot({ personId: actor.id, name: actor.name }).cards;
    const c1 = cards.find((card) => card.id === firstNullOther.id);
    const c2 = cards.find((card) => card.id === middleExplicitMain.id);
    const c3 = cards.find((card) => card.id === thirdNullMain.id);
    expect(c1?.startAt).toBe(h.now.toISOString());
    expect(c2?.startAt).toBe(new Date(h.now.getTime() - 10 * minute).toISOString());
    expect(c3?.startAt).toBe(new Date(h.now.getTime() + 90 * minute).toISOString());
  });
});

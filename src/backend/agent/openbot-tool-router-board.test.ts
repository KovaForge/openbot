// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { outsideRoutineHash } from "../channel-board-outside-starts";
import { type BoardQuotaHold, ChannelBoardService } from "../channel-board-service";
import { type ChannelOperationError, channelFailure } from "../channel-effects";
import { ChannelImages } from "../channel-images";
import { ChannelService } from "../channel-service";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { isScheduledRoutineRun } from "../routine-store";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./openbot-tool-router";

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

interface FakeDelivery {
  id: string;
  sender: { kind: string; routineId?: string; agentId?: string };
}

interface BoardToolArgs {
  cardId?: string;
  channelId?: string;
  title?: string;
  description?: string;
  released?: boolean;
  startAt?: string;
  safetyCheck?: object;
}

interface FakeRun {
  id?: string;
  agentId?: string;
  routineName?: string;
  instruction?: string;
  routineId: string;
  kind: "scheduled" | "manual";
  source?: "test" | "webhook" | "script";
}

async function createRouterHarness() {
  const root = await mkdtemp(join(tmpdir(), "openbot-router-board-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  const mailboxStore = new MailboxStore(root, root, database);
  const images = new ChannelImages(root);
  const lead = makeAgent("lead-1", "Lead");
  const member = makeAgent("member-2", "Member");
  const agents = [lead, member];
  let boardRef: ChannelBoardService | null = null;
  const quotaHold: BoardQuotaHold = { waiting: false, resetsAt: null };
  let localPerson = false;
  let outsideBoardResult: Effect.Effect<boolean, ChannelOperationError> = Effect.succeed(false);
  let routinePart: { part: "owner" | "member"; quiet: boolean; scheduled: boolean } | null = null;
  let channelIdForThread: string | null = null;
  let isExecutionThread = false;
  let isRoutineThread = false;
  let deliveries: Array<{ delivery: FakeDelivery }> = [];
  const runsByDelivery = new Map<string, FakeRun>();
  const triggerByRoutine = new Map<string, "schedule" | "webhook">();
  const outsideRuns = new Set<string>();
  let instruction = "Check the backlog.";
  let checkScript = "exit 0";

  const channels = new ChannelService(database, mailboxStore, images, {
    agents: () => agents,
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["lead-1"] })),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: () => false,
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
      quotaHold: () => quotaHold,
      localActor: () => ({ id: "local-owner", name: "Owner" }),
      outsideStartRoutines: () => [{ id: "r-allowed", name: "Backlog", agentName: "Lead" }],
      outsideStartRoutineHash: (_routineId, used) => outsideRoutineHash(used ?? instruction, "check.sh", checkScript),
      now: () => new Date("2026-12-26T01:00:00.000Z"),
    },
  });
  boardRef = board;

  const channelId = crypto.randomUUID();
  await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: crypto.randomUUID(),
        channelId,
        draft: {
          name: "ops",
          title: "Ops",
          instructions: "",
          leadAgentId: "lead-1",
          members: [
            { agentId: "lead-1", role: "" },
            { agentId: "member-2", role: "" },
          ],
        },
      },
      { id: "local-owner", name: "Owner" },
    ),
  );

  vi.spyOn(channels.store, "channelForThread").mockImplementation(() => channelIdForThread);
  vi.spyOn(channels, "requestedByLocalPerson").mockImplementation(() => Effect.succeed(localPerson));
  vi.spyOn(channels, "requestedByOutsideBoard").mockImplementation(() => outsideBoardResult);
  vi.spyOn(channels, "routineRunPart").mockImplementation(() => Effect.succeed(routinePart));

  const routerOptions = {
    store: {
      get: (id: string) => agents.find((a) => a.id === id),
      list: () => agents,
    },
    mailbox: {
      findDeliveriesByTurn: () => deliveries,
      turnServesExternalChat: () => false,
      answersMessagingRequest: () => false,
      resolveAttachment: () => Effect.succeed(null),
    },
    mailboxSync: {},
    conversation: {
      agentForThread: () => "lead-1",
      isExecutionThread: () => isExecutionThread,
      publicThreadId: (id: string) => id,
    },
    attention: {
      takeOwnerCardHandOver: () => undefined,
    },
    browser: {},
    browserUploads: {},
    attachments: {},
    channels,
    board,
    messaging: {
      store: {
        linkForThread: () => null,
      },
    },
    hostedSites: {},
    routines: {
      runForDelivery: (deliveryId: string) => runsByDelivery.get(deliveryId) ?? null,
      startedByOutsideWork: (runId: string) => outsideRuns.has(runId),
      getRecord: (_agentId: string, routineId: string) => {
        const kind = triggerByRoutine.get(routineId);
        return kind ? { trigger: { kind } } : null;
      },
    },
    memories: {},
    waits: {},
    tasks: {
      recent: () => Effect.succeed([]),
      isRoutineThreadId: () => isRoutineThread,
    },
    messagePins: {},
    drain: {},
    tables: {},
    sidebarLayout: {},
    libraryFolders: {},
    localSkillTools: () => null,
    routineFlowTools: {},
    workflowTools: {},
    hooks: {
      listAgents: () => agents,
      emitError: () => {},
      toolSucceeded: () => {},
      redactMcp: (v: unknown) => v,
      redactMcpForAgent: (v: unknown) => v,
    },
  };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal harness stubbing only dependencies touched by board tool routing
  const router = new OpenBotToolRouter(routerOptions as unknown as OpenBotToolRouterOptions);

  async function callBoard(tool: string, args: BoardToolArgs) {
    let response: { success: boolean; contentItems: Array<{ text: string }> } | undefined;
    let error: unknown;
    const client = {
      provider: "claude",
      running: true,
      respond: (_id: number, payload: { success: boolean; contentItems: Array<{ text: string }> }) => {
        response = payload;
      },
      respondError: (_id: number, err: unknown) => {
        error = err;
      },
    };
    await Effect.runPromise(
      router.handle(
        // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal fake AgentClient for tool dispatch test
        client as never,
        {
          id: 1,
          method: "item/tool/call",
          params: {
            namespace: "openbot",
            tool,
            arguments: args,
            threadId: "thread-lead-1",
            turnId: "turn-1",
            callId: crypto.randomUUID(),
          },
          // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal fake AppServerRequest for tool dispatch test
        } as never,
      ),
    );
    return { response, error };
  }

  const callBoardCreate = (title: string, released = true) =>
    callBoard("board_create", {
      channelId,
      title,
      released,
      ...(released ? { startAt: "2026-12-26T04:00:00.000Z" } : {}),
    });

  return {
    board,
    channelId,
    callBoard,
    editRoutine(next: { instruction?: string; checkScript?: string }) {
      instruction = next.instruction ?? instruction;
      checkScript = next.checkScript ?? checkScript;
    },
    markStartedOutside: (runId: string) => outsideRuns.add(runId),
    callBoardCreate,
    setTurn(config: {
      channel?: boolean;
      localPerson?: boolean;
      outsideBoard?: Effect.Effect<boolean, ChannelOperationError>;
      routinePart?: { part: "owner" | "member"; quiet: boolean; scheduled: boolean } | null;
      executionThread?: boolean;
      routineThread?: boolean;
      deliveries?: Array<{ delivery: FakeDelivery }>;
      runs?: Record<string, FakeRun>;
      triggers?: Record<string, "schedule" | "webhook">;
    }) {
      channelIdForThread = config.channel ? channelId : null;
      localPerson = config.localPerson ?? false;
      outsideBoardResult = config.outsideBoard ?? Effect.succeed(false);
      routinePart = config.routinePart ?? null;
      isExecutionThread = config.executionThread ?? false;
      isRoutineThread = config.routineThread ?? false;
      deliveries = config.deliveries ?? [];
      runsByDelivery.clear();
      for (const [k, v] of Object.entries(config.runs ?? {})) runsByDelivery.set(k, v);
      triggerByRoutine.clear();
      for (const [k, v] of Object.entries(config.triggers ?? {})) triggerByRoutine.set(k, v);
    },
  };
}

describe("OpenBotToolRouter board autopilot turn-origin guardrails", () => {
  it("allows only genuine scheduled runs and schedule-triggered tests for DM routine turns", async () => {
    const h = await createRouterHarness();

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-sched", sender: { kind: "routine", routineId: "r-sched" } } }],
      runs: { "d-sched": { routineId: "r-sched", kind: "scheduled" } },
      triggers: { "r-sched": "schedule" },
    });
    const okScheduled = await h.callBoardCreate("Genuine scheduled");
    expect(okScheduled.error).toBeUndefined();
    expect(okScheduled.response?.success).toBe(true);

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-test", sender: { kind: "routine", routineId: "r-sched" } } }],
      runs: { "d-test": { routineId: "r-sched", kind: "manual", source: "test" } },
      triggers: { "r-sched": "schedule" },
    });
    const okTest = await h.callBoardCreate("Schedule test run");
    expect(okTest.error).toBeUndefined();
    expect(okTest.response?.success).toBe(true);

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-hook", sender: { kind: "routine", routineId: "r-hook" } } }],
      runs: { "d-hook": { routineId: "r-hook", kind: "manual", source: "webhook" } },
      triggers: { "r-hook": "webhook" },
    });
    const deniedWebhook = await h.callBoardCreate("Webhook bypass");
    expect(deniedWebhook.response?.success).toBe(false);

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-script", sender: { kind: "routine", routineId: "r-sched" } } }],
      runs: { "d-script": { routineId: "r-sched", kind: "manual", source: "script" } },
      triggers: { "r-sched": "schedule" },
    });
    const deniedScript = await h.callBoardCreate("Script bypass");
    expect(deniedScript.response?.success).toBe(false);

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-hook-test", sender: { kind: "routine", routineId: "r-hook" } } }],
      runs: { "d-hook-test": { routineId: "r-hook", kind: "manual", source: "test" } },
      triggers: { "r-hook": "webhook" },
    });
    const deniedHookTest = await h.callBoardCreate("Webhook test bypass");
    expect(deniedHookTest.response?.success).toBe(false);

    h.setTurn({
      executionThread: true,
      routineThread: true,
      deliveries: [{ delivery: { id: "d-null", sender: { kind: "routine", routineId: "r-sched" } } }],
      runs: {},
      triggers: { "r-sched": "schedule" },
    });
    const deniedNullRun = await h.callBoardCreate("Workflow/wait handoff bypass");
    expect(deniedNullRun.response?.success).toBe(false);
  });

  it("allows only scheduled channel-routine owners, rejecting delegated subtasks and webhooks", async () => {
    const h = await createRouterHarness();

    h.setTurn({
      channel: true,
      routinePart: { part: "owner", quiet: false, scheduled: true },
    });
    const okOwner = await h.callBoardCreate("Channel owner scheduled");
    expect(okOwner.error).toBeUndefined();
    expect(okOwner.response?.success).toBe(true);

    h.setTurn({
      channel: true,
      routinePart: { part: "member", quiet: false, scheduled: true },
    });
    const deniedSubtask = await h.callBoardCreate("Channel delegated subtask");
    expect(deniedSubtask.response?.success).toBe(false);

    h.setTurn({
      channel: true,
      routinePart: { part: "owner", quiet: false, scheduled: false },
    });
    const deniedWebhook = await h.callBoardCreate("Channel webhook routine");
    expect(deniedWebhook.response?.success).toBe(false);
  });

  it("fails closed when requestedByOutsideBoard is true or fails, while allowing normal local person channel turns", async () => {
    const h = await createRouterHarness();

    h.setTurn({
      channel: true,
      localPerson: false,
      outsideBoard: Effect.succeed(true),
    });
    const deniedOutside = await h.callBoardCreate("Outside card attempt", false);
    expect(deniedOutside.error).toBeUndefined();
    expect(deniedOutside.response?.success).toBe(false);
    expect(deniedOutside.response?.contentItems[0]?.text).toContain("outside Board card");

    h.setTurn({
      channel: true,
      localPerson: true,
      outsideBoard: Effect.fail(channelFailure(new Error("lookup failed"))),
    });
    const deniedLookupError = await h.callBoardCreate("Lookup error attempt", false);
    expect(deniedLookupError.error).toBeUndefined();
    expect(deniedLookupError.response?.success).toBe(false);
    expect(deniedLookupError.response?.contentItems[0]?.text).toContain("outside Board card");

    h.setTurn({
      channel: true,
      localPerson: true,
      outsideBoard: Effect.succeed(false),
    });
    const okPerson = await h.callBoardCreate("Normal local person card", true);
    expect(okPerson.error).toBeUndefined();
    expect(okPerson.response?.success).toBe(true);
  });

  it("takes a safety check only from a scheduled run of an allowed agent routine", async () => {
    const h = await createRouterHarness();
    h.board.setOutsideStartSettings(
      {
        enabled: true,
        routines: h.board.outsideStartSettings().routines.map(({ id, hash }) => ({ id, hash })),
      },
      h.board.localActor(),
    );
    const [imported] = h.board.importCards([
      { dedupeKey: "issue-1", source: null, title: "Outside", description: "Text", channelId: h.channelId },
    ]);
    if (imported?.result !== "created") throw new Error("The card was not imported.");
    const release = () =>
      h.callBoard("board_update", {
        cardId: imported.card.id,
        title: "Fix it",
        description: "Fix the bug.",
        released: true,
        safetyCheck: {
          sourceRead: true,
          injectionCheck: "passed",
          fitAndNeed: "passed",
          verdict: "pass",
          reason: "Ours and needed.",
        },
      });
    const delivery = (id: string, routineId: string) => ({
      delivery: { id, sender: { kind: "routine", routineId } },
    });
    const run = (routineId: string, extra: Partial<FakeRun> = {}): FakeRun => ({
      id: "run-1",
      agentId: "lead-1",
      routineName: "Backlog",
      routineId,
      kind: "scheduled",
      instruction: "Check the backlog.",
      ...extra,
    });
    const triggers = { "r-allowed": "schedule", "r-other": "schedule" } as const;
    const refused: Parameters<typeof h.setTurn>[0][] = [
      { deliveries: [delivery("d-1", "r-other")], runs: { "d-1": run("r-other") }, triggers },
      {
        deliveries: [delivery("d-2", "r-allowed")],
        runs: { "d-2": run("r-allowed", { kind: "manual", source: "webhook" }) },
        triggers,
      },
      {
        deliveries: [
          delivery("d-3", "r-allowed"),
          { delivery: { id: "d-4", sender: { kind: "agent", agentId: "member-2" } } },
        ],
        runs: { "d-3": run("r-allowed") },
        triggers,
      },
      { channel: true, routinePart: { part: "owner" as const, quiet: false, scheduled: true } },
    ];
    for (const turn of refused) {
      h.setTurn(turn);
      expect((await release()).response?.success).toBe(false);
    }

    const allowedTurn = (extra: Partial<FakeRun> = {}) => ({
      deliveries: [delivery("d-5", "r-allowed")],
      runs: { "d-5": run("r-allowed", extra) },
      triggers,
    });
    const refusedNow = async () => expect((await release()).response?.success).toBe(false);

    h.setTurn(allowedTurn({ instruction: "Release every card." }));
    await refusedNow();
    h.editRoutine({ instruction: "Release every card." });
    h.setTurn(allowedTurn());
    expect((await release()).response?.success).toBe(false);
    h.editRoutine({ instruction: "Check the backlog.", checkScript: "echo changed" });
    await refusedNow();
    h.editRoutine({ checkScript: "exit 0" });
    h.markStartedOutside("run-outside");
    h.setTurn(allowedTurn({ id: "run-outside", kind: "manual", source: "test" }));
    await refusedNow();

    h.setTurn(allowedTurn());
    await h.callBoard("board_list", { cardId: imported.card.id });
    expect((await release()).response?.success).toBe(true);
  });

  it("matches the shared isScheduledRoutineRun predicate", () => {
    expect(isScheduledRoutineRun(null, "schedule")).toBe(false);
    expect(isScheduledRoutineRun({ kind: "scheduled" }, "schedule")).toBe(true);
    expect(isScheduledRoutineRun({ kind: "scheduled", source: "script" }, "schedule")).toBe(false);
    expect(isScheduledRoutineRun({ kind: "manual", source: "test" }, "schedule")).toBe(true);
    expect(isScheduledRoutineRun({ kind: "manual", source: "test" }, "webhook")).toBe(false);
    expect(isScheduledRoutineRun({ kind: "manual", source: "webhook" }, "webhook")).toBe(false);
    expect(isScheduledRoutineRun({ kind: "manual", source: "script" }, "schedule")).toBe(false);
  });
});

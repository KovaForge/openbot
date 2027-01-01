import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentModelChoice, AgentSummary, RoutineModelChoice } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentStore } from "../agent-store";
import { AgentWaitStore } from "../agent-waits/agent-wait-store";
import { AgentWaits } from "../agent-waits/agent-waits";
import { runCauseEffect } from "../effect-boundary";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { OPENBOT_DYNAMIC_TOOLS, OPENBOT_TOOL_DEFINITIONS } from "../openbot-tools";
import { workspaceOnlyRefusedText } from "../process-confinement";
import type { DynamicToolCallParams } from "../protocol";
import { RoutineTimer } from "../routine-timer";
import { routineModelZodSchema } from "../routine-tool-schema";
import { ConversationRuntime } from "./conversation-runtime";
import { RoutineModels } from "./routine-models";
import { type RoutineHooks, RoutineScheduler } from "./routine-scheduler";
import { toolGuidance } from "./tool-guidance";

const DAILY_SCHEDULE = { kind: "daily", time: "09:00" } as const;
const GROK_MODEL: RoutineModelChoice = {
  provider: "grok",
  model: "grok-4",
  reasoningEffort: "low",
};
const CODEX_MODEL: RoutineModelChoice = {
  provider: "codex",
  model: "gpt-5.4",
  providerAccountId: "a0123456789abcdef",
  reasoningEffort: "medium",
};

const savedRoutineResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  active: z.boolean(),
  model: routineModelZodSchema,
});

const listRoutinesResultSchema = z.object({
  routines: z.array(z.object({ id: z.string(), model: routineModelZodSchema })),
  webhookRoutines: z.array(z.object({ routineId: z.string(), model: routineModelZodSchema })),
});

interface Harness {
  agent: AgentSummary;
  otherAgent: AgentSummary;
  workspaceAgent: AgentSummary;
  models: RoutineModels;
  scheduler: RoutineScheduler;
  changedAgents: string[];
  mayTryRefusedCalls: Array<{ agentId: string; provider: string; model: string; chosenAt: number }>;
  callTool(
    tool: string,
    args: DynamicToolCallParams["arguments"],
    options?: { senderAgentId?: string; byPerson?: boolean },
  ): Promise<{ success: boolean; raw: unknown; text: string }>;
  close(): void;
}

const harnesses: Harness[] = [];
const tempRoots: string[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.close();
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function schemaProperties(inputSchema: unknown): ReadonlySet<string> {
  if (!isDynamicRecord(inputSchema) || !isDynamicRecord(inputSchema.properties)) return new Set();
  return new Set(Object.keys(inputSchema.properties));
}

async function createHarness(options: { withModels?: boolean } = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), "openbot-routine-model-tools-"));
  tempRoots.push(root);
  const state = join(root, "state");
  const database = new OpenBotDatabase(state);
  const store = new AgentStore(state, join(root, "home"), database);
  const mailbox = new MailboxStore(state, store.sharedRoot, database);
  await runCauseEffect(store.initialize());
  await runCauseEffect(mailbox.initialize());
  const agent = await runCauseEffect(
    store.createAgent({ name: "Vladislava", description: "Lead", avatarSeed: "vlad", avatarHue: null }),
  );
  const otherAgent = await runCauseEffect(
    store.createAgent({ name: "Milena", description: "Builder", avatarSeed: "milena", avatarHue: null }),
  );
  const createdWorkspace = await runCauseEffect(
    store.createAgent({ name: "Confined", description: "Workspace only", avatarSeed: "confined", avatarHue: null }),
  );
  const workspaceAgent = await runCauseEffect(store.updateAgent({ agentId: createdWorkspace.id, access: "workspace" }));

  const conversation = new ConversationRuntime(
    store,
    () => {},
    () => store.list(),
  );
  const offeredKeys = new Set([
    "grok:grok-4:default",
    "codex:gpt-5.4:a0123456789abcdef",
    "claude:claude-sonnet-4-6:default",
  ]);
  const changedAgents: string[] = [];
  const mayTryRefusedCalls: Array<{ agentId: string; provider: string; model: string; chosenAt: number }> = [];
  const models = new RoutineModels({
    database,
    hooks: {
      agent: (agentId) => store.get(agentId),
      allowed: (target, choice) => !(target.access === "workspace" && choice.provider === "grok"),
      backupOrder: (target) => target.backupModels?.order ?? [],
      offeredAccount: (choice: AgentModelChoice) => {
        const accountId = choice.providerAccountId ?? "default";
        return offeredKeys.has(`${choice.provider}:${choice.model}:${accountId}`) ? accountId : undefined;
      },
      held: () => false,
      mayTryRefused: (target, choice, chosenAt) => {
        mayTryRefusedCalls.push({ agentId: target.id, provider: choice.provider, model: choice.model, chosenAt });
        return true;
      },
      ready: () => true,
      account: (_target, choice) => choice,
      effort: (_choice, wanted) => wanted,
      changed: (agentId) => changedAgents.push(agentId),
    },
  });

  const idle = () => false;
  const ignore = () => {};
  const waits = new AgentWaits({
    mailbox,
    hooks: {
      hasRoutine: () => true,
      ownsRoutine: () => true,
      isSideThread: idle,
      wokenWaitClosed: () => null,
      requireKnownAgent: ignore,
      emit: ignore,
    },
    store: new AgentWaitStore({ database }),
  });
  const hooks: RoutineHooks = {
    listAgents: () => store.list(),
    excludedAgents: () => new Set(),
    redactMcp: redactText,
    awaitsRecovery: idle,
    continuedRunEnded: ignore,
    hasOwnModel: (agentId, routineId) => {
      const target = store.get(agentId);
      return target !== undefined && models.runsOwnModel(target, routineId);
    },
    waitsForBackup: idle,
    archiveFinishedRoutine: ignore,
    endNoticeShown: () => Effect.void,
    usageLimited: idle,
    emit: ignore,
    emitQueue: ignore,
    emitError: ignore,
    syncMailboxMessages: ignore,
    queueHold: () => null,
    scheduleDrain: ignore,
    endStarts: () => undefined,
    releaseStarts: ignore,
    reportThreadHasRoom: () => true,
    openReportThread: () => true,
    interrupt: () => Effect.void,
    waitThread: () => null,
    routineThread: () => null,
    routineDeleted: () => Effect.void,
    runCheckScript: () => Effect.succeed({ kind: "wake", scriptName: "check.sh" }),
    forkRun: (work) => {
      Effect.runFork(work);
    },
  };
  const timer = new RoutineTimer(() => [], idle, hooks.emitError);
  const scheduler = new RoutineScheduler({
    store,
    mailbox,
    conversation,
    waits,
    timer,
    hooks,
    ...(options.withModels === false ? {} : { models }),
    timezone: () => "UTC",
  });

  const harness: Harness = {
    agent,
    otherAgent,
    workspaceAgent,
    models,
    scheduler,
    changedAgents,
    mayTryRefusedCalls,
    async callTool(tool, args, callOptions = {}) {
      const result = await runCauseEffect(
        scheduler.handleTool(
          {
            threadId: "routine-model-thread",
            turnId: "routine-model-turn",
            callId: crypto.randomUUID(),
            namespace: "openbot",
            tool,
            arguments: args,
          },
          callOptions.senderAgentId ?? agent.id,
          () => callOptions.byPerson ?? false,
          () => "not_person",
        ),
      );
      if (!result) throw new Error(`Tool ${tool} was not handled.`);
      const text = result.contentItems[0]?.text ?? "";
      let raw: unknown = null;
      try {
        raw = JSON.parse(text);
      } catch {
        raw = null;
      }
      return { success: result.success, raw, text };
    },
    close() {
      timer.dispose();
      conversation.dispose();
      database.close();
    },
  };
  harnesses.push(harness);
  return harness;
}

describe("routine tool model exposure", () => {
  it("advertises model on create_routine and update_routine schemas and routine guidance", () => {
    const createDef = OPENBOT_TOOL_DEFINITIONS.find((tool) => tool.name === "create_routine");
    const updateDef = OPENBOT_TOOL_DEFINITIONS.find((tool) => tool.name === "update_routine");
    const listDef = OPENBOT_TOOL_DEFINITIONS.find((tool) => tool.name === "list_routines");
    expect(createDef?.shape.model).toBeDefined();
    expect(updateDef?.shape.model).toBeDefined();
    expect(listDef?.description).toContain("model");

    const dynamicCreate = OPENBOT_DYNAMIC_TOOLS.tools.find((tool) => tool.name === "create_routine");
    const dynamicUpdate = OPENBOT_DYNAMIC_TOOLS.tools.find((tool) => tool.name === "update_routine");
    expect(schemaProperties(dynamicCreate?.inputSchema).has("model")).toBe(true);
    expect(schemaProperties(dynamicUpdate?.inputSchema).has("model")).toBe(true);
    expect(toolGuidance("openbot", "update_routine").join("\n")).toContain("model");
  });

  it("lists routines with null when unset and includes saved per-routine model overrides for schedule and webhook routines", async () => {
    const h = await createHarness();
    const defaultRoutine = h.scheduler.create({
      agentId: h.agent.id,
      name: "Default model check",
      instruction: "Check status.",
      active: true,
      timezone: "UTC",
      schedule: DAILY_SCHEDULE,
    });
    const customRoutine = h.scheduler.create({
      agentId: h.agent.id,
      name: "Grok routine",
      instruction: "Check outstanding human actions.",
      active: true,
      timezone: "UTC",
      schedule: DAILY_SCHEDULE,
    });
    h.models.set({ agentId: h.agent.id, routineId: customRoutine.id, model: GROK_MODEL });

    const webhookRoutine = h.scheduler.saveRecord(h.agent.id, undefined, {
      name: "Webhook routine",
      instruction: "Handle webhook.",
      active: true,
      timezone: "UTC",
      trigger: { kind: "webhook", eventType: "issue.opened", filters: [], secretCiphertext: "test-ciphertext" },
    });
    h.models.set({ agentId: h.agent.id, routineId: webhookRoutine.id, model: CODEX_MODEL });

    const listed = await h.callTool("list_routines", {});
    expect(listed.success).toBe(true);
    const parsedList = listRoutinesResultSchema.parse(listed.raw);
    expect(parsedList.routines.find((entry) => entry.id === defaultRoutine.id)?.model).toBeNull();
    expect(parsedList.routines.find((entry) => entry.id === customRoutine.id)?.model).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
    expect(parsedList.webhookRoutines.find((entry) => entry.routineId === webhookRoutine.id)?.model).toEqual(
      CODEX_MODEL,
    );

    const single = await h.callTool("list_routines", { routineId: customRoutine.id });
    expect(single.success).toBe(true);
    const parsedSingle = listRoutinesResultSchema.parse(single.raw);
    expect(parsedSingle.routines).toHaveLength(1);
    expect(parsedSingle.routines[0]?.model).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
  });

  it("creates routines with optional model, supports null, and rolls back nothing when model validation fails", async () => {
    const h = await createHarness();
    const withModel = await h.callTool(
      "create_routine",
      {
        name: "Cheap check",
        instruction: "Check human actions.",
        schedule: DAILY_SCHEDULE,
        model: GROK_MODEL,
      },
      { byPerson: true },
    );
    expect(withModel.success).toBe(true);
    const created = savedRoutineResultSchema.parse(withModel.raw);
    expect(created.model).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
    expect(h.models.choice(created.id)).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
    expect(h.changedAgents).toContain(h.agent.id);

    const withNull = await h.callTool("create_routine", {
      name: "Default null check",
      instruction: "Use default model.",
      schedule: DAILY_SCHEDULE,
      model: null,
    });
    expect(withNull.success).toBe(true);
    const createdNull = savedRoutineResultSchema.parse(withNull.raw);
    expect(createdNull.model).toBeNull();
    expect(h.models.choice(createdNull.id)).toBeNull();

    const unavailable = await h.callTool("create_routine", {
      name: "Should not exist",
      instruction: "Never saved.",
      schedule: DAILY_SCHEDULE,
      model: { provider: "grok", model: "grok-missing" },
    });
    expect(unavailable.success).toBe(false);
    expect(unavailable.text).toContain(sourceText("error.agent.modelUnavailable"));
    expect(h.scheduler.list(h.agent.id).some((routine) => routine.name === "Should not exist")).toBe(false);

    const badKey = await h.callTool("create_routine", {
      name: "Extra key routine",
      instruction: "Never saved.",
      schedule: DAILY_SCHEDULE,
      model: { provider: "grok", model: "grok-4", extraField: true },
    });
    expect(badKey.success).toBe(false);
    expect(badKey.text).toContain("Unexpected routine model argument: extraField.");
    expect(h.scheduler.list(h.agent.id).some((routine) => routine.name === "Extra key routine")).toBe(false);

    const badType = await h.callTool("create_routine", {
      name: "String model routine",
      instruction: "Never saved.",
      schedule: DAILY_SCHEDULE,
      model: "grok-4",
    });
    expect(badType.success).toBe(false);
    expect(badType.text).toContain(sourceText("error.agent.modelUnavailable"));
    expect(h.scheduler.list(h.agent.id).some((routine) => routine.name === "String model routine")).toBe(false);
  });

  it("updates, preserves, and clears routine models via update_routine without partial mutations on error", async () => {
    const h = await createHarness();
    const createdRes = await h.callTool("create_routine", {
      name: "Morning check",
      instruction: "Run morning check.",
      schedule: DAILY_SCHEDULE,
    });
    expect(createdRes.success).toBe(true);
    const created = savedRoutineResultSchema.parse(createdRes.raw);
    const routineId = created.id;
    expect(created.model).toBeNull();

    const setOnly = await h.callTool("update_routine", { routineId, model: GROK_MODEL }, { byPerson: true });
    expect(setOnly.success).toBe(true);
    expect(savedRoutineResultSchema.parse(setOnly.raw).model).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
    expect(h.models.choice(routineId)).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });

    const renamed = await h.callTool("update_routine", { routineId, name: "Renamed check" });
    expect(renamed.success).toBe(true);
    const renamedParsed = savedRoutineResultSchema.parse(renamed.raw);
    expect(renamedParsed.name).toBe("Renamed check");
    expect(renamedParsed.model).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });
    expect(h.models.choice(routineId)).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });

    const failedCombined = await h.callTool("update_routine", {
      routineId,
      name: "Must not rename",
      model: { provider: "codex", model: "missing-model" },
    });
    expect(failedCombined.success).toBe(false);
    expect(failedCombined.text).toContain(sourceText("error.agent.modelUnavailable"));
    expect(h.scheduler.list(h.agent.id).find((routine) => routine.id === routineId)?.name).toBe("Renamed check");
    expect(h.models.choice(routineId)).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });

    const switched = await h.callTool("update_routine", {
      routineId,
      active: false,
      model: CODEX_MODEL,
    });
    expect(switched.success).toBe(true);
    const switchedParsed = savedRoutineResultSchema.parse(switched.raw);
    expect(switchedParsed.active).toBe(false);
    expect(switchedParsed.model).toEqual(CODEX_MODEL);
    expect(h.models.choice(routineId)).toEqual(CODEX_MODEL);

    const cleared = await h.callTool("update_routine", { routineId, model: null });
    expect(cleared.success).toBe(true);
    expect(savedRoutineResultSchema.parse(cleared.raw).model).toBeNull();
    expect(h.models.choice(routineId)).toBeNull();

    const listed = await h.callTool("list_routines", { routineId });
    expect(listed.success).toBe(true);
    expect(listRoutinesResultSchema.parse(listed.raw).routines[0]?.model).toBeNull();
  });

  it("enforces agentId ownership, workspace-only restrictions, webhook separation, and unwired fail-closed checks", async () => {
    const h = await createHarness();
    const otherCreated = await h.callTool("create_routine", {
      agentId: h.otherAgent.id,
      name: "Other routine",
      instruction: "Other agent check.",
      schedule: DAILY_SCHEDULE,
      model: GROK_MODEL,
    });
    expect(otherCreated.success).toBe(true);
    const otherRoutineId = savedRoutineResultSchema.parse(otherCreated.raw).id;

    const listedOther = await h.callTool("list_routines", { agentId: h.otherAgent.id });
    expect(listedOther.success).toBe(true);
    expect(listRoutinesResultSchema.parse(listedOther.raw).routines[0]).toMatchObject({
      id: otherRoutineId,
      model: {
        provider: "grok",
        model: "grok-4",
        providerAccountId: "default",
        reasoningEffort: "low",
      },
    });

    const wrongOwnerUpdate = await h.callTool("update_routine", {
      routineId: otherRoutineId,
      model: null,
    });
    expect(wrongOwnerUpdate.success).toBe(false);
    expect(h.models.choice(otherRoutineId)).toEqual({
      provider: "grok",
      model: "grok-4",
      providerAccountId: "default",
      reasoningEffort: "low",
    });

    const unknownAgent = await h.callTool("update_routine", {
      agentId: "missing-agent",
      routineId: otherRoutineId,
      model: GROK_MODEL,
    });
    expect(unknownAgent.success).toBe(false);

    const workspaceBlocked = await h.callTool("create_routine", {
      agentId: h.workspaceAgent.id,
      name: "Workspace grok",
      instruction: "Blocked provider.",
      schedule: DAILY_SCHEDULE,
      model: GROK_MODEL,
    });
    expect(workspaceBlocked.success).toBe(false);
    expect(workspaceBlocked.text).toContain(workspaceOnlyRefusedText(h.workspaceAgent.provider));
    expect(h.scheduler.list(h.workspaceAgent.id)).toHaveLength(0);

    const workspaceAllowed = await h.callTool("create_routine", {
      agentId: h.workspaceAgent.id,
      name: "Workspace codex",
      instruction: "Allowed provider.",
      schedule: DAILY_SCHEDULE,
      model: CODEX_MODEL,
    });
    expect(workspaceAllowed.success).toBe(true);
    expect(savedRoutineResultSchema.parse(workspaceAllowed.raw).model).toEqual(CODEX_MODEL);

    const webhookRoutine = h.scheduler.saveRecord(h.agent.id, undefined, {
      name: "Hook routine",
      instruction: "Handle hook.",
      active: true,
      timezone: "UTC",
      trigger: { kind: "webhook", eventType: null, filters: [], secretCiphertext: "test-ciphertext" },
    });
    const webhookUpdate = await h.callTool("update_routine", {
      routineId: webhookRoutine.id,
      model: GROK_MODEL,
    });
    expect(webhookUpdate.success).toBe(false);
    expect(webhookUpdate.text).toContain("update_webhook_routine");
    expect(h.models.choice(webhookRoutine.id)).toBeNull();

    const unwired = await createHarness({ withModels: false });
    const unwiredRoutine = unwired.scheduler.create({
      agentId: unwired.agent.id,
      name: "Unwired check",
      instruction: "Test fail closed.",
      active: true,
      timezone: "UTC",
      schedule: DAILY_SCHEDULE,
    });
    const unwiredUpdate = await unwired.callTool("update_routine", {
      routineId: unwiredRoutine.id,
      name: "Should stay unchanged",
      model: null,
    });
    expect(unwiredUpdate.success).toBe(false);
    expect(unwiredUpdate.text).toContain(sourceText("error.agent.modelUnavailable"));
    expect(unwired.scheduler.list(unwired.agent.id)[0]?.name).toBe("Unwired check");
  });

  it("marks routine models as chosen by a person only when requested by a person", async () => {
    const h = await createHarness();
    const agentSet = await h.callTool(
      "create_routine",
      {
        name: "Agent set model",
        instruction: "Check status.",
        schedule: DAILY_SCHEDULE,
        model: GROK_MODEL,
      },
      { byPerson: false },
    );
    expect(agentSet.success).toBe(true);
    const agentRoutineId = savedRoutineResultSchema.parse(agentSet.raw).id;

    const personSet = await h.callTool(
      "create_routine",
      {
        name: "Person set model",
        instruction: "Check status.",
        schedule: DAILY_SCHEDULE,
        model: GROK_MODEL,
      },
      { byPerson: true },
    );
    expect(personSet.success).toBe(true);
    const personRoutineId = savedRoutineResultSchema.parse(personSet.raw).id;

    const automaticAgent: AgentSummary = {
      ...h.agent,
      backupModels: { automatic: true, order: [CODEX_MODEL] },
    };
    h.models.runAgent(automaticAgent, agentRoutineId);
    expect(h.mayTryRefusedCalls).toHaveLength(0);

    h.models.runAgent(automaticAgent, personRoutineId);
    expect(h.mayTryRefusedCalls).toHaveLength(1);
    expect(h.mayTryRefusedCalls[0]).toMatchObject({
      agentId: h.agent.id,
      provider: "grok",
      model: "grok-4",
    });
  });
});

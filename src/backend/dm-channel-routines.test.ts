// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentSummary,
  CHANNEL_CHANGE_ITEM_TYPE,
  type ChannelMessage,
  type ChannelRoutine,
  type CreateChannelRoutineInput,
  type UpdateChannelRoutineInput,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./agent/openbot-tool-router";
import { toolGuidance } from "./agent/tool-guidance";
import type { AgentClient } from "./agent-client";
import { ChannelImages } from "./channel-images";
import type { ChannelRoutineToolPort } from "./channel-management";
import { PERSON_REQUEST_REQUIRED } from "./channel-management";
import { ChannelService } from "./channel-service";
import { CHANNEL_TOOL_DEFINITIONS } from "./channel-tools";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

function stub<T>(value: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal test double for unrelated router dependencies
  return value as T;
}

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
    model: "claude-sonnet-5-6",
    reasoningEffort: "medium",
    threadId: `thread-${id}`,
    workspacePath: "/tmp",
    preview: "",
    updatedAt: "2026-12-26T00:00:00.000Z",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

interface FakeRoutinePort extends ChannelRoutineToolPort {
  created: CreateChannelRoutineInput[];
  updated: UpdateChannelRoutineInput[];
  deleted: { channelId: string; routineId: string }[];
  outsideWork: (boolean | undefined)[];
  rows: Map<string, ChannelRoutine>;
}

function makeFakeRoutines(): FakeRoutinePort {
  const rows = new Map<string, ChannelRoutine>();
  const created: CreateChannelRoutineInput[] = [];
  const updated: UpdateChannelRoutineInput[] = [];
  const deleted: { channelId: string; routineId: string }[] = [];
  const outsideWork: (boolean | undefined)[] = [];
  let seq = 0;

  return {
    created,
    updated,
    deleted,
    outsideWork,
    rows,
    timezone: () => "UTC",
    list: (channelId) => [...rows.values()].filter((row) => row.channelId === channelId),
    create: (input, access) => {
      created.push(input);
      outsideWork.push(access?.outsideWork);
      seq += 1;
      const now = "2026-12-26T06:00:00.000Z";
      const routine: ChannelRoutine = {
        id: `routine-${seq}`,
        channelId: input.channelId,
        name: input.name,
        instruction: input.instruction,
        active: input.active ?? true,
        timezone: input.timezone ?? "UTC",
        trigger: {
          id: `trigger-${seq}`,
          routineId: `routine-${seq}`,
          schedule: input.schedule,
          nextRunAt: "2026-12-26T07:00:00.000Z",
          createdAt: now,
          updatedAt: now,
        },
        limitPolicy: input.limitPolicy ?? "skip",
        missedPolicy: input.missedPolicy ?? "skip",
        createdAt: now,
        updatedAt: now,
      };
      rows.set(routine.id, routine);
      return routine;
    },
    update: (input, access) => {
      updated.push(input);
      outsideWork.push(access?.outsideWork);
      const current = rows.get(input.routineId);
      if (!current || current.channelId !== input.channelId) {
        throw new Error(`Missing routine ${input.routineId}`);
      }
      const next: ChannelRoutine = {
        ...current,
        name: input.name ?? current.name,
        instruction: input.instruction ?? current.instruction,
        active: input.active ?? current.active,
        trigger: input.schedule === undefined ? current.trigger : { ...current.trigger, schedule: input.schedule },
        limitPolicy: input.limitPolicy ?? current.limitPolicy,
        missedPolicy:
          input.missedPolicy === undefined ? current.missedPolicy : (input.missedPolicy ?? current.missedPolicy),
        updatedAt: "2026-12-26T06:05:00.000Z",
      };
      rows.set(next.id, next);
      return next;
    },
    delete: (input) => {
      deleted.push(input);
      rows.delete(input.routineId);
    },
  };
}

interface DeliveryFixture {
  sender: { kind: "user" | "agent" | "routine" };
  messageId: string;
}

function seedRunningTask(
  channels: ChannelService,
  params: {
    channelId: string;
    messageId: string;
    author: ChannelMessage["author"];
    text: string;
    taskId: string;
    assignmentId: string;
    agentId: string;
    turnId: string;
  },
) {
  const channel = channels.store.get(params.channelId);
  const message: ChannelMessage = {
    id: params.messageId,
    channelId: params.channelId,
    sequence: 0,
    author: params.author,
    taskId: params.taskId,
    superseded: false,
    message: {
      id: params.messageId,
      author: "user",
      text: params.text,
      createdAt: "2026-12-26T06:00:00.000Z",
      status: "completed",
    },
  };
  channels.store.update(channel, {
    messages: [message],
    tasks: [
      {
        id: params.taskId,
        channelId: params.channelId,
        parentTaskId: null,
        rootTaskId: params.taskId,
        ownerAgentId: params.agentId,
        requestMessageId: params.messageId,
        instruction: params.text,
        attachmentDraftIds: [],
        expectedResult: "Done",
        sourceMessageIds: [params.messageId],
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
        id: params.assignmentId,
        channelId: params.channelId,
        taskId: params.taskId,
        agentId: params.agentId,
        taskRevision: 1,
        requestMessageId: params.messageId,
        resources: [],
        deliveryId: `del-${params.assignmentId}`,
        turnId: params.turnId,
        state: "running",
        throughSequence: 0,
        summaryVersion: 0,
        awaitedTaskIds: [],
        pendingRevision: null,
        pendingOutcome: null,
      },
    ],
  });
}

async function createHarness(options?: {
  remotePeople?: ReadonlySet<string>;
  linkedMessagingThreads?: ReadonlySet<string>;
  deliveries?: DeliveryFixture[];
  senderMembers?: Record<string, { id: string; name: string }>;
  channelForThread?: string | null;
  isExecutionThread?: boolean;
  isPersonThread?: boolean;
  outsideWork?: (agentId: string, turnId: string) => boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "openbot-dm-routines-test-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);

  const mailbox = new MailboxStore(root, root, database);
  const images = new ChannelImages(root);
  const agents = [makeAgent("a-builder", "Milena"), makeAgent("a-other", "Mikhail")];
  const routines = makeFakeRoutines();
  const remotePeople = options?.remotePeople ?? new Set<string>();
  const localActor = { id: "owner-1", name: "Owner" };

  const channels = new ChannelService(database, mailbox, images, {
    agents: () => agents,
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["a-builder"] })),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: () => false,
    localActor: () => localActor,
    remotePerson: (personId) => remotePeople.has(personId),
    routines,
    ...(options?.outsideWork ? { outsideWork: options.outsideWork } : {}),
    changed: () => {},
    error: () => {},
  });
  services.push(channels);

  const deliveries: DeliveryFixture[] = options?.deliveries ?? [{ sender: { kind: "user" }, messageId: "msg-1" }];
  const senderMembers = options?.senderMembers ?? { "msg-1": localActor };
  const linkedMessagingThreads = options?.linkedMessagingThreads ?? new Set<string>();
  let activeChannelForThread: string | null = options?.channelForThread ?? null;
  let executionThread = options?.isExecutionThread ?? false;
  let personThread = options?.isPersonThread ?? true;

  const originalChannelForThread = channels.store.channelForThread.bind(channels.store);
  vi.spyOn(channels.store, "channelForThread").mockImplementation((threadId) =>
    activeChannelForThread !== null ? activeChannelForThread : originalChannelForThread(threadId),
  );

  const mockMailbox = {
    findDeliveriesByTurn: () => deliveries.map((delivery) => ({ delivery })),
    senderMember: (messageId: string) => senderMembers[messageId],
    answersMessagingRequest: () => false,
  };
  const mockConversation = {
    agentForThread: () => "a-builder",
    publicThreadId: (_agentId: string, threadId: string) => threadId,
    isExecutionThread: () => executionThread,
  };
  const mockMessaging = {
    store: {
      linkForThread: (threadId: string) =>
        linkedMessagingThreads.has(threadId) ? { agentId: "a-builder", threadId } : undefined,
    },
  };
  const mockTasks = {
    isPersonThread: () => personThread,
    taskForThread: () => undefined,
  };
  const mockAttention = {
    cancelRequest: () => {},
    takeOwnerCardHandOver: () => false,
  };

  const router = new OpenBotToolRouter(
    stub<OpenBotToolRouterOptions>({
      store: stub({}),
      mailbox: stub(mockMailbox),
      mailboxSync: stub({}),
      conversation: stub(mockConversation),
      attention: stub(mockAttention),
      browser: stub({}),
      browserUploads: stub({}),
      attachments: stub({}),
      channels,
      messaging: stub(mockMessaging),
      hostedSites: stub({}),
      routines: stub({}),
      memories: stub({}),
      waits: stub({}),
      tasks: stub(mockTasks),
      teammateQuestions: stub({}),
      messagePins: stub({}),
      drain: stub({}),
      tables: null,
      sidebarLayout: null,
      sidebarUnpin: null,
      libraryFolders: null,
      hooks: stub({
        listAgents: () => agents,
        redactMcp: (text: string) => text,
        redactMcpForAgent: (text: string) => text,
        emitError: () => {},
        toolSucceeded: () => {},
      }),
    }),
  );

  const channel = await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: "op-create-ch",
        channelId: "ch-dev",
        draft: {
          name: "OpenBot Dev",
          title: "",
          instructions: "",
          members: [{ agentId: "a-builder" }, { agentId: "a-other" }],
          leadAgentId: "a-builder",
        },
      },
      localActor,
    ),
  );

  const otherChannel = await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: "op-create-other",
        channelId: "ch-other",
        draft: {
          name: "Other Channel",
          title: "",
          instructions: "",
          members: [{ agentId: "a-builder" }],
          leadAgentId: "a-builder",
        },
      },
      localActor,
    ),
  );

  let callSeq = 0;
  async function callTool(
    tool: string,
    args: unknown,
    threadId = "thread-a-builder",
    turnId = "turn-1",
    callId?: string,
  ) {
    callSeq += 1;
    let response: { success: boolean; contentItems: { type: string; text: string }[] } | undefined;
    const client = stub<AgentClient>({
      running: true,
      respond: (_id: number | string, value: typeof response) => {
        response = value;
      },
      respondError: (_id: number | string, err: { message: string }) => {
        response = { success: false, contentItems: [{ type: "inputText", text: err.message }] };
      },
    });

    await Effect.runPromise(
      router.handle(client, {
        id: callSeq,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          callId: callId ?? `call-${callSeq}`,
          namespace: "openbot",
          tool,
          arguments: args,
        },
      }),
    );

    if (!response) throw new Error(`No response returned for tool ${tool}`);
    let json: DynamicRecord | null = null;
    try {
      const parsed = JSON.parse(response.contentItems[0]?.text ?? "null");
      if (isDynamicRecord(parsed)) json = parsed;
    } catch {
      json = null;
    }
    return {
      success: response.success,
      text: response.contentItems.map((item) => item.text).join("\n"),
      json,
    };
  }

  function setState(next: {
    deliveries?: DeliveryFixture[];
    senderMembers?: Record<string, { id: string; name: string }>;
    channelForThread?: string | null;
    isExecutionThread?: boolean;
    isPersonThread?: boolean;
  }) {
    if (next.deliveries) {
      deliveries.splice(0, deliveries.length, ...next.deliveries);
    }
    if (next.senderMembers) {
      for (const key of Object.keys(senderMembers)) delete senderMembers[key];
      Object.assign(senderMembers, next.senderMembers);
    }
    if (next.channelForThread !== undefined) activeChannelForThread = next.channelForThread;
    if (next.isExecutionThread !== undefined) executionThread = next.isExecutionThread;
    if (next.isPersonThread !== undefined) personThread = next.isPersonThread;
  }

  return {
    channels,
    channel,
    otherChannel,
    routines,
    localActor,
    callTool,
    setState,
  };
}

describe("DM channel routine management", () => {
  it("documents optional channelId on all four routine tool schemas and guidance", () => {
    for (const name of [
      "channel_list_routines",
      "channel_create_routine",
      "channel_update_routine",
      "channel_delete_routine",
    ]) {
      const def = CHANNEL_TOOL_DEFINITIONS.find((item) => item.name === name);
      expect(def).toBeDefined();
      const channelIdField = def?.shape.channelId;
      expect(channelIdField).toBeDefined();
      expect(def?.description).toContain("channelId");
      expect(def?.description).toContain("openbot.list_channels");
      if (channelIdField) {
        const schema = z.object({ channelId: channelIdField });
        expect(schema.parse({}).channelId).toBeUndefined();
        expect(schema.parse({ channelId: "  ch-dev  " }).channelId).toBe("ch-dev");
      }
      expect(toolGuidance("openbot", name).join(" ")).toContain("openbot.list_channels");
    }
  });

  it("lets a local person list, create, pause, and delete channel routines from a DM with system notes", async () => {
    const h = await createHarness();

    const empty = await h.callTool("channel_list_routines", { channelId: h.channel.id });
    expect(empty.success).toBe(true);
    expect(empty.json).toEqual({ routines: [] });

    const created = await h.callTool("channel_create_routine", {
      channelId: `  ${h.channel.id}  `,
      name: "Daily check",
      instruction: "Check status.",
      schedule: { kind: "interval", amount: 60, unit: "minutes", anchorAt: "2026-12-26T06:00:00.000Z" },
    });
    expect(created.success).toBe(true);
    const routineId = String(created.json?.id);
    expect(h.routines.created).toHaveLength(1);
    expect(h.routines.created[0]?.channelId).toBe(h.channel.id);

    const listed = await h.callTool("channel_list_routines", { channelId: h.channel.id });
    expect(listed.success).toBe(true);
    const listedRoutines = listed.json?.routines;
    expect(Array.isArray(listedRoutines)).toBe(true);
    expect(listedRoutines).toHaveLength(1);

    const paused = await h.callTool("channel_update_routine", {
      channelId: h.channel.id,
      routineId,
      active: false,
    });
    expect(paused.success).toBe(true);
    expect(paused.json?.active).toBe(false);
    expect(h.routines.updated).toHaveLength(1);
    expect(h.routines.updated[0]).toMatchObject({ channelId: h.channel.id, routineId, active: false });

    const deleted = await h.callTool("channel_delete_routine", {
      channelId: h.channel.id,
      routineId,
    });
    expect(deleted.success).toBe(true);
    expect(deleted.json).toEqual({ deleted: true, routineId });
    expect(h.routines.deleted).toEqual([{ channelId: h.channel.id, routineId }]);

    const systemNotes = h.channels.store
      .messages(h.channel.id)
      .filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE);
    expect(systemNotes).toHaveLength(3);
    for (const note of systemNotes) {
      expect(note.taskId).toBeNull();
      expect(note.message.source).toBe("system");
      expect(note.message.text).toContain("Owner");
      expect(note.message.text).toContain("Daily check");
    }
  });

  it.each([false, true])(
    "marks a routine saved from a DM as outside work only when its turn is: %s",
    async (outside) => {
      const turns: [string, string][] = [];
      const h = await createHarness({
        outsideWork: (agentId, turnId) => {
          turns.push([agentId, turnId]);
          return outside;
        },
      });
      const created = await h.callTool(
        "channel_create_routine",
        {
          channelId: h.channel.id,
          name: "Daily check",
          instruction: "Check status.",
          schedule: { kind: "interval", amount: 60, unit: "minutes", anchorAt: "2026-12-26T06:00:00.000Z" },
        },
        "thread-dm",
        "turn-dm",
      );
      expect(created.success).toBe(true);
      const updated = await h.callTool(
        "channel_update_routine",
        { channelId: h.channel.id, routineId: String(created.json?.id), instruction: "Check again." },
        "thread-dm",
        "turn-dm",
      );
      expect(updated.success).toBe(true);
      expect(h.routines.outsideWork).toEqual([outside, outside]);
      expect(turns).toEqual([
        ["a-builder", "turn-dm"],
        ["a-builder", "turn-dm"],
      ]);
    },
  );

  it("falls back to localActor when senderMember is absent on a local DM", async () => {
    const h = await createHarness({ senderMembers: {} });
    const created = await h.callTool("channel_create_routine", {
      channelId: h.channel.id,
      name: "Local fallback check",
      instruction: "Check.",
      schedule: { kind: "interval", amount: 60, unit: "minutes", anchorAt: "2026-12-26T06:00:00.000Z" },
    });
    expect(created.success).toBe(true);
    const notes = h.channels.store
      .messages(h.channel.id)
      .filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.message.text).toContain("Owner");
  });

  it("deduplicates a replayed DM routine call with the same callId", async () => {
    const h = await createHarness();
    const args = {
      channelId: h.channel.id,
      name: "Replay check",
      instruction: "Check once.",
      schedule: { kind: "interval", amount: 60, unit: "minutes", anchorAt: "2026-12-26T06:00:00.000Z" },
    };

    const first = await h.callTool("channel_create_routine", args, "thread-a-builder", "turn-replay", "call-replay-1");
    expect(first.success).toBe(true);
    expect(typeof first.json?.id).toBe("string");

    const replay = await h.callTool("channel_create_routine", args, "thread-a-builder", "turn-replay", "call-replay-1");
    expect(replay.success).toBe(true);
    expect(replay.json).toEqual({ accepted: true });
    expect(h.routines.created).toHaveLength(1);

    const notes = h.channels.store
      .messages(h.channel.id)
      .filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE);
    expect(notes).toHaveLength(1);
  });

  it("rejects missing, blank, oversized, unknown, and archived channelId values from DM", async () => {
    const h = await createHarness();

    for (const bad of [{}, { channelId: "   " }, { channelId: "x".repeat(INPUT_LIMITS.identifier + 1) }]) {
      const res = await h.callTool("channel_list_routines", bad);
      expect(res.success).toBe(false);
      expect(res.text).toContain("openbot.list_channels");
    }

    const unknown = await h.callTool("channel_list_routines", { channelId: "does-not-exist" });
    expect(unknown.success).toBe(false);
    expect(unknown.text).toContain("openbot.list_channels");

    await Effect.runPromise(
      h.channels.command({ type: "archive", operationId: "op-arch", channelId: h.channel.id }, h.localActor),
    );
    const archived = await h.callTool("channel_create_routine", {
      channelId: h.channel.id,
      name: "Should fail",
      instruction: "No.",
      schedule: { kind: "interval", amount: 60, unit: "minutes", anchorAt: "2026-12-26T06:00:00.000Z" },
    });
    expect(archived.success).toBe(false);
    expect(archived.text).toContain("archived");
    expect(h.routines.created).toHaveLength(0);
  });

  it("rejects DM routine calls from routines, agents, external messaging threads, and remote members", async () => {
    const h = await createHarness({
      remotePeople: new Set(["remote-1"]),
      linkedMessagingThreads: new Set(["thread-ext"]),
    });

    h.setState({ deliveries: [{ sender: { kind: "routine" }, messageId: "msg-r" }] });
    expect((await h.callTool("channel_list_routines", { channelId: h.channel.id })).success).toBe(false);

    h.setState({ deliveries: [{ sender: { kind: "agent" }, messageId: "msg-a" }] });
    expect((await h.callTool("channel_list_routines", { channelId: h.channel.id })).success).toBe(false);

    h.setState({
      deliveries: [{ sender: { kind: "user" }, messageId: "msg-1" }],
      senderMembers: { "msg-1": h.localActor },
      isExecutionThread: true,
      isPersonThread: true,
    });
    expect((await h.callTool("channel_list_routines", { channelId: h.channel.id }, "thread-ext")).success).toBe(false);
    h.setState({ isExecutionThread: false });

    h.setState({
      deliveries: [{ sender: { kind: "user" }, messageId: "msg-rem" }],
      senderMembers: { "msg-rem": { id: "remote-1", name: "Guest" } },
    });
    expect((await h.callTool("channel_list_routines", { channelId: h.channel.id })).success).toBe(false);
  });

  it("keeps other channel_* tools rejected from DM", async () => {
    const h = await createHarness();

    const addMember = await h.callTool("channel_add_member", { agentId: "a-other" });
    expect(addMember.success).toBe(false);
    expect(addMember.text).toContain("This chat has no active channel assignment.");

    const history = await h.callTool("channel_history", {});
    expect(history.success).toBe(false);
    expect(history.text).toContain("This chat has no active channel assignment.");
  });

  it("inside a channel task allows omitted or matching channelId and rejects a different channelId", async () => {
    const h = await createHarness();
    h.setState({ channelForThread: h.channel.id });

    seedRunningTask(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-ch-1",
      author: { kind: "member", id: h.localActor.id, name: h.localActor.name },
      text: "List routines here",
      taskId: "task-ch-1",
      assignmentId: "asg-ch-1",
      agentId: "a-builder",
      turnId: "task-turn-1",
    });

    const omitted = await h.callTool("channel_list_routines", {}, "thread-task", "task-turn-1");
    expect(omitted.success).toBe(true);

    const matching = await h.callTool(
      "channel_list_routines",
      { channelId: h.channel.id },
      "thread-task",
      "task-turn-1",
    );
    expect(matching.success).toBe(true);

    const different = await h.callTool(
      "channel_list_routines",
      { channelId: h.otherChannel.id },
      "thread-task",
      "task-turn-1",
    );
    expect(different.success).toBe(false);
    expect(different.text).toContain("only manage this channel");

    seedRunningTask(h.channels, {
      channelId: h.otherChannel.id,
      messageId: "msg-ch-routine",
      author: { kind: "member", id: "routine:r-1", name: "Scheduled" },
      text: "Routine run",
      taskId: "task-ch-routine",
      assignmentId: "asg-ch-routine",
      agentId: "a-builder",
      turnId: "turn-r-1",
    });
    h.setState({ channelForThread: h.otherChannel.id });
    const denied = await h.callTool("channel_list_routines", {}, "thread-r-task", "turn-r-1");
    expect(denied.success).toBe(false);
    expect(denied.text).toContain(PERSON_REQUEST_REQUIRED);
  });
});

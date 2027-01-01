// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentAccessLevel,
  type AgentSummary,
  CHANNEL_CHANGE_ITEM_TYPE,
  type ChannelMessage,
  type ChannelTask,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./agent/openbot-tool-router";
import { toolGuidance } from "./agent/tool-guidance";
import type { AgentClient } from "./agent-client";
import { ChannelImages } from "./channel-images";
import { ChannelService } from "./channel-service";
import { CHANNEL_TOOL_DEFINITIONS, channelStopToolSchema } from "./channel-tools";
import { MailboxStore } from "./mailbox-store";
import type { MessagingStore } from "./messaging/messaging-store";
import { OpenBotDatabase } from "./openbot-database";
import { OPENBOT_TOOL_DEFINITIONS } from "./openbot-tools";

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
    updatedAt: "2026-12-30T00:00:00.000Z",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

interface DeliveryFixture {
  id?: string;
  sender: { kind: "user" } | { kind: "agent"; agentId: string } | { kind: "routine" };
  messageId: string;
  channelId?: string;
  senderChannelId?: string;
  senderTaskId?: string;
  informationalTaskUpdate?: true;
  workflowRunReport?: { requestId: string; runId: string; workflowId: string; status: "done" };
}

function seedChannelRun(
  channels: ChannelService,
  params: {
    channelId: string;
    messageId: string;
    taskId: string;
    parentTaskId?: string | null;
    rootTaskId?: string;
    ownerAgentId: string;
    text: string;
    state: ChannelTask["state"];
    assignmentId?: string;
    turnId?: string;
  },
) {
  const channel = channels.store.get(params.channelId);
  const existingMessage = channels.store.message(params.channelId, params.messageId);
  const messages: ChannelMessage[] = existingMessage
    ? []
    : [
        {
          id: params.messageId,
          channelId: params.channelId,
          sequence: 0,
          author: { kind: "member", id: "owner-1", name: "Mike" },
          taskId: params.taskId,
          superseded: false,
          message: {
            id: params.messageId,
            author: "user",
            text: params.text,
            createdAt: "2026-12-30T06:00:00.000Z",
            status: "completed",
          },
        },
      ];
  const task: ChannelTask = {
    id: params.taskId,
    channelId: params.channelId,
    parentTaskId: params.parentTaskId ?? null,
    rootTaskId: params.rootTaskId ?? params.taskId,
    ownerAgentId: params.ownerAgentId,
    requestMessageId: params.messageId,
    instruction: params.text,
    attachmentDraftIds: [],
    expectedResult: "Done",
    sourceMessageIds: [params.messageId],
    dependencies: [],
    resources: [],
    state: params.state,
    revision: 1,
    assignmentCount: 0,
    error: params.state === "failed" ? "Failed earlier." : null,
  };
  const assignments =
    params.assignmentId && params.turnId
      ? [
          {
            id: params.assignmentId,
            channelId: params.channelId,
            taskId: params.taskId,
            agentId: params.ownerAgentId,
            taskRevision: 1,
            requestMessageId: params.messageId,
            resources: [],
            deliveryId: `del-${params.assignmentId}`,
            turnId: params.turnId,
            state: "running" as const,
            throughSequence: 0,
            summaryVersion: 0,
            awaitedTaskIds: [],
            pendingRevision: null,
            pendingOutcome: null,
          },
        ]
      : [];
  channels.store.update(channel, { messages, tasks: [task], assignments });
}

async function createHarness(options?: {
  callerAgentId?: string;
  remotePeople?: ReadonlySet<string>;
  personAgentLevel?: (personId: string, agentId: string) => AgentAccessLevel;
  linkedMessagingThreads?: ReadonlySet<string>;
  deliveries?: DeliveryFixture[];
  senderMembers?: Record<string, { id: string; name: string }>;
  channelForThread?: string | null;
  isExecutionThread?: boolean;
  isPersonThread?: boolean;
  turnServesExternalChat?: boolean;
  answersMessagingRequest?: boolean;
  hiddenTriggerDeliveryIds?: ReadonlySet<string>;
  scriptDeliveryIds?: ReadonlySet<string>;
  useRealMailbox?: boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "openbot-dm-channel-stop-test-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await Effect.runPromise(database.initialize());
  databases.push(database);

  const mailbox = new MailboxStore(root, root, database);
  if (options?.useRealMailbox) await Effect.runPromise(mailbox.initialize());
  const images = new ChannelImages(root);
  const agents = [
    makeAgent("a-aoife", "Aoife"),
    makeAgent("a-vladislava", "Vladislava"),
    makeAgent("a-mikhail", "Mikhail"),
    makeAgent("a-outsider", "Outsider"),
  ];
  const remotePeople = options?.remotePeople ?? new Set<string>();
  const localActor = { id: "owner-1", name: "Mike" };
  const interrupted: Array<{ agentId: string; turnId: string; threadId?: string }> = [];
  const scheduled: string[] = [];

  const channels = new ChannelService(database, mailbox, images, {
    agents: () => agents,
    generate: () => Effect.succeed(JSON.stringify({ agentIds: ["a-vladislava"] })),
    schedule: (channelId) => {
      scheduled.push(channelId);
    },
    interrupt: (agentId, turnId, threadId) =>
      Effect.sync(() => {
        interrupted.push({ agentId, turnId, threadId });
      }),
    busy: () => false,
    usageLimited: () => false,
    localActor: () => localActor,
    remotePerson: (personId) => remotePeople.has(personId),
    ...(options?.personAgentLevel ? { personAgentLevel: options.personAgentLevel } : {}),
    changed: () => {},
    error: () => {},
  });
  services.push(channels);

  let callerAgentId = options?.callerAgentId ?? "a-aoife";
  const deliveries: DeliveryFixture[] = options?.deliveries ?? [
    { id: "del-1", sender: { kind: "user" }, messageId: "msg-1" },
  ];
  const senderMembers = options?.senderMembers ?? { "msg-1": localActor };
  const linkedMessagingThreads = options?.linkedMessagingThreads ?? new Set<string>();
  const hiddenTriggerDeliveryIds = new Set<string>(options?.hiddenTriggerDeliveryIds ?? []);
  const scriptDeliveryIds = new Set<string>(options?.scriptDeliveryIds ?? []);
  let activeChannelForThread: string | null = options?.channelForThread ?? null;
  let executionThread = options?.isExecutionThread ?? false;
  let personThread = options?.isPersonThread ?? true;
  let externalChat = options?.turnServesExternalChat ?? false;
  let answersMessaging = options?.answersMessagingRequest ?? false;

  const originalChannelForThread = channels.store.channelForThread.bind(channels.store);
  vi.spyOn(channels.store, "channelForThread").mockImplementation((threadId) =>
    activeChannelForThread !== null ? activeChannelForThread : originalChannelForThread(threadId),
  );

  const mockMailbox = {
    findDeliveriesByTurn: () =>
      deliveries.map((entry, index) => ({
        delivery: { id: entry.id ?? `del-${index + 1}`, sender: entry.sender, messageId: entry.messageId },
        ...(entry.channelId !== undefined ? { channelId: entry.channelId } : {}),
        ...(entry.senderChannelId !== undefined ? { senderChannelId: entry.senderChannelId } : {}),
        ...(entry.senderTaskId !== undefined ? { senderTaskId: entry.senderTaskId } : {}),
        ...(entry.informationalTaskUpdate ? { informationalTaskUpdate: true as const } : {}),
        ...(entry.workflowRunReport ? { workflowRunReport: entry.workflowRunReport } : {}),
      })),
    senderMember: (messageId: string) => senderMembers[messageId],
    answersMessagingRequest: () => answersMessaging,
    turnServesExternalChat: () => externalChat,
    isHiddenTriggerDelivery: (deliveryId: string) => hiddenTriggerDeliveryIds.has(deliveryId),
    isScriptDelivery: (deliveryId: string) => scriptDeliveryIds.has(deliveryId),
  };
  const mockConversation = {
    agentForThread: () => callerAgentId,
    publicThreadId: (_agentId: string, threadId: string) => threadId,
    isExecutionThread: () => executionThread,
  };
  const mockMessaging = {
    store: {
      // Typed to the real store, which answers null for a thread with no linked chat.
      linkForThread: (threadId: string): ReturnType<MessagingStore["linkForThread"]> =>
        linkedMessagingThreads.has(threadId) ? stub({ agentId: callerAgentId, threadId }) : null,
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
      mailbox: options?.useRealMailbox ? mailbox : stub(mockMailbox),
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
          members: [{ agentId: "a-aoife" }, { agentId: "a-vladislava" }, { agentId: "a-mikhail" }],
          leadAgentId: "a-vladislava",
        },
      },
      localActor,
    ),
  );

  let callSeq = 0;
  async function callTool(
    tool: string,
    args: unknown,
    threadId = "thread-a-aoife",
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
    callerAgentId?: string;
    deliveries?: DeliveryFixture[];
    senderMembers?: Record<string, { id: string; name: string }>;
    channelForThread?: string | null;
    isExecutionThread?: boolean;
    isPersonThread?: boolean;
    turnServesExternalChat?: boolean;
    answersMessagingRequest?: boolean;
    hiddenTriggerDeliveryIds?: string[];
    scriptDeliveryIds?: string[];
  }) {
    if (next.callerAgentId !== undefined) callerAgentId = next.callerAgentId;
    if (next.deliveries) deliveries.splice(0, deliveries.length, ...next.deliveries);
    if (next.senderMembers) {
      for (const key of Object.keys(senderMembers)) delete senderMembers[key];
      Object.assign(senderMembers, next.senderMembers);
    }
    if (next.channelForThread !== undefined) activeChannelForThread = next.channelForThread;
    if (next.isExecutionThread !== undefined) executionThread = next.isExecutionThread;
    if (next.isPersonThread !== undefined) personThread = next.isPersonThread;
    if (next.turnServesExternalChat !== undefined) externalChat = next.turnServesExternalChat;
    if (next.answersMessagingRequest !== undefined) answersMessaging = next.answersMessagingRequest;
    if (next.hiddenTriggerDeliveryIds) {
      hiddenTriggerDeliveryIds.clear();
      for (const id of next.hiddenTriggerDeliveryIds) hiddenTriggerDeliveryIds.add(id);
    }
    if (next.scriptDeliveryIds) {
      scriptDeliveryIds.clear();
      for (const id of next.scriptDeliveryIds) scriptDeliveryIds.add(id);
    }
  }

  return {
    channels,
    channel,
    mailbox,
    localActor,
    interrupted,
    scheduled,
    callTool,
    setState,
  };
}

describe("DM channel_stop", () => {
  it("registers channel_stop with strict schema and guidance while keeping channel_cancel and interrupt_agent intact", () => {
    const stopDef = CHANNEL_TOOL_DEFINITIONS.find((item) => item.name === "channel_stop");
    expect(stopDef).toBeDefined();
    expect(OPENBOT_TOOL_DEFINITIONS.some((item) => item.name === "channel_stop")).toBe(true);
    expect(channelStopToolSchema.parse({ channelId: " ch-dev " })).toEqual({
      channelId: "ch-dev",
    });
    expect(channelStopToolSchema.parse({ channelId: " ch-dev ", taskId: " task-1 " })).toEqual({
      channelId: "ch-dev",
      taskId: "task-1",
    });
    expect(channelStopToolSchema.safeParse({ channelId: "ch-dev", taskId: "   " }).success).toBe(false);
    expect(channelStopToolSchema.safeParse({ channelId: "ch-dev", taskId: "task-1", extra: true }).success).toBe(false);
    expect(toolGuidance("openbot", "channel_stop").join(" ")).toContain("Continue");
    expect(toolGuidance("openbot", "channel_stop").join(" ")).toContain("Omit taskId");

    const cancelDef = CHANNEL_TOOL_DEFINITIONS.find((item) => item.name === "channel_cancel");
    expect(cancelDef?.shape.taskId).toBeDefined();
    expect(cancelDef?.shape.channelId).toBeUndefined();
    const interruptDef = OPENBOT_TOOL_DEFINITIONS.find((item) => item.name === "interrupt_agent");
    expect(interruptDef?.description).toContain("channel");
  });

  it("pauses an active channel run and its subtasks, posts a system note naming agent and person, and lets Continue resume it", async () => {
    const h = await createHarness();
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-1",
      taskId: "task-root",
      ownerAgentId: "a-vladislava",
      text: "Run stuck build in ShareX Blood",
      state: "waiting",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-1",
      taskId: "task-sub",
      parentTaskId: "task-root",
      rootTaskId: "task-root",
      ownerAgentId: "a-mikhail",
      text: "Subtask stuck on provider",
      state: "running",
      assignmentId: "asg-sub",
      turnId: "turn-sub",
    });

    const stopped = await h.callTool("channel_stop", {
      channelId: `  ${h.channel.id}  `,
      taskId: "  task-root  ",
    });
    expect(stopped.success).toBe(true);
    expect(stopped.json).toEqual({
      accepted: true,
      channelId: h.channel.id,
      taskId: "task-root",
      stoppedTaskIds: ["task-root", "task-sub"],
    });

    const rootTask = h.channels.store.task(h.channel.id, "task-root");
    const subTask = h.channels.store.task(h.channel.id, "task-sub");
    expect(rootTask?.state).toBe("paused");
    expect(rootTask?.revision).toBe(2);
    expect(rootTask?.error).toBe(sourceText("error.backend.channelTaskStopped"));
    expect(subTask?.state).toBe("paused");
    expect(subTask?.revision).toBe(2);
    expect(subTask?.error).toBe(sourceText("error.backend.channelTaskStopped"));
    expect(h.interrupted).toEqual([expect.objectContaining({ agentId: "a-mikhail", turnId: "turn-sub" })]);

    const systemNotes = h.channels.store
      .messages(h.channel.id)
      .filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE);
    expect(systemNotes).toHaveLength(1);
    expect(systemNotes[0]?.taskId).toBeNull();
    expect(systemNotes[0]?.message.source).toBe("system");
    expect(systemNotes[0]?.message.text).toContain("Aoife");
    expect(systemNotes[0]?.message.text).toContain("Mike");
    expect(systemNotes[0]?.message.text).toContain("Run stuck build in ShareX Blood");

    await Effect.runPromise(
      h.channels.command(
        {
          type: "resume",
          operationId: "op-continue-1",
          channelId: h.channel.id,
          taskId: "task-root",
          recipientAgentId: null,
        },
        h.localActor,
      ),
    );
    expect(h.channels.store.task(h.channel.id, "task-root")?.state).toBe("queued");
    expect(h.channels.store.task(h.channel.id, "task-root")?.revision).toBe(3);
    expect(h.channels.store.task(h.channel.id, "task-root")?.error).toBeNull();
    expect(h.channels.store.task(h.channel.id, "task-sub")?.state).toBe("queued");
    expect(h.channels.store.task(h.channel.id, "task-sub")?.revision).toBe(3);
    expect(h.channels.store.task(h.channel.id, "task-sub")?.error).toBeNull();
  });

  it("falls back to localActor when senderMember is absent and deduplicates replayed callIds", async () => {
    const h = await createHarness({ senderMembers: {} });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-2",
      taskId: "task-replay",
      ownerAgentId: "a-mikhail",
      text: "Check replay idempotency",
      state: "running",
      assignmentId: "asg-replay",
      turnId: "turn-replay-ch",
    });

    const first = await h.callTool(
      "channel_stop",
      { channelId: h.channel.id, taskId: "task-replay" },
      "thread-a-aoife",
      "turn-dm-1",
      "call-stop-1",
    );
    expect(first.success).toBe(true);

    const replay = await h.callTool(
      "channel_stop",
      { channelId: h.channel.id, taskId: "task-replay" },
      "thread-a-aoife",
      "turn-dm-1",
      "call-stop-1",
    );
    expect(replay.success).toBe(true);
    expect(replay.json).toEqual({ accepted: true, channelId: h.channel.id, taskId: "task-replay" });

    const notes = h.channels.store
      .messages(h.channel.id)
      .filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.message.text).toContain("Aoife");
    expect(notes[0]?.message.text).toContain("Mike");
  });

  it("refuses a thread linked to a chat app, even for a person's own message", async () => {
    const h = await createHarness({ linkedMessagingThreads: new Set(["thread-a-aoife"]) });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-linked",
      taskId: "task-linked",
      ownerAgentId: "a-vladislava",
      text: "Run stuck build",
      state: "running",
    });

    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-linked" })).success).toBe(false);
    expect(h.channels.store.task(h.channel.id, "task-linked")?.state).toBe("running");
  });

  it("refuses agent-started turns (including relayed approval), mixed batches, routine runs, and non-direct deliveries", async () => {
    const h = await createHarness({ linkedMessagingThreads: new Set(["thread-ext"]) });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-guard",
      taskId: "task-guard",
      ownerAgentId: "a-mikhail",
      text: "Protected run",
      state: "running",
      assignmentId: "asg-guard",
      turnId: "turn-guard",
    });

    h.setState({
      deliveries: [{ id: "del-agent", sender: { kind: "agent", agentId: "a-vladislava" }, messageId: "msg-relay" }],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [
        { id: "del-user", sender: { kind: "user" }, messageId: "msg-1" },
        { id: "del-agent", sender: { kind: "agent", agentId: "a-vladislava" }, messageId: "msg-relay" },
      ],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [{ id: "del-routine", sender: { kind: "routine" }, messageId: "msg-routine" }],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [{ id: "del-rem", sender: { kind: "user" }, messageId: "msg-1" }],
      hiddenTriggerDeliveryIds: ["del-rem"],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [{ id: "del-script", sender: { kind: "user" }, messageId: "msg-1" }],
      hiddenTriggerDeliveryIds: [],
      scriptDeliveryIds: ["del-script"],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [
        {
          id: "del-wf",
          sender: { kind: "user" },
          messageId: "msg-1",
          workflowRunReport: { requestId: "req-1", runId: "run-1", workflowId: "wf-1", status: "done" },
        },
      ],
      scriptDeliveryIds: [],
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      deliveries: [{ id: "del-ext", sender: { kind: "user" }, messageId: "msg-1" }],
      turnServesExternalChat: true,
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({
      turnServesExternalChat: false,
      isExecutionThread: true,
      isPersonThread: false,
    });
    expect((await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" })).success).toBe(false);

    h.setState({ isExecutionThread: true, isPersonThread: true });
    expect(
      (await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-guard" }, "thread-ext")).success,
    ).toBe(false);

    expect(h.channels.store.task(h.channel.id, "task-guard")?.state).toBe("running");
    expect(h.interrupted).toHaveLength(0);
    expect(
      h.channels.store.messages(h.channel.id).filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE),
    ).toHaveLength(0);
  });

  it("refuses a non-member calling agent and a person without channel access", async () => {
    const levels = new Map<string, AgentAccessLevel>();
    const h = await createHarness({
      remotePeople: new Set(["remote-guest"]),
      personAgentLevel: (personId, agentId) => levels.get(`${personId}:${agentId}`) ?? "manage",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-run-access",
      taskId: "task-access",
      ownerAgentId: "a-mikhail",
      text: "Access-checked run",
      state: "running",
      assignmentId: "asg-access",
      turnId: "turn-access",
    });

    h.setState({ callerAgentId: "a-outsider" });
    const nonMember = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-access" });
    expect(nonMember.success).toBe(false);
    expect(nonMember.text).toContain("member");
    const nonMemberList = await h.callTool("channel_stop", { channelId: h.channel.id });
    expect(nonMemberList.success).toBe(false);
    expect(nonMemberList.json?.activeRuns).toBeUndefined();
    expect(nonMemberList.text).not.toContain("task-access");
    const nonMemberUnknown = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-missing" });
    expect(nonMemberUnknown.success).toBe(false);
    expect(nonMemberUnknown.json?.activeRuns).toBeUndefined();
    expect(nonMemberUnknown.text).not.toContain("task-access");

    h.setState({
      callerAgentId: "a-aoife",
      deliveries: [{ id: "del-remote", sender: { kind: "user" }, messageId: "msg-remote" }],
      senderMembers: { "msg-remote": { id: "remote-guest", name: "Guest" } },
    });
    const remoteDenied = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-access" });
    expect(remoteDenied.success).toBe(false);
    const remoteListDenied = await h.callTool("channel_stop", { channelId: h.channel.id });
    expect(remoteListDenied.success).toBe(false);
    expect(remoteListDenied.json?.activeRuns).toBeUndefined();
    expect(remoteListDenied.text).not.toContain("task-access");

    h.setState({
      deliveries: [{ id: "del-1", sender: { kind: "user" }, messageId: "msg-1" }],
      senderMembers: { "msg-1": h.localActor },
    });
    levels.set("owner-1:a-aoife", "view");
    const viewOnlyCaller = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-access" });
    expect(viewOnlyCaller.success).toBe(false);
    expect(viewOnlyCaller.text).toContain("access");
    const viewOnlyList = await h.callTool("channel_stop", { channelId: h.channel.id });
    expect(viewOnlyList.success).toBe(false);
    expect(viewOnlyList.json?.activeRuns).toBeUndefined();
    expect(viewOnlyList.text).not.toContain("task-access");

    levels.set("owner-1:a-aoife", "manage");
    levels.set("owner-1:a-mikhail", "none");
    const hiddenOwner = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-access" });
    expect(hiddenOwner.success).toBe(false);
    expect(hiddenOwner.text).toContain("access");

    expect(h.channels.store.task(h.channel.id, "task-access")?.state).toBe("running");
    expect(h.interrupted).toHaveLength(0);
    expect(
      h.channels.store.messages(h.channel.id).filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE),
    ).toHaveLength(0);
  });

  it("refuses finished, cancelled, already-stopped, unknown, archived, invalid, and in-channel channel_stop calls", async () => {
    const h = await createHarness();
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-done",
      taskId: "task-completed",
      ownerAgentId: "a-mikhail",
      text: "Already finished",
      state: "completed",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-cancelled",
      taskId: "task-cancelled",
      ownerAgentId: "a-mikhail",
      text: "Already cancelled",
      state: "cancelled",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-paused",
      taskId: "task-paused",
      ownerAgentId: "a-mikhail",
      text: "Already paused",
      state: "paused",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-failed",
      taskId: "task-failed",
      ownerAgentId: "a-mikhail",
      text: "Already failed",
      state: "failed",
    });

    for (const taskId of ["task-completed", "task-cancelled", "task-paused", "task-failed"]) {
      const res = await h.callTool("channel_stop", { channelId: h.channel.id, taskId });
      expect(res.success).toBe(false);
    }

    const unknownWhenEmpty = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-missing" });
    expect(unknownWhenEmpty.success).toBe(true);
    expect(unknownWhenEmpty.json).toEqual({
      accepted: false,
      channelId: h.channel.id,
      taskId: "task-missing",
      reason: sourceText("error.backend.channelTaskNotFound"),
      activeRuns: [],
    });

    expect((await h.callTool("channel_stop", { channelId: "no-such-channel", taskId: "task-completed" })).success).toBe(
      false,
    );
    expect((await h.callTool("channel_stop", { channelId: "", taskId: "task-completed" })).success).toBe(false);
    expect(
      (await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-completed", extra: 1 })).success,
    ).toBe(false);

    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-in-ch",
      taskId: "task-in-ch",
      ownerAgentId: "a-aoife",
      text: "Active channel task",
      state: "running",
      assignmentId: "asg-in-ch",
      turnId: "turn-in-ch",
    });
    h.setState({ channelForThread: h.channel.id });
    const insideChannel = await h.callTool(
      "channel_stop",
      { channelId: h.channel.id, taskId: "task-in-ch" },
      "thread-ch-task",
      "turn-in-ch",
    );
    expect(insideChannel.success).toBe(false);
    expect(insideChannel.text).toContain("direct chat");

    h.setState({ channelForThread: null });
    await Effect.runPromise(
      h.channels.command(
        {
          type: "stop",
          operationId: "op-stop-before-archive",
          channelId: h.channel.id,
          taskId: "task-in-ch",
          recipientAgentId: null,
        },
        h.localActor,
      ),
    );
    await Effect.runPromise(
      h.channels.command({ type: "archive", operationId: "op-archive-ch", channelId: h.channel.id }, h.localActor),
    );
    const archived = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-paused" });
    expect(archived.success).toBe(false);
    expect(archived.text).toContain(sourceText("error.backend.channelArchived"));
  });

  it("lists up to 10 stoppable active runs without changing state when taskId is omitted or unknown, then stops the chosen run", async () => {
    const h = await createHarness();
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-finished",
      taskId: "task-finished",
      ownerAgentId: "a-vladislava",
      text: "Already finished work",
      state: "completed",
    });
    for (let i = 1; i <= 12; i += 1) {
      seedChannelRun(h.channels, {
        channelId: h.channel.id,
        messageId: `msg-active-${i}`,
        taskId: `task-active-${i}`,
        ownerAgentId: i % 2 === 0 ? "a-mikhail" : "a-vladislava",
        text: `Active run ${i} first line\nSecond line details`,
        state: i === 12 ? "running" : "queued",
        ...(i === 12 ? { assignmentId: "asg-12", turnId: "turn-12" } : {}),
      });
    }

    const listed = await h.callTool("channel_stop", { channelId: h.channel.id });
    expect(listed.success).toBe(true);
    expect(listed.json?.accepted).toBe(false);
    expect(listed.json?.channelId).toBe(h.channel.id);
    const rawRuns = Array.isArray(listed.json?.activeRuns) ? listed.json.activeRuns : [];
    const runs = rawRuns.filter(isDynamicRecord);
    expect(runs).toHaveLength(10);
    expect(runs[0]).toEqual({
      taskId: "task-active-12",
      owner: "Mikhail",
      state: "running",
      firstLine: "Active run 12 first line",
    });
    expect(runs.map((run) => run.taskId)).not.toContain("task-finished");
    expect(runs.map((run) => run.taskId)).not.toContain("task-active-1");
    expect(runs.map((run) => run.taskId)).not.toContain("task-active-2");

    const unknown = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-unknown" });
    expect(unknown.success).toBe(true);
    expect(unknown.json?.accepted).toBe(false);
    expect(unknown.json?.taskId).toBe("task-unknown");
    expect(unknown.json?.reason).toBe(sourceText("error.backend.channelTaskNotFound"));
    expect(Array.isArray(unknown.json?.activeRuns) ? unknown.json.activeRuns : []).toHaveLength(10);

    expect(h.channels.store.task(h.channel.id, "task-active-12")?.state).toBe("running");
    expect(h.interrupted).toHaveLength(0);
    expect(
      h.channels.store.messages(h.channel.id).filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE),
    ).toHaveLength(0);

    const chosenId = typeof runs[0]?.taskId === "string" ? runs[0].taskId : "";
    const stopped = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: chosenId });
    expect(stopped.success).toBe(true);
    expect(stopped.json).toEqual({
      accepted: true,
      channelId: h.channel.id,
      taskId: "task-active-12",
      stoppedTaskIds: ["task-active-12"],
    });
    expect(h.channels.store.task(h.channel.id, "task-active-12")?.state).toBe("paused");
    expect(h.interrupted).toEqual([expect.objectContaining({ agentId: "a-mikhail", turnId: "turn-12" })]);
    expect(
      h.channels.store.messages(h.channel.id).filter((entry) => entry.message.itemType === CHANNEL_CHANGE_ITEM_TYPE),
    ).toHaveLength(1);
  });

  it("omits runs with a hidden or view-only owner from the activeRuns list", async () => {
    const levels = new Map<string, AgentAccessLevel>([
      ["owner-1:a-aoife", "manage"],
      ["owner-1:a-vladislava", "manage"],
      ["owner-1:a-mikhail", "none"],
    ]);
    const h = await createHarness({
      personAgentLevel: (personId, agentId) => levels.get(`${personId}:${agentId}`) ?? "manage",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-visible",
      taskId: "task-visible",
      ownerAgentId: "a-vladislava",
      text: "Visible active run",
      state: "running",
      assignmentId: "asg-vis",
      turnId: "turn-vis",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-hidden",
      taskId: "task-hidden",
      ownerAgentId: "a-mikhail",
      text: "Hidden owner active run",
      state: "running",
      assignmentId: "asg-hid",
      turnId: "turn-hid",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-parent-mixed",
      taskId: "task-parent-mixed",
      ownerAgentId: "a-vladislava",
      text: "Parent with hidden child",
      state: "waiting",
    });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-parent-mixed",
      taskId: "task-child-hidden",
      parentTaskId: "task-parent-mixed",
      rootTaskId: "task-parent-mixed",
      ownerAgentId: "a-mikhail",
      text: "Hidden child subtask",
      state: "running",
      assignmentId: "asg-child-hid",
      turnId: "turn-child-hid",
    });

    const listed = await h.callTool("channel_stop", { channelId: h.channel.id });
    expect(listed.success).toBe(true);
    expect(listed.json).toEqual({
      accepted: false,
      channelId: h.channel.id,
      activeRuns: [
        {
          taskId: "task-visible",
          owner: "Vladislava",
          state: "running",
          firstLine: "Visible active run",
        },
      ],
    });

    const unknown = await h.callTool("channel_stop", { channelId: h.channel.id, taskId: "task-nope" });
    expect(unknown.success).toBe(true);
    expect(unknown.json).toEqual({
      accepted: false,
      channelId: h.channel.id,
      taskId: "task-nope",
      reason: sourceText("error.backend.channelTaskNotFound"),
      activeRuns: [
        {
          taskId: "task-visible",
          owner: "Vladislava",
          state: "running",
          firstLine: "Visible active run",
        },
      ],
    });
  });

  it("refuses welcome, reminder, and late browser takeover hidden triggers backed by MailboxStore", async () => {
    const h = await createHarness({ useRealMailbox: true });
    seedChannelRun(h.channels, {
      channelId: h.channel.id,
      messageId: "msg-trigger-guard",
      taskId: "task-trigger-guard",
      ownerAgentId: "a-mikhail",
      text: "Protected against hidden triggers",
      state: "running",
      assignmentId: "asg-trigger",
      turnId: "turn-trigger-ch",
    });

    const startTurn = async (
      turnId: string,
      extra: { welcome?: boolean; reminder?: { current(): boolean }; takeoverAnswer?: boolean },
    ) => {
      const receipt = await Effect.runPromise(
        h.mailbox.enqueue({
          sender: { kind: "user" },
          senderMember: h.localActor,
          recipientAgentIds: ["a-aoife"],
          text: `Automated trigger ${turnId}`,
          ...extra,
        }),
      );
      const deliveryId = receipt.deliveries[0]?.id;
      if (!deliveryId) throw new Error("Expected delivery id");
      await Effect.runPromise(h.mailbox.markStarting(deliveryId));
      await Effect.runPromise(h.mailbox.markRunning(deliveryId, turnId));
    };

    await startTurn("turn-welcome", { welcome: true });
    await startTurn("turn-takeover", { takeoverAnswer: true });
    await startTurn("turn-reminder", { reminder: { current: () => true } });
    await startTurn("turn-real-person", {});

    for (const turnId of ["turn-welcome", "turn-takeover", "turn-reminder"]) {
      const stopAttempt = await h.callTool(
        "channel_stop",
        { channelId: h.channel.id, taskId: "task-trigger-guard" },
        "thread-a-aoife",
        turnId,
      );
      expect(stopAttempt.success).toBe(false);
      const listAttempt = await h.callTool("channel_stop", { channelId: h.channel.id }, "thread-a-aoife", turnId);
      expect(listAttempt.success).toBe(false);
      expect(listAttempt.json?.activeRuns).toBeUndefined();
      expect(listAttempt.text).not.toContain("task-trigger-guard");
    }

    expect(h.channels.store.task(h.channel.id, "task-trigger-guard")?.state).toBe("running");
    expect(h.interrupted).toHaveLength(0);

    const allowed = await h.callTool(
      "channel_stop",
      { channelId: h.channel.id, taskId: "task-trigger-guard" },
      "thread-a-aoife",
      "turn-real-person",
    );
    expect(allowed.success).toBe(true);
    expect(h.channels.store.task(h.channel.id, "task-trigger-guard")?.state).toBe("paused");
  });
});

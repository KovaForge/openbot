import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary, ChannelMessage, ChannelTask } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentClient } from "../agent-client";
import { ChannelImages } from "../channel-images";
import { ChannelService } from "../channel-service";
import type { FreeResetActionResult, FreeResetModeToolInput } from "../free-reset-mode";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import type { AppServerRequest, DynamicToolResult } from "../protocol";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./openbot-tool-router";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openbot-tool-router-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeAgent(id: string, name: string, threadId: string): AgentSummary {
  return {
    id,
    name,
    title: "",
    description: "",
    notifications: true,
    provider: "claude",
    model: "claude-sonnet-5-6",
    reasoningEffort: "medium",
    threadId,
    workspacePath: `/tmp/${id}`,
    preview: "",
    updatedAt: "2026-12-26T00:00:00.000Z",
    avatarSeed: "seed-1",
    avatarHue: 215,
    avatarUrl: null,
  };
}

function makeTask(channelId: string, id: string, requestMessageId: string, ownerAgentId: string): ChannelTask {
  return {
    id,
    channelId,
    parentTaskId: null,
    rootTaskId: id,
    ownerAgentId,
    requestMessageId,
    instruction: "Check free-reset mode",
    expectedResult: "Done",
    attachmentDraftIds: [],
    sourceMessageIds: [requestMessageId],
    dependencies: [],
    resources: [],
    state: "running",
    revision: 1,
    assignmentCount: 1,
    error: null,
  };
}

function makeMessage(
  channelId: string,
  id: string,
  taskId: string,
  author: ChannelMessage["author"],
  sequence: number,
): ChannelMessage {
  return {
    id,
    channelId,
    sequence,
    author,
    taskId,
    superseded: false,
    message: {
      id,
      author: "user",
      text: "free-reset request",
      createdAt: "2026-12-26T05:00:00.000Z",
      status: "completed",
    },
  };
}

async function createRouterFixture() {
  const root = makeTempDir();
  const db = new OpenBotDatabase(root);
  await Effect.runPromise(db.initialize());
  const agent = makeAgent("a1", "Alpha", "thread-direct");
  const mailbox = new MailboxStore(root, root, db);
  const images = new ChannelImages(root);
  const channels = new ChannelService(db, mailbox, images, {
    agents: () => [agent],
    generate: () => Effect.succeed(""),
    schedule: () => {},
    interrupt: () => Effect.void,
    busy: () => false,
    usageLimited: () => false,
    changed: () => {},
    error: () => {},
    localActor: () => ({ id: "p1", name: "User" }),
  });
  await Effect.runPromise(
    channels.command(
      {
        type: "save",
        operationId: "create-ch",
        channelId: "ch-1",
        draft: {
          name: "Dev",
          title: "",
          instructions: "",
          members: [{ agentId: "a1" }],
          leadAgentId: "a1",
          requireMixedModelFamilies: false,
        },
      },
      { id: "p1", name: "User" },
    ),
  );
  const channel = channels.store.get("ch-1");
  const channelThreadId = channels.store.context("ch-1", "a1").threadId;

  const personTask = makeTask("ch-1", "task-person", "msg-person", "a1");
  const routineTask = makeTask("ch-1", "task-routine", "msg-routine", "a1");
  channels.store.update(
    channel,
    {
      messages: [
        makeMessage("ch-1", "msg-person", "task-person", { kind: "member", id: "p1", name: "User" }, 1),
        makeMessage(
          "ch-1",
          "msg-routine",
          "task-routine",
          { kind: "member", id: "routine:nightly", name: "Nightly Routine" },
          2,
        ),
      ],
      tasks: [personTask, routineTask],
      assignments: [
        {
          id: "asg-person",
          channelId: "ch-1",
          taskId: "task-person",
          agentId: "a1",
          taskRevision: 1,
          requestMessageId: "msg-person",
          resources: [],
          deliveryId: null,
          turnId: "turn-ch-person",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
        {
          id: "asg-routine",
          channelId: "ch-1",
          taskId: "task-routine",
          agentId: "a1",
          taskRevision: 1,
          requestMessageId: "msg-routine",
          resources: [],
          deliveryId: null,
          turnId: "turn-ch-routine",
          state: "running",
          throughSequence: 0,
          summaryVersion: 0,
          awaitedTaskIds: [],
          pendingRevision: null,
          pendingOutcome: null,
        },
      ],
    },
    "seed-tasks",
  );

  const calls: FreeResetModeToolInput[] = [];
  const fakeMailbox = {
    findDeliveriesByTurn: (_agentId: string, turnId: string) =>
      turnId === "turn-direct-person"
        ? [{ delivery: { id: "d1", messageId: "m-direct", sender: { kind: "user", id: "p1" } } }]
        : [],
    openTeammateRequestIds: () => [],
    turnServesExternalChat: () => false,
    senderMember: () => ({ id: "p1", name: "User" }),
    resolveAttachment: () => Effect.succeed(null),
  };
  const fakeConversation = {
    agentForThread: (threadId: string) =>
      threadId === "thread-direct" || threadId === channelThreadId ? "a1" : undefined,
    publicThreadId: (_agentId: string, threadId: string) => threadId,
    isExecutionThread: () => false,
  };
  const fakeMessaging = {
    store: {
      linkForThread: () => null,
    },
  };
  const fakeTasks = {
    isPersonThread: () => true,
    taskForThread: () => null,
    recent: () => [],
  };
  const fakeHooks = {
    listAgents: () => [agent],
    redactMcp: (text: string) => text,
    redactMcpForAgent: (text: string) => text,
    toolSucceeded: () => {},
    emitError: (code: string, error: unknown) => {
      throw new Error(`Unexpected router error (${code}): ${String(error)}`);
    },
    freeResetMode: (input: FreeResetModeToolInput) =>
      Effect.sync((): FreeResetActionResult => {
        calls.push(input);
        return {
          active: input.action === "start",
          phase: input.action === "start" ? "active" : "idle",
          family: input.action === "start" ? (input.family ?? null) : null,
          startedAt: null,
          until: input.action === "start" ? (input.until ?? null) : null,
          excludedAgentIds: input.excludedAgentIds ?? [],
          agents: [],
        };
      }),
  };
  const options = {
    store: { get: (id: string) => (id === "a1" ? agent : undefined), list: () => [agent] },
    mailbox: fakeMailbox,
    mailboxSync: {},
    conversation: fakeConversation,
    attention: { takeOwnerCardHandOver: () => false },
    browser: {},
    browserUploads: {},
    attachments: {},
    channels,
    messaging: fakeMessaging,
    hostedSites: {},
    routines: {},
    memories: {},
    waits: {},
    tasks: fakeTasks,
    messagePins: {},
    drain: {},
    tables: null,
    sidebarLayout: null,
    libraryFolders: null,
    hooks: fakeHooks,
  };

  // biome-ignore lint/nursery/noUnsafeTypeAssertion: Test double supplies only dependencies reached by free_reset_mode.
  const router = new OpenBotToolRouter(options as unknown as OpenBotToolRouterOptions);

  const invoke = async (threadId: string, turnId: string, args: FreeResetModeToolInput): Promise<DynamicToolResult> => {
    let response: DynamicToolResult | undefined;
    const client = {
      provider: "claude",
      running: true,
      respond: (_id: AppServerRequest["id"], result: DynamicToolResult) => {
        response = result;
      },
      respondError: (_id: AppServerRequest["id"], error: { message: string }) => {
        throw new Error(`Unexpected respondError: ${error.message}`);
      },
    };
    const request: AppServerRequest = {
      id: `req-${turnId}-${args.action}`,
      method: "item/tool/call",
      params: {
        namespace: "openbot",
        tool: "free_reset_mode",
        threadId,
        turnId,
        callId: `call-${turnId}-${args.action}`,
        arguments: args,
      },
    };
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: Test double supplies only the client fields used by handle().
    await Effect.runPromise(router.handle(client as unknown as AgentClient, request));
    if (!response) throw new Error("Router did not respond.");
    return response;
  };

  return { db, channelThreadId, calls, invoke };
}

describe("OpenBotToolRouter free_reset_mode authorization", () => {
  it("allows local person in a channel, rejects channel routines, and allows direct person chats", async () => {
    const f = await createRouterFixture();
    try {
      const startArgs: FreeResetModeToolInput = {
        action: "start",
        family: "google",
        until: "2026-12-27T07:42:00+08:00",
      };

      const chPersonStart = await f.invoke(f.channelThreadId, "turn-ch-person", startArgs);
      expect(chPersonStart.success).toBe(true);
      const chPersonStop = await f.invoke(f.channelThreadId, "turn-ch-person", { action: "stop" });
      expect(chPersonStop.success).toBe(true);

      const chRoutineStart = await f.invoke(f.channelThreadId, "turn-ch-routine", startArgs);
      expect(chRoutineStart.success).toBe(false);
      const firstItem = chRoutineStart.contentItems[0];
      expect(firstItem?.type === "inputText" ? firstItem.text : "").toContain("Only a person's message");
      const chRoutineStop = await f.invoke(f.channelThreadId, "turn-ch-routine", { action: "stop" });
      expect(chRoutineStop.success).toBe(false);
      const chPersonExclude = await f.invoke(f.channelThreadId, "turn-ch-person", {
        action: "set_excluded",
        excludedAgentIds: ["a1"],
      });
      expect(chPersonExclude.success).toBe(true);
      const chRoutineExclude = await f.invoke(f.channelThreadId, "turn-ch-routine", {
        action: "set_excluded",
        excludedAgentIds: ["a1"],
      });
      expect(chRoutineExclude.success).toBe(false);
      const chRoutineStatus = await f.invoke(f.channelThreadId, "turn-ch-routine", { action: "status" });
      expect(chRoutineStatus.success).toBe(true);

      const directStart = await f.invoke("thread-direct", "turn-direct-person", startArgs);
      expect(directStart.success).toBe(true);
      const directExclude = await f.invoke("thread-direct", "turn-direct-person", {
        action: "set_excluded",
        excludedAgentIds: [],
      });
      expect(directExclude.success).toBe(true);
      const directStop = await f.invoke("thread-direct", "turn-direct-person", { action: "stop" });
      expect(directStop.success).toBe(true);

      expect(f.calls.map((call) => call.action)).toEqual([
        "start",
        "stop",
        "set_excluded",
        "status",
        "start",
        "set_excluded",
        "stop",
      ]);
    } finally {
      f.db.close();
    }
  });
});

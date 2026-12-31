import type { AgentEvent, AgentSummary, ConversationMessageSender, ConversationSnapshot } from "@openbot/contracts/ipc";
import { uiBlockAnswersFromResponse } from "@openbot/contracts/ui-blocks";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClient } from "../agent-client";
import type { AppServerRequest, DynamicToolResult } from "../protocol";
import { AttentionRegistry, type AttentionRegistryOptions, type PromptResponder } from "./attention-registry";
import {
  ChannelComputerHandoff,
  type ChannelComputerHandoffRequest,
  type ChannelComputerHandoffStore,
  type PersistedChannelComputerHandoffs,
  resolveChannelHandoffRequesters,
} from "./channel-computer-handoff";
import type { ClientComputer } from "./client-computer-tools";
import { COMPUTER_HANDOFF_ACTION_ID, COMPUTER_WORK_HERE_ACTION_ID } from "./computer-handoff-card";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./openbot-tool-router";

const AGENT_ID = "a1";
const CHANNEL_THREAD = "thread-channel";
const REQUESTER: ConversationMessageSender = { id: "member-1", name: "Mia" };
const REQUEST_TEXT = "Start the game on gaming-laptop from /home/mia/games";
const COMMAND = "run /home/mia/games/start.sh";

const handoffs: ChannelComputerHandoff[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const handoff of handoffs.splice(0)) handoff.dispose();
});

function createFixture(store?: ChannelComputerHandoffStore) {
  const agent: AgentSummary = {
    id: AGENT_ID,
    name: "Alpha",
    title: "",
    description: "",
    notifications: true,
    provider: "claude",
    model: "test-model",
    reasoningEffort: "medium",
    threadId: "thread-direct",
    workspacePath: "/tmp/a1",
    preview: "",
    updatedAt: null,
    avatarSeed: "a1",
    avatarHue: null,
    avatarUrl: null,
  };
  const snapshot: ConversationSnapshot = {
    agentId: AGENT_ID,
    threadId: CHANNEL_THREAD,
    activeTurnId: null,
    revision: 0,
    messages: [],
  };
  const events: AgentEvent[] = [];
  const privateThreads: { agentId: string; memberId: string }[] = [];
  const privateTurns: { text: string; senderId: string }[] = [];
  const channelNotes: string[] = [];
  const results = new Map<AppServerRequest["id"], DynamicToolResult>();
  const task = { id: "task-1", access: true, request: true, people: [REQUESTER.id] };
  const allowed = new Set<string>();
  const ran: string[] = [];

  const clientComputer: ClientComputer = {
    computers: () => [
      {
        id: "machine-1",
        name: "gaming-laptop",
        platform: "linux",
        home: "/home/mia",
        shell: "/bin/bash",
        access: "ask",
        computerUse: true,
      },
    ],
    lostComputers: () => [],
    hadComputerUse: () => false,
    waitForComputerUse: () => Effect.void,
    canContinueWithAgent: () => allowed.has(AGENT_ID),
    hasContinueAgent: () => allowed.has(AGENT_ID),
    addContinueAgent: (_memberId, _computerId, agentId) => {
      allowed.add(agentId);
    },
    call: () => Effect.die(new Error("A channel turn reached the computer without consent.")),
    callAs: (requester, owner, _computerId, _agent, _command, _via, fromChannel) =>
      Effect.sync(() => {
        ran.push(`${requester}:${owner}:${String(fromChannel)}`);
        return { text: "started", image: null };
      }),
  };
  const handoff = new ChannelComputerHandoff({
    clientComputer,
    serverId: () => "server-1",
    personAgentLevel: (memberId) => (memberId === REQUESTER.id && task.access ? "chat" : "none"),
    createPrivateThread: (agentId, memberId) => {
      privateThreads.push({ agentId, memberId });
      return { taskId: `private-${privateThreads.length}`, threadId: `private-thread-${privateThreads.length}` };
    },
    startPrivateTurn: ({ text, senderMember }) =>
      Effect.sync(() => {
        privateTurns.push({ text, senderId: senderMember.id });
      }),
    postOfflineNote: () => {},
    postChannelNote: ({ text }) => Effect.sync(() => channelNotes.push(text)),
    fork: (work) => Effect.runSync(work),
    ...(store ? { store } : {}),
  });
  handoffs.push(handoff);

  const conversation = {
    agentForThread: (threadId: string) => (threadId === CHANNEL_THREAD ? AGENT_ID : undefined),
    publicThreadId: (_agentId: string, threadId: string) => threadId,
    requireKnownAgent: () => agent,
    isExecutionThread: () => false,
    ensureSnapshot: () => snapshot,
    emitConversation: () => {
      snapshot.revision += 1;
    },
  };
  const attentionOptions = {
    conversation,
    browser: {
      listTabs: () => [],
      toolCanUseTab: () => false,
      beginTakeover: () => Effect.succeed(false),
      endTakeover: () => {},
    },
    hostedSites: { prepareApproval: () => Effect.succeed(null), resolveApproval: () => Effect.void },
    routines: { markNeedsAttention: () => {}, markRunningForTurn: () => {}, runsTurn: () => false },
    emit: (event: AgentEvent) => events.push(event),
    emitError: (code: string, error: unknown) => {
      throw new Error(`Unexpected attention error (${code}): ${String(error)}`);
    },
    emitRuntimeSnapshot: () => {},
  };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: The fixture supplies the dependencies that a card in a channel reaches.
  const attention = new AttentionRegistry(attentionOptions as unknown as AttentionRegistryOptions);

  const request = (): ChannelComputerHandoffRequest | null =>
    task.request
      ? {
          channelId: "ch-1",
          channelTaskId: task.id,
          memberId: REQUESTER.id,
          senderMember: REQUESTER,
          text: REQUEST_TEXT,
        }
      : null;
  const routerOptions = {
    store: { get: () => agent, list: () => [agent] },
    mailbox: {
      findDeliveriesByTurn: () => [
        { delivery: { id: "d1", messageId: "m1", sender: { kind: "user", id: REQUESTER.id } } },
      ],
      senderMember: () => REQUESTER,
      isScriptDelivery: () => false,
      isReminderDelivery: () => false,
      messagingOrigin: () => null,
      turnServesExternalChat: () => false,
      openTeammateRequestIds: () => [],
    },
    mailboxSync: {},
    conversation,
    attention,
    browser: {},
    browserUploads: {},
    attachments: {},
    clientComputer,
    channels: { hooks: {}, store: { channelForThread: (id: string) => (id === CHANNEL_THREAD ? "ch-1" : null) } },
    messaging: { store: { linkForThread: () => null } },
    hostedSites: {},
    routines: {},
    memories: {},
    waits: {},
    tasks: { isPersonThread: () => false, taskForThread: () => null, recent: () => [] },
    messagePins: {},
    drain: {},
    tables: null,
    sidebarLayout: null,
    libraryFolders: null,
    channelPeople: () => new Set(task.people),
    sentHere: () => false,
    hooks: {
      listAgents: () => [agent],
      redactMcp: (text: string) => text,
      redactMcpForAgent: (text: string) => text,
      toolSucceeded: () => {},
      showWaitLine: () => {},
      endWaitLine: () => {},
      providerVersion: () => null,
      emitError: (code: string, error: unknown) => {
        throw new Error(`Unexpected router error (${code}): ${String(error)}`);
      },
      offerChannelComputerHandoff: (
        _channelId: string,
        agentId: string,
        _turnId: string,
        requesters: Parameters<ChannelComputerHandoff["offer"]>[1],
        people?: readonly string[] | null,
      ) =>
        Effect.sync(() =>
          handoff.offer(agentId, resolveChannelHandoffRequesters(requesters, people, request()), request()),
        ),
    },
  };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: The fixture supplies the dependencies that user_computer reaches.
  const router = new OpenBotToolRouter(routerOptions as unknown as OpenBotToolRouterOptions);
  const client = {
    provider: "claude",
    running: true,
    respond: (id: AppServerRequest["id"], result: DynamicToolResult) => {
      results.set(id, result);
    },
    respondError: (_id: AppServerRequest["id"], error: { message: string }) => {
      throw new Error(`Unexpected respondError: ${error.message}`);
    },
  };
  let nextCall = 1;
  const callComputer = async (limits: Pick<AppServerRequest, "detachAfterMs"> = {}): Promise<number> => {
    const id = nextCall++;
    await Effect.runPromise(
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: The fixture supplies the client fields that handle() uses.
      router.handle(client as unknown as AgentClient, {
        id,
        method: "item/tool/call",
        params: {
          namespace: "openbot",
          tool: "user_computer",
          threadId: CHANNEL_THREAD,
          turnId: "turn-1",
          callId: `call-${id}`,
          arguments: { action: "run", command: COMMAND },
        },
        ...limits,
      }),
    );
    return id;
  };
  const cards = () => snapshot.messages.flatMap((message) => (message.uiBlock ? [message.uiBlock] : []));
  const answer = (requestId: number, actionId: string | null, responder?: PromptResponder) => {
    const spec = cards()[0]?.spec;
    if (!spec) throw new Error("The channel has no card.");
    const answers = actionId === null ? {} : uiBlockAnswersFromResponse(spec, { actionId });
    return Effect.runPromise(attention.respondToPrompt({ requestId, answers }, responder));
  };
  const resultText = (id: number): string => {
    const item = results.get(id)?.contentItems[0];
    return item?.type === "inputText" ? item.text : "";
  };
  const channelText = () => JSON.stringify({ snapshot, events, channelNotes });
  const expectNothingMoved = () => {
    expect(privateThreads).toEqual([]);
    expect(privateTurns).toEqual([]);
    expect(channelNotes).toEqual([]);
  };
  return {
    task,
    handoff,
    attention,
    results,
    privateThreads,
    privateTurns,
    channelNotes,
    allowed,
    ran,
    callComputer,
    cards,
    answer,
    resultText,
    channelText,
    expectNothingMoved,
  };
}

const AS_REQUESTER: PromptResponder = { sender: REQUESTER, privileged: false };

describe("user_computer in a channel", () => {
  it("only asks the requester, and moves nothing by itself", async () => {
    const f = createFixture();
    const call = await f.callComputer();
    f.expectNothingMoved();
    expect(f.results.has(call)).toBe(false);
    expect(f.cards()).toHaveLength(1);
    expect(f.cards()[0]?.spec.title).toContain("Mia");
    for (const secret of ["gaming-laptop", "/home/mia", COMMAND]) expect(f.channelText()).not.toContain(secret);
  });

  it("starts the private work once, with the original request, after the requester approves", async () => {
    const f = createFixture();
    const call = await f.callComputer();
    await f.answer(call, COMPUTER_HANDOFF_ACTION_ID, AS_REQUESTER);

    expect(f.privateThreads).toEqual([{ agentId: AGENT_ID, memberId: REQUESTER.id }]);
    expect(f.privateTurns).toEqual([{ text: REQUEST_TEXT, senderId: REQUESTER.id }]);
    expect(f.channelNotes).toHaveLength(1);
    expect(f.channelNotes[0]).toContain("openbot://chat/server-1/a1?thread=private-1");
    expect(f.results.get(call)?.success).toBe(true);
    expect(f.resultText(call)).toContain("approved");

    const repeat = await f.callComputer();
    expect(f.resultText(repeat)).toContain("already approved");
    f.handoff.finish("private-thread-1", "completed");
    f.handoff.finish("private-thread-1", "completed");
    const afterwards = await f.callComputer();
    expect(f.resultText(afterwards)).toContain("already approved");

    expect(f.cards()).toHaveLength(1);
    expect(f.privateTurns).toHaveLength(1);
    expect(f.channelNotes).toHaveLength(2);
    for (const secret of ["gaming-laptop", "/home/mia", COMMAND]) expect(f.channelText()).not.toContain(secret);
  });

  it("runs in the channel after the requester chooses to work there, and does not ask again", async () => {
    const f = createFixture();
    const call = await f.callComputer();
    expect(f.cards()[0]?.spec).toMatchObject({ actions: [{ id: COMPUTER_WORK_HERE_ACTION_ID }, {}, {}] });
    await f.answer(call, COMPUTER_WORK_HERE_ACTION_ID, AS_REQUESTER);
    expect([...f.allowed]).toEqual([AGENT_ID]);

    const first = await f.callComputer();
    f.task.id = "task-2";
    const second = await f.callComputer();
    expect(f.results.get(first)?.success).toBe(true);
    expect(f.results.get(second)?.success).toBe(true);
    expect(f.ran).toEqual(["member-1:member-1:true", "member-1:member-1:true"]);
    expect(f.cards()).toHaveLength(1);
    f.expectNothingMoved();
  });

  it("refuses an allowed computer when another person joined the request", async () => {
    const f = createFixture();
    f.allowed.add(AGENT_ID);
    f.task.people = [REQUESTER.id, "member-2"];
    const call = await f.callComputer();
    expect(f.results.get(call)?.success).toBe(false);
    expect(f.ran).toEqual([]);
    expect(f.cards()).toEqual([]);
  });

  it.each<[string, PromptResponder | undefined]>([
    ["another member", { sender: { id: "member-2", name: "Eve" }, privileged: false }],
    ["an admin", { sender: { id: "admin-1", name: "Ada" }, privileged: true }],
    ["an answer without a person", { privileged: true }],
    ["no responder", undefined],
    ["a timer", { sender: REQUESTER, privileged: true, automatic: true }],
    ["a teammate agent", { sender: REQUESTER, privileged: true, teammate: "Beta" }],
  ])("refuses %s, and leaves the card open for the requester", async (_name, responder) => {
    const f = createFixture();
    const call = await f.callComputer();
    for (const action of [COMPUTER_WORK_HERE_ACTION_ID, COMPUTER_HANDOFF_ACTION_ID, "stay", null])
      await expect(f.answer(call, action, responder)).rejects.toThrow();
    f.expectNothingMoved();
    expect(f.results.has(call)).toBe(false);
    await f.answer(call, COMPUTER_HANDOFF_ACTION_ID, AS_REQUESTER);
    expect(f.privateTurns).toHaveLength(1);
  });

  it.each([["stay"], [null]])(
    "stays in the channel when the requester declines (%s), and does not ask again",
    async (action) => {
      const f = createFixture();
      const call = await f.callComputer();
      await f.answer(call, action, AS_REQUESTER);
      expect(f.resultText(call)).toContain("Nothing moved");
      const repeat = await f.callComputer();
      expect(f.resultText(repeat)).toContain("chose not to use");
      f.expectNothingMoved();
      expect(f.cards()).toHaveLength(1);

      f.task.id = "task-2";
      await f.callComputer();
      expect(f.cards()).toHaveLength(2);
    },
  );

  it("remembers a decline for the same channel task after a restart", async () => {
    let saved: PersistedChannelComputerHandoffs | null = null;
    const store: ChannelComputerHandoffStore = {
      load: () => Effect.sync(() => structuredClone(saved)),
      save: (state) =>
        Effect.sync(() => {
          saved = structuredClone(state);
        }),
    };
    const before = createFixture(store);
    await Effect.runPromise(before.handoff.restore());
    const call = await before.callComputer();
    await before.answer(call, "stay", AS_REQUESTER);

    const after = createFixture(store);
    await Effect.runPromise(after.handoff.restore());
    const repeat = await after.callComputer();
    expect(after.resultText(repeat)).toContain("chose not to use");
    expect(after.cards()).toEqual([]);
    after.expectNothingMoved();
  });

  it("does not treat a message that closes the card as an answer", async () => {
    const f = createFixture();
    const call = await f.callComputer();
    f.attention.releaseForUserMessage(AGENT_ID, CHANNEL_THREAD, "turn-1");
    expect(f.resultText(call)).toContain("Nothing moved");
    expect(f.resultText(call)).not.toContain("chose not to use");
    f.expectNothingMoved();
    await f.callComputer();
    expect(f.cards()).toHaveLength(2);
  });

  it("shows one card for parallel calls", async () => {
    const f = createFixture();
    const first = await f.callComputer();
    const second = await f.callComputer();
    expect(f.cards()).toHaveLength(1);
    expect(f.resultText(second)).toContain("already asks");
    await f.answer(first, COMPUTER_HANDOFF_ACTION_ID, AS_REQUESTER);
    expect(f.privateTurns).toHaveLength(1);
  });

  it("checks chat access again when the requester approves", async () => {
    const f = createFixture();
    const call = await f.callComputer();
    f.task.access = false;
    await expect(f.answer(call, COMPUTER_HANDOFF_ACTION_ID, AS_REQUESTER)).rejects.toThrow();
    f.expectNothingMoved();
  });

  it("says that approval is still needed when the provider stops the call, and can ask again", async () => {
    vi.useFakeTimers();
    const f = createFixture();
    const call = await f.callComputer({ detachAfterMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.resultText(call)).toContain("still needs their approval");
    expect(f.cards()[0]?.state.status).toBe("expired");
    f.expectNothingMoved();
    await f.callComputer();
    expect(f.cards()).toHaveLength(2);
  });

  it("shows no card for a request that nobody can approve", async () => {
    const f = createFixture();
    f.task.request = false;
    const call = await f.callComputer();
    expect(f.resultText(call)).toContain("does not work in a channel");
    expect(f.cards()).toEqual([]);
    f.expectNothingMoved();
  });
});

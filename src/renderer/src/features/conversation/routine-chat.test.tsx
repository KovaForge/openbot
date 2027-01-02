import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationThreads } from "../agent-threads/conversation-threads";
import type { ConversationProps } from "./conversation-types";
import { RoutineRequestCards } from "./RoutineRequestCards";
import { chatRoutineRequests } from "./routine-requests";
import { createThreadComposerActions } from "./stores/thread-composer-actions";

const task = { id: "task-1", agentId: "agent-1", threadId: "thread-1", routineId: "routine-1", title: "Morning check" };

const prompt = {
  type: "prompt" as const,
  requestId: "request-1",
  agentId: "agent-1",
  threadId: "thread-1",
  turnId: "turn-1",
  questions: [
    {
      id: "choice",
      header: "Plan",
      question: "Which plan?",
      options: [{ label: "First plan", description: "" }],
      isOther: false,
      isSecret: false,
    },
  ],
};

// The controller and the card read many parts of their inputs; these tests set only the parts they check.
function partial<T>(values: object): T {
  const set = new Map(Object.entries(values));
  const empty = new Proxy({}, { get: (_target, key) => set.get(String(key)) ?? (() => undefined) });
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double that holds only the parts under test
  return empty as T;
}

type Approval = Parameters<typeof conversationThreads>[0]["approvals"];

const replied = { id: "message-1", author: "assistant", text: "Do that one?", createdAt: "2027-01-01T00:00:00.000Z" };

function setup(inThread = false, approvals: Approval = []) {
  const calls = {
    send: vi.fn(async () => true),
    open: vi.fn(),
    sendMain: vi.fn(async () => true),
    answer: vi.fn(async () => true),
  };
  type Input = Parameters<typeof conversationThreads>[0];
  const threads = conversationThreads({
    canChat: true,
    canManage: true,
    agent: { id: "agent-1", threadId: null, updatedAt: "2027-01-01T00:00:00.000Z" },
    tasks: partial<Input["tasks"]>({
      snapshot: () => ({ tasks: [task], limit: 1 }),
      routineCards: () => true,
      conversation: () => ({ messages: [replied] }),
      unreadCount: () => 0,
    }),
    tabs: partial<Input["tabs"]>({
      hidden: () => new Set<string>(),
      openIds: () => [],
      sideIds: () => [],
      activeId: () => "main",
      hasDraft: () => false,
      repliesInThread: () => inThread,
      send: calls.send,
      open: calls.open,
    }),
    approvals,
    prompts: [prompt],
    takeovers: [],
    newThreadTitle: "New thread",
    onRespondApproval: async () => true,
    onAnswerThreadPrompt: calls.answer,
    onSendMain: calls.sendMain,
  });
  return { threads, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("routine questions in the main chat", () => {
  it("keeps the questions of thread routines out of the main chat", () => {
    const { threads } = setup();
    expect(chatRoutineRequests(threads, [{ id: "routine-1", runIn: "chat" }])).toHaveLength(1);
    expect(chatRoutineRequests(threads, [{ id: "routine-1", runIn: "thread" }])).toHaveLength(0);
    expect(chatRoutineRequests(threads, [])).toHaveLength(0);
  });

  it("leaves a permission approval, which can be a payment, out of the card of a question", () => {
    const approval = { requestId: "approval-1", agentId: "agent-1", threadId: "thread-1", kind: "permissions" };
    const { threads } = setup(false, [partial<Approval[number]>(approval)]);
    const [request] = chatRoutineRequests(threads, [{ id: "routine-1", runIn: "chat" }]);
    expect(request?.prompt).toBeDefined();
    expect(request?.approval).toBeUndefined();
  });

  it("answers a run's question from the main chat without opening its thread", async () => {
    const { threads, calls } = setup();
    const view: ConversationProps = partial<ConversationProps>({
      threads,
      routines: [{ id: "routine-1", name: "Morning check", runIn: "chat" }],
      agents: [],
      server: undefined,
    });
    render(() => <RoutineRequestCards view={view} onOpenLink={() => {}} />);
    fireEvent.click(await screen.findByText("First plan"));
    const submit = screen.queryByRole("button", { name: /submit|send|continue/i });
    if (submit) fireEvent.click(submit);
    await vi.waitFor(() =>
      expect(calls.answer).toHaveBeenCalledWith("thread-1", "request-1", { choice: ["First plan"] }, expect.anything()),
    );
    expect(calls.open).not.toHaveBeenCalled();
  });
});

describe("a message typed in a routine thread", () => {
  it("goes to the main chat, names the thread and opens the main chat", async () => {
    const { threads, calls } = setup();
    await threads.side.thread("task-1")?.onSendTyped?.("Check the logs", []);
    expect(calls.sendMain).toHaveBeenCalledWith(expect.stringMatching(/Morning check[\s\S]*Check the logs$/), []);
    expect(calls.open).toHaveBeenCalledWith("agent-1", "main");
    expect(calls.send).not.toHaveBeenCalled();
  });

  it("stays in the thread when the person turns the switch on", async () => {
    const { threads, calls } = setup(true);
    await threads.side.thread("task-1")?.onSendTyped?.("Check the logs", []);
    expect(calls.send).toHaveBeenCalledWith("agent-1", "task-1", "Check the logs", [], undefined);
    expect(calls.sendMain).not.toHaveBeenCalled();
  });

  it("keeps what a card or a button in the thread sends in the thread", async () => {
    const { threads, calls } = setup();
    await threads.side.thread("task-1")?.onSend("Test it again", [], null);
    expect(calls.send).toHaveBeenCalledWith("agent-1", "task-1", "Test it again", [], null);
    expect(calls.sendMain).not.toHaveBeenCalled();
  });

  it("quotes the message that it replies to", async () => {
    const { threads, calls } = setup();
    await threads.side.thread("task-1")?.onSendTyped?.("Yes", [], "message-1");
    expect(calls.sendMain).toHaveBeenCalledWith(expect.stringContaining("> Do that one?\n\nYes"), []);
  });

  it("stays in the thread when the replied message is not loaded", async () => {
    const { threads, calls } = setup();
    await threads.side.thread("task-1")?.onSendTyped?.("Yes", [], "message-2");
    expect(calls.send).toHaveBeenCalledWith("agent-1", "task-1", "Yes", [], "message-2");
    expect(calls.sendMain).not.toHaveBeenCalled();
  });

  it("is what the message box sends", async () => {
    const onSend = vi.fn(async () => true);
    const onSendTyped = vi.fn(async () => true);
    const composer = createThreadComposerActions(
      partial<Parameters<typeof createThreadComposerActions>[0]>({
        props: partial<ConversationProps>({}),
        threadDrafts: () => ({}),
        pastePreviews: () => [],
        imports: new Map(),
        sendingDrafts: new Set<string>(),
      }),
    );
    await composer.send({ onSend, onSendTyped }, "Check the logs");
    expect(onSendTyped).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });
});

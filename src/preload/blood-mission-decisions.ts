import type { BloodDecision } from "@openbot/contracts/blood-chat";
import type {
  AgentApproval,
  AgentPromptQuestion,
  AgentRuntimeSnapshot,
  ApprovalInboxItem,
  BrowserTakeoverRequest,
  ScopedAgentEvent,
} from "@openbot/contracts/ipc";

export interface DecisionBridge {
  readRuntime: () => Promise<AgentRuntimeSnapshot | null>;
  readInbox: () => Promise<ApprovalInboxItem[]>;
  onEvent: (listener: (event: ScopedAgentEvent) => void) => () => void;
  onInboxChange: (listener: () => void) => () => void;
}

interface PromptInput {
  requestId: string | number;
  agentId: string;
  threadId: string;
  questions: AgentPromptQuestion[];
}

/** Keeps the pending requests that wait for the owner, and nothing about the conversations. */
export function subscribeDecisions(bridge: DecisionBridge, listener: (decisions: BloodDecision[]) => void): () => void {
  let stopped = false;
  let pushed = false;
  let pending = false;
  let last = "";
  let inboxRead = 0;
  const requests = new Map<string, BloodDecision>();
  const threads = new Map<string, string>();
  const channels = new Map<string, string>();
  const resolved = new Set<string>();
  let inbox: BloodDecision[] = [];

  function publish(): void {
    if (pending || stopped) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (stopped) return;
      const decisions = [
        ...[...requests.values()].map((request) => ({
          ...request,
          channelId: channels.get(threads.get(request.key) ?? "") ?? null,
        })),
        ...inbox,
      ];
      const serialized = JSON.stringify(decisions);
      if (serialized === last) return;
      last = serialized;
      listener(decisions);
    });
  }

  function add(decision: BloodDecision, threadId: string): void {
    resolved.delete(decision.key);
    requests.set(decision.key, decision);
    threads.set(decision.key, threadId);
  }

  function approval(request: AgentApproval & { truncated?: boolean }): void {
    add(
      {
        key: key("approval", request.agentId, request.requestId),
        kind: "approval",
        agentId: request.agentId,
        channelId: null,
        requestId: request.requestId,
        what: request.kind,
        command: request.command,
        folder: request.grantRoot ?? request.cwd,
        reason: request.reason,
        // A permission grant and a shortened command need the stock dialog's full detail.
        answerable: request.kind !== "permissions" && request.truncated !== true,
      },
      request.threadId,
    );
  }

  function question(request: PromptInput): void {
    add(
      {
        key: key("question", request.agentId, request.requestId),
        kind: "question",
        agentId: request.agentId,
        channelId: null,
        requestId: request.requestId,
        questions: request.questions,
        answerable: !request.questions.some((item) => item.isSecret),
      },
      request.threadId,
    );
  }

  function takeover(request: BrowserTakeoverRequest): void {
    add(
      {
        key: key("takeover", request.agentId, request.requestId),
        kind: "takeover",
        agentId: request.agentId,
        channelId: null,
        requestId: request.requestId,
      },
      request.threadId,
    );
  }

  function resolve(kind: string, agentId: string, requestId: string | number): void {
    const id = key(kind, agentId, requestId);
    requests.delete(id);
    resolved.add(id);
  }

  function snapshot(value: AgentRuntimeSnapshot): void {
    for (const turn of value.channelTurns ?? []) channels.set(turn.threadId, turn.channelId);
    requests.clear();
    for (const item of value.pendingApprovals) approval(item);
    for (const item of value.pendingPrompts) if (!item.teammateAsked) question(item);
    for (const item of value.pendingBrowserTakeovers) takeover(item);
  }

  function loadInbox(): void {
    const version = ++inboxRead;
    void bridge.readInbox().then(
      (items) => {
        if (stopped || version !== inboxRead) return;
        inbox = items
          .filter((item) => item.status === "pending")
          .map((item) => ({
            key: `inbox:${item.id}`,
            kind: "inbox",
            agentId: item.sourceAgentId ?? "",
            channelId: item.sourceChannelId,
            id: item.id,
            title: item.title,
            summary: item.summary,
            recommendation: item.recommendation,
            sourceLabel: item.sourceLabel,
            choice: item.kind,
          }));
        publish();
      },
      () => undefined,
    );
  }

  const unlisten = bridge.onEvent(({ event }) => {
    switch (event.type) {
      case "runtime-snapshot":
        pushed = true;
        snapshot(event.snapshot);
        loadInbox();
        break;
      case "approvals-inbox-changed":
        loadInbox();
        return;
      case "approval":
        approval(event.approval);
        break;
      case "prompt":
        if (!event.teammateAsked) question(event);
        break;
      case "browser-takeover-requested":
        takeover(event.request);
        break;
      case "agent-input-resolved":
        resolve(event.kind === "prompt" ? "question" : "approval", event.agentId, event.requestId);
        break;
      case "browser-takeover-resolved":
        resolve("takeover", event.agentId, event.requestId);
        break;
      default:
        return;
    }
    publish();
  });
  const uninbox = bridge.onInboxChange(loadInbox);
  loadInbox();
  void bridge.readRuntime().then(
    (value) => {
      if (stopped || pushed || !value) return;
      const newer = [...requests.entries()];
      const answered = [...resolved];
      snapshot(value);
      for (const [id, request] of newer) requests.set(id, request);
      for (const id of answered) requests.delete(id);
      publish();
    },
    () => undefined,
  );
  publish();

  return () => {
    stopped = true;
    unlisten();
    uninbox();
  };
}

function key(kind: string, agentId: string, requestId: string | number): string {
  return JSON.stringify([kind, agentId, requestId]);
}

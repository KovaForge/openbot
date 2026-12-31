import assert from "node:assert/strict";
import type { BloodMissionState } from "@openbot/contracts/blood-chat";
import type {
  AgentEvent,
  AgentRuntimeSnapshot,
  ChannelPage,
  ChannelTask,
  ScopedAgentEvent,
} from "@openbot/contracts/ipc";
import { type MissionBridge, subscribeMissionState } from "../src/preload/blood-mission-feed";
import { channelAuthor, directAuthor } from "../src/renderer/src/blood-mission/authors";
import { spaced } from "../src/renderer/src/blood-mission/spaced";

const now = "2026-01-01T00:00:00Z";
const agents: Awaited<ReturnType<MissionBridge["readAgents"]>> = [
  {
    id: "a",
    name: "Example A",
    provider: "codex",
    reasoningEffort: "medium",
    model: "gpt-example",
    threadId: "direct-a",
  },
  {
    id: "b",
    name: "Example B",
    provider: "codex",
    reasoningEffort: "medium",
    model: "gpt-example",
    threadId: "direct-b",
  },
];
const channels = [
  {
    id: "c",
    name: "Example",
    title: "",
    activeTasks: 1,
    lastMessage: null,
    threads: [{ threadId: "channel-b", agentId: "b" }],
  },
];
const task: ChannelTask = {
  id: "task",
  channelId: "c",
  parentTaskId: null,
  rootTaskId: "task",
  ownerAgentId: "a",
  requestMessageId: "request",
  instruction: "",
  expectedResult: "",
  attachmentDraftIds: [],
  sourceMessageIds: [],
  dependencies: [],
  resources: [],
  state: "completed",
  revision: 0,
  assignmentCount: 1,
  error: null,
};
let channelPage: ChannelPage = {
  channel: {
    ...channels[0],
    id: "c",
    name: "Example",
    title: "",
    instructions: "",
    members: [],
    leadAgentId: null,
    archived: false,
    revision: 0,
    createdAt: now,
  },
  messages: [
    {
      id: "reply",
      sequence: 1,
      channelId: "c",
      author: { kind: "agent", id: "b", name: "Example B" },
      taskId: "child",
      superseded: false,
      message: { id: "reply", text: "PRIVATE REPLY", author: "assistant", status: "streaming", createdAt: now },
    },
  ],
  tasks: [task, { ...task, id: "child", parentTaskId: "task", ownerAgentId: "b", state: "running" }],
  olderCursor: null,
  throughSequence: 1,
};
const emptyRuntime: AgentRuntimeSnapshot = {
  agents: [],
  activeTurns: [],
  work: [],
  latestMessages: [],
  attentionComplete: true,
  pendingApprovals: [],
  pendingPrompts: [],
  pendingBrowserTakeovers: [],
  failedTurns: [],
  channelTurns: [{ agentId: "b", channelId: "c", threadId: "channel-b", turnId: "channel-turn" }],
};
const approval = {
  requestId: 5,
  agentId: "b",
  threadId: "channel-b",
  turnId: "channel-turn",
  kind: "command" as const,
  command: "PRIVATE COMMAND",
  cwd: null,
  reason: null,
  grantRoot: null,
  permissions: null,
  truncated: false,
};
const initialRuntime = Promise.withResolvers<AgentRuntimeSnapshot>();
const initialUsage = Promise.withResolvers<Awaited<ReturnType<MissionBridge["readUsage"]>>>();
const eventListeners = new Set<(event: ScopedAgentEvent) => void>();
const syncListeners = new Set<(serverId: string, name: string) => void>();
const states: BloodMissionState[] = [];
let listReads = 0;
let pageReads = 0;
const bridge: MissionBridge = {
  readAgents: async () => agents,
  readChannels: async () => {
    listReads++;
    return channels;
  },
  readChannel: async () => {
    pageReads++;
    return channelPage;
  },
  readRuntime: () => initialRuntime.promise,
  readUsage: () => initialUsage.promise,
  onEvent: (listener) => {
    eventListeners.add(listener);
    return () => eventListeners.delete(listener);
  },
  onRosterChange: (listener) => {
    syncListeners.add(listener);
    return () => syncListeners.delete(listener);
  },
};

function emit(event: AgentEvent, serverId = "local"): void {
  for (const listener of eventListeners) listener({ serverId, event });
}
function latest(): BloodMissionState {
  const state = states.at(-1);
  assert.ok(state);
  return state;
}
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
async function pause(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

const stop = subscribeMissionState(bridge, "local", "a", (state) => states.push(state));
await flush();
assert.equal(listReads, 1);
assert.equal(pageReads, 1);
assert.equal(latest().channels[0]?.streaming, true);
assert.deepEqual(latest().channels[0]?.handoffs, [
  {
    taskId: "child",
    revision: 0,
    fromAgentId: "a",
    toAgentId: "b",
  },
]);
assert.ok(!JSON.stringify(latest()).includes("PRIVATE REPLY"));

emit({ type: "agent-input-resolved", kind: "approval", agentId: "b", requestId: 5 });
initialRuntime.resolve({ ...emptyRuntime, pendingApprovals: [approval] });
await flush();
assert.equal(latest().attentionComplete, true);
assert.equal(latest().agents[1]?.approvals, 0);

emit({ type: "approval", approval }, "other");
await flush();
assert.equal(latest().agents[1]?.approvals, 0);
emit({ type: "approval", approval });
emit({
  type: "prompt",
  agentId: "b",
  threadId: "channel-b",
  turnId: "channel-turn",
  requestId: 5,
  questions: [{ id: "question", header: "", question: "PRIVATE QUESTION", isSecret: true, options: null }],
});
await flush();
assert.equal(latest().agents[1]?.status, "waiting");
assert.equal(latest().channels[0]?.status, "waiting");
assert.equal(latest().channels[0]?.approvals, 1);
assert.equal(latest().channels[0]?.questions, 1);
assert.ok(!JSON.stringify(latest()).includes("PRIVATE"));
emit({ type: "agent-input-resolved", kind: "prompt", agentId: "b", requestId: 5 });
emit({ type: "agent-input-resolved", kind: "approval", agentId: "b", requestId: 5 });
await flush();
assert.equal(latest().channels[0]?.status, "working");

const direct = { agentId: "a", threadId: "direct-a", turnId: "direct-turn" };
emit({ type: "turn-started", ...direct });
emit({
  type: "conversation-delta",
  ...direct,
  messageId: "reply",
  delta: "PRIVATE DELTA",
  createdAt: now,
  revision: 1,
});
await flush();
assert.equal(latest().agents[0]?.streaming, true);
const afterStreamStart = states.length;
emit({ type: "conversation-delta", ...direct, messageId: "reply", delta: " more", createdAt: now, revision: 2 });
await flush();
assert.equal(states.length, afterStreamStart);
emit({ type: "turn-completed", ...direct, status: "completed" });
await flush();
assert.equal(latest().agents[0]?.streaming, false);
assert.equal(latest().agents[0]?.status, "done");
emit({ type: "turn-completed", ...direct, turnId: "old", status: "failed" });
await flush();
assert.equal(latest().agents[0]?.status, "done");

const primary = { usedPercent: 25, windowDurationMins: 300, resetsAt: 100 };
emit({ type: "usage-changed", usage: { limits: [{ id: "codex", primary, secondary: null }] } });
initialUsage.resolve({ limits: [{ id: "codex", primary: { ...primary, usedPercent: 5 }, secondary: null }] });
await flush();
assert.deepEqual(latest().agents[0]?.quota, [{ remainingPercent: 75, windowMinutes: 300, resetsAt: 100 }]);

channelPage = {
  ...channelPage,
  messages: [],
  tasks: [task, { ...task, id: "child", parentTaskId: "task", ownerAgentId: "b", state: "waiting" }],
};
emit({ type: "runtime-snapshot", snapshot: { ...emptyRuntime, channelTurns: [] } });
emit({ type: "channels-changed", channelId: "c", revision: 2 });
emit({ type: "channels-changed", channelId: "c", revision: 3 });
await pause(600);
assert.equal(listReads, 2);
assert.equal(pageReads, 2);
assert.equal(latest().channels[0]?.streaming, false);
assert.equal(latest().channels[0]?.status, "blocked");
await flush();
assert.equal(listReads, 2);

const readsBefore = pageReads;
for (let revision = 4; revision < 104; revision++) {
  if (revision === 103) {
    channelPage = {
      ...channelPage,
      tasks: [task, { ...task, id: "child", parentTaskId: "task", ownerAgentId: "b", state: "completed" }],
    };
  }
  emit({ type: "channels-changed", channelId: "c", revision });
  await pause(10);
}
await pause(600);
assert.ok(pageReads - readsBefore >= 2, `The feed read ${pageReads - readsBefore} pages while events arrived.`);
assert.ok(pageReads - readsBefore <= 8, `100 events caused ${pageReads - readsBefore} page reads.`);
assert.equal(latest().channels[0]?.status, "done");

let written = 0;
let seen = 0;
let conversationReads = 0;
const refresh = spaced(async () => {
  conversationReads++;
  seen = written;
  return true;
});
const calls: Promise<void>[] = [];
let answeredDuringStream = false;
for (written = 1; written < 100; written++) {
  calls.push(refresh());
  if (written === 1) void calls[0]?.then(() => (answeredDuringStream = true));
  await pause(10);
}
written = 100;
calls.push(refresh());
assert.ok(answeredDuringStream, "A caller must not wait for the events to stop.");
await Promise.all(calls);
assert.equal(seen, 100);
assert.ok(conversationReads >= 2 && conversationReads <= 8, `100 events caused ${conversationReads} reads.`);
const listed = listReads;

stop();
const beforeStop = states.length;
assert.equal(eventListeners.size, 0);
assert.equal(syncListeners.size, 0);
emit({ type: "channels-changed", channelId: "c", revision: 104 });
await pause(400);
assert.equal(listReads, listed);
assert.equal(states.length, beforeStop);

const reader = { memberId: "mike", onOwnComputer: false };
const sent = { id: "m", text: "", author: "user" as const, status: "completed" as const, createdAt: now };
const named = (id: string) => `Agent ${id}`;
const authorOf = (extra: Partial<Parameters<typeof directAuthor>[0]>) =>
  directAuthor({ ...sent, ...extra }, "a", named, reader);
assert.deepEqual(authorOf({}), { name: "You", own: true });
assert.deepEqual(authorOf({ senderMember: { id: "mike", name: "Mike" } }), { name: "You", own: true });
assert.deepEqual(authorOf({ senderMember: { id: "other", name: "Lee" } }), { name: "Lee", own: false });
assert.deepEqual(authorOf({ author: "agent", source: "agent", senderAgentId: "b" }), { name: "Agent b", own: false });
assert.deepEqual(authorOf({ author: "assistant" }), { name: "Agent a", own: false });
assert.deepEqual(authorOf({ source: "routine", senderMember: { id: "routine:r", name: "Nightly" } }), {
  name: "Nightly",
  own: false,
});
assert.deepEqual(channelAuthor({ kind: "member", id: "mike", name: "Mike" }, reader), { name: "Mike", own: true });
for (const author of [
  { kind: "member" as const, id: "other", name: "Lee" },
  { kind: "member" as const, id: "agent:b", name: "Example B" },
  { kind: "member" as const, id: "routine:r", name: "Nightly" },
  { kind: "agent" as const, id: "b", name: "Example B" },
]) {
  assert.deepEqual(channelAuthor(author, reader), { name: author.name, own: false });
}

process.stdout.write("Blood mission feed E2E passed.\n");

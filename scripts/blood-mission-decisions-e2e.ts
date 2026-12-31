import assert from "node:assert/strict";
import type { BloodDecision } from "@openbot/contracts/blood-chat";
import type { AgentEvent, AgentRuntimeSnapshot, ScopedAgentEvent } from "@openbot/contracts/ipc";
import { type DecisionBridge, subscribeDecisions } from "../src/preload/blood-mission-decisions";

let emit: (event: ScopedAgentEvent) => void = () => undefined;
let seen: BloodDecision[] = [];
let finishRuntime: (value: AgentRuntimeSnapshot | null) => void = () => undefined;
const bridge: DecisionBridge = {
  readRuntime: () =>
    new Promise((resolve) => {
      finishRuntime = resolve;
    }),
  readInbox: async () => [],
  onEvent: (listener) => {
    emit = listener;
    return () => undefined;
  },
  onInboxChange: () => () => undefined,
};
const approval = {
  requestId: 1,
  agentId: "a",
  threadId: "t",
  turnId: "turn",
  kind: "command" as const,
  command: "bun test",
  cwd: null,
  reason: null,
  grantRoot: null,
  permissions: null,
};
const send = (event: AgentEvent) => emit({ serverId: "local", event });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

subscribeDecisions(bridge, (next) => {
  seen = next;
});
send({ type: "approval", approval });
await settle();
assert.equal(seen.length, 1);
send({ type: "agent-input-resolved", kind: "approval", agentId: "a", requestId: 1 });
await settle();
assert.equal(seen.length, 0);
// The first snapshot was taken before the answer, so it must not bring the request back.
finishRuntime({
  agents: [],
  activeTurns: [],
  work: [],
  latestMessages: [],
  attentionComplete: true,
  failedTurns: [],
  pendingApprovals: [{ ...approval, truncated: false }],
  pendingPrompts: [],
  pendingBrowserTakeovers: [],
});
await settle();
assert.equal(seen.length, 0);
send({ type: "approval", approval: { ...approval, requestId: 2, kind: "permissions" } });
await settle();
assert.equal(seen[0]?.kind === "approval" && seen[0].answerable, false);
process.stdout.write("Blood mission decisions E2E passed.\n");

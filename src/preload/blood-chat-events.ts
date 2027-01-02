import type { AgentEvent } from "@openbot/contracts/ipc";

const PAGE_EVENTS: ReadonlySet<AgentEvent["type"]> = new Set([
  "approval",
  "browser-takeover-requested",
  "conversation",
  "conversation-delta",
  "conversation-invalidated",
  "conversation-page",
  "prompt",
  "turn-completed",
  "turn-started",
]);

function eventAgentId(event: AgentEvent): string | null {
  if ("agentId" in event) return event.agentId ?? null;
  if (event.type === "conversation") return event.snapshot.agentId;
  if (event.type === "conversation-page") return event.page.agentId;
  if (event.type === "approval") return event.approval.agentId;
  if (event.type === "browser-takeover-requested") return event.request.agentId;
  return null;
}

export function missionPageEvent(event: AgentEvent): boolean {
  return (
    PAGE_EVENTS.has(event.type) ||
    event.type === "turn-progress" ||
    event.type === "channels-changed" ||
    event.type === "agent-tasks-changed" ||
    event.type === "agent-task-conversation" ||
    event.type === "agent-task-conversation-delta"
  );
}

export function allowedEvent(event: AgentEvent, agentId: string): boolean {
  return PAGE_EVENTS.has(event.type) && eventAgentId(event) === agentId;
}

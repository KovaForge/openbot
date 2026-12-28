import type { AgentEvent, AgentRuntimeSnapshot } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";

export function agentEventThreadId(event: AgentEvent): string | null {
  if ("threadId" in event && typeof event.threadId === "string") return event.threadId;
  if ("turn" in event && isDynamicRecord(event.turn) && typeof event.turn.threadId === "string")
    return event.turn.threadId;
  if ("snapshot" in event && isDynamicRecord(event.snapshot) && typeof event.snapshot.threadId === "string")
    return event.snapshot.threadId;
  if ("approval" in event && isDynamicRecord(event.approval) && typeof event.approval.threadId === "string")
    return event.approval.threadId;
  if ("request" in event && isDynamicRecord(event.request) && typeof event.request.threadId === "string")
    return event.request.threadId;
  return null;
}

export function agentEventTaskId(event: AgentEvent): string | null {
  if ("taskId" in event && typeof event.taskId === "string") return event.taskId;
  if ("snapshot" in event && isDynamicRecord(event.snapshot) && typeof event.snapshot.taskId === "string")
    return event.snapshot.taskId;
  return null;
}

export function privateMemberIdForEvent(
  event: AgentEvent,
  threadPrivateMemberId: (threadId: string) => string | null,
  taskPrivateMemberId?: (agentId: string, taskId: string) => string | null,
): string | null {
  const threadId = agentEventThreadId(event);
  if (threadId !== null) {
    const owner = threadPrivateMemberId(threadId);
    if (owner !== null) return owner;
  }
  const taskId = agentEventTaskId(event);
  const agentId =
    "agentId" in event && typeof event.agentId === "string"
      ? event.agentId
      : "turn" in event && isDynamicRecord(event.turn) && typeof event.turn.agentId === "string"
        ? event.turn.agentId
        : "snapshot" in event && isDynamicRecord(event.snapshot) && typeof event.snapshot.agentId === "string"
          ? event.snapshot.agentId
          : null;
  if (taskId !== null && agentId !== null && taskPrivateMemberId) {
    return taskPrivateMemberId(agentId, taskId);
  }
  return null;
}

export function canMemberSeePrivateThread(
  viewerMemberId: string | null | undefined,
  privateOwnerId: string | null,
): boolean {
  if (privateOwnerId === null) return true;
  return viewerMemberId !== null && viewerMemberId !== undefined && viewerMemberId === privateOwnerId;
}

export interface PrivateSnapshotOwnership {
  taskPrivateMemberId?: (agentId: string, taskId: string) => string | null;
  deliveryTaskId?: (deliveryId: string) => string | null;
  turnPrivateMemberId?: (agentId: string, turnId: string) => string | null;
}

export function filterRuntimeSnapshotForViewer(
  snapshot: AgentRuntimeSnapshot,
  viewerMemberId: string | null | undefined,
  threadPrivateMemberId: (threadId: string) => string | null,
  ownership?: PrivateSnapshotOwnership,
): AgentRuntimeSnapshot {
  const visibleOwner = (owner: string | null) => canMemberSeePrivateThread(viewerMemberId, owner);
  const visible = (threadId: string) => visibleOwner(threadPrivateMemberId(threadId));
  const visibleTask = (agentId: string, taskId: string) =>
    ownership?.taskPrivateMemberId ? visibleOwner(ownership.taskPrivateMemberId(agentId, taskId)) : true;
  const visibleWork = (item: AgentRuntimeSnapshot["work"][number]) => {
    if (ownership?.deliveryTaskId && ownership?.taskPrivateMemberId) {
      const taskId = ownership.deliveryTaskId(item.id);
      if (taskId !== null && !visibleTask(item.agentId, taskId)) return false;
    }
    if (item.turnId !== null && ownership?.turnPrivateMemberId) {
      if (!visibleOwner(ownership.turnPrivateMemberId(item.agentId, item.turnId))) return false;
    }
    return true;
  };
  const visibleTurn = (item: { agentId: string; turnId: string }) =>
    ownership?.turnPrivateMemberId ? visibleOwner(ownership.turnPrivateMemberId(item.agentId, item.turnId)) : true;
  return {
    ...snapshot,
    ...(snapshot.threadContextStates
      ? { threadContextStates: snapshot.threadContextStates.filter((item) => visible(item.threadId)) }
      : {}),
    activeTurns: snapshot.activeTurns.filter((item) => visible(item.threadId)),
    work: snapshot.work.filter(visibleWork),
    pendingPrompts: snapshot.pendingPrompts.filter((item) => visible(item.threadId)),
    pendingApprovals: snapshot.pendingApprovals.filter((item) => visible(item.threadId)),
    pendingBrowserTakeovers: snapshot.pendingBrowserTakeovers.filter((item) => visible(item.threadId)),
    failedTurns: snapshot.failedTurns.filter(visibleTurn),
    ...(snapshot.subagentTurns ? { subagentTurns: snapshot.subagentTurns.filter(visibleTurn) } : {}),
    ...(snapshot.backgroundWork
      ? {
          backgroundWork: snapshot.backgroundWork.filter(
            (item) => item.taskId === null || visibleTask(item.agentId, item.taskId),
          ),
        }
      : {}),
  };
}

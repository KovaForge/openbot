import type { AgentWait, QueueDelivery } from "@openbot/contracts/ipc";
import type { TeamComputerUseVia } from "@openbot/contracts/team-protocol/team-computers-v1";

export interface ComputerOriginDelivery {
  delivery: Pick<QueueDelivery, "id" | "messageId" | "sender"> & { turnId?: string | null | undefined };
  channelId?: string | undefined;
}

export type ResolvedComputerOrigin =
  | {
      kind: "person";
      memberId: string;
      wakeKind: Exclude<TeamComputerUseVia, "owner">;
      continued: boolean;
    }
  | { kind: "empty" }
  | { kind: "unknown" }
  | { kind: "script" }
  | { kind: "mixed-or-agent" };

export interface ComputerOriginPorts {
  deliveryById(deliveryId: string): ComputerOriginDelivery | null;
  deliveriesOfTurn(agentId: string, turnId: string): readonly ComputerOriginDelivery[];
  senderMemberId(messageId: string): string | undefined;
  requesterIds(messageId: string): readonly string[];
  isReminderDelivery(deliveryId: string): boolean;
  isScriptDelivery(deliveryId: string): boolean;
  hasMessagingOrigin(deliveryId: string): boolean;
  answersRequestOf(agentId: string, messageId: string): boolean;
  turnBehindMessage(agentId: string, messageId: string): string | null;
  wokenWaits(deliveryId: string): readonly (Pick<AgentWait, "requestMessageId"> & { id?: string | undefined })[];
  routineRunSource(deliveryId: string): "test" | "script" | "webhook" | "scheduled" | null;
  routineOriginMemberId(deliveryId: string): string | null;
  requestsBehindSelfStartedTurn(agentId: string, turnId: string): readonly ComputerOriginDelivery[];
}

const MAX_ORIGIN_DEPTH = 16;

type InternalOrigin =
  | {
      kind: "person";
      memberId: string;
      wakeKind: Exclude<TeamComputerUseVia, "owner">;
      continued: boolean;
    }
  | { kind: "unknown" }
  | { kind: "script" }
  | { kind: "mixed-or-agent" };

function combineOrigins(results: readonly InternalOrigin[]): InternalOrigin {
  if (results.length === 0) return { kind: "unknown" };
  let memberId: string | null = null;
  let wakeKind: Exclude<TeamComputerUseVia, "owner"> = "direct";
  let continued = false;
  for (const result of results) {
    if (result.kind !== "person") return result;
    if (memberId === null) memberId = result.memberId;
    else if (memberId !== result.memberId) return { kind: "mixed-or-agent" };
    if (result.continued) {
      continued = true;
      if (wakeKind === "direct") wakeKind = result.wakeKind;
    }
  }
  if (memberId === null) return { kind: "unknown" };
  return { kind: "person", memberId, wakeKind, continued };
}

function resolveDelivery(
  agentId: string,
  context: ComputerOriginDelivery,
  ports: ComputerOriginPorts,
  visited: Set<string>,
  depth: number,
): InternalOrigin {
  if (depth > MAX_ORIGIN_DEPTH) return { kind: "unknown" };
  const { delivery, channelId } = context;
  if (visited.has(delivery.id)) return { kind: "unknown" };
  visited.add(delivery.id);
  try {
    if (channelId !== undefined) return { kind: "mixed-or-agent" };
    if (ports.isReminderDelivery(delivery.id) || ports.hasMessagingOrigin(delivery.id)) return { kind: "unknown" };

    if (delivery.sender.kind === "user") {
      if (ports.isScriptDelivery(delivery.id)) return { kind: "script" };
      const memberId = ports.senderMemberId(delivery.messageId);
      if (memberId === undefined) return { kind: "unknown" };
      return { kind: "person", memberId, wakeKind: "direct", continued: false };
    }

    if (delivery.sender.kind === "agent") {
      if (!ports.answersRequestOf(agentId, delivery.messageId)) return { kind: "mixed-or-agent" };
      const turnId = ports.turnBehindMessage(agentId, delivery.messageId);
      if (turnId === null) return { kind: "unknown" };
      const originDeliveries = ports.deliveriesOfTurn(agentId, turnId);
      if (originDeliveries.length === 0) return { kind: "unknown" };
      const resolved = combineOrigins(
        originDeliveries.map((origin) => resolveDelivery(agentId, origin, ports, visited, depth + 1)),
      );
      if (resolved.kind !== "person") return resolved;
      const declared = ports.requesterIds(delivery.messageId);
      if (declared.length > 0 && declared.some((id) => id !== resolved.memberId)) return { kind: "mixed-or-agent" };
      return { kind: "person", memberId: resolved.memberId, wakeKind: "teammate-reply", continued: true };
    }

    if (delivery.sender.kind === "routine") {
      const source = ports.routineRunSource(delivery.id);
      if (source === null || source === "webhook") return { kind: "unknown" };
      const waits = ports.wokenWaits(delivery.id);
      if (waits.length > 0) {
        const origins: InternalOrigin[] = [];
        for (const wait of waits) {
          const request = ports.deliveryById(wait.requestMessageId);
          if (!request) return { kind: "unknown" };
          const requestTurnId = request.delivery.turnId;
          if (requestTurnId) {
            const turnDeliveries = ports.deliveriesOfTurn(agentId, requestTurnId);
            if (turnDeliveries.length === 0) return { kind: "unknown" };
            origins.push(
              combineOrigins(
                turnDeliveries.map((origin) => resolveDelivery(agentId, origin, ports, visited, depth + 1)),
              ),
            );
          } else {
            origins.push(resolveDelivery(agentId, request, ports, visited, depth + 1));
          }
        }
        const resolved = combineOrigins(origins);
        if (resolved.kind !== "person") return resolved;
        return { kind: "person", memberId: resolved.memberId, wakeKind: "wait", continued: true };
      }
      if (source === "script") return { kind: "unknown" };
      const memberId = ports.routineOriginMemberId(delivery.id);
      if (memberId !== null) return { kind: "person", memberId, wakeKind: "routine", continued: true };
      return { kind: "unknown" };
    }

    return { kind: "unknown" };
  } finally {
    visited.delete(delivery.id);
  }
}

export function resolveComputerRequesterOrigin(
  agentId: string,
  turnId: string,
  deliveries: readonly ComputerOriginDelivery[],
  ports: ComputerOriginPorts,
  privateMemberId: string | null = null,
): ResolvedComputerOrigin {
  let resolved: InternalOrigin;
  if (deliveries.length === 0) {
    const origins = ports.requestsBehindSelfStartedTurn(agentId, turnId);
    if (origins.length === 0) return { kind: "unknown" };
    const combined = combineOrigins(origins.map((origin) => resolveDelivery(agentId, origin, ports, new Set(), 0)));
    if (combined.kind !== "person") return combined;
    resolved = { kind: "person", memberId: combined.memberId, wakeKind: "background", continued: true };
  } else {
    resolved = combineOrigins(deliveries.map((delivery) => resolveDelivery(agentId, delivery, ports, new Set(), 0)));
  }
  if (resolved.kind !== "person") return resolved;
  if (privateMemberId !== null && resolved.memberId !== privateMemberId) return { kind: "mixed-or-agent" };
  return resolved;
}

import { describe, expect, it } from "vitest";
import {
  type ComputerOriginDelivery,
  type ComputerOriginPorts,
  resolveComputerRequesterOrigin,
} from "./computer-requester-origin";

function userDelivery(id: string, messageId: string, channelId?: string): ComputerOriginDelivery {
  return {
    delivery: {
      id,
      messageId,
      sender: { kind: "user" },
    },
    ...(channelId === undefined ? {} : { channelId }),
  };
}

function agentDelivery(id: string, messageId: string, fromAgentId = "agent-peer"): ComputerOriginDelivery {
  return {
    delivery: {
      id,
      messageId,
      sender: { kind: "agent", agentId: fromAgentId },
    },
  };
}

function routineDelivery(id: string, messageId: string, runId = "run-1"): ComputerOriginDelivery {
  return {
    delivery: {
      id,
      messageId,
      sender: {
        kind: "routine",
        routineId: "r-1",
        routineName: "Build watch",
        runId,
        scheduledFor: "2026-12-28T00:02:00.000Z",
      },
    },
  };
}

function makePorts(overrides: Partial<ComputerOriginPorts> = {}): ComputerOriginPorts {
  return {
    deliveryById: () => null,
    deliveriesOfTurn: () => [],
    senderMemberId: () => undefined,
    requesterIds: () => [],
    isReminderDelivery: () => false,
    isScriptDelivery: () => false,
    hasMessagingOrigin: () => false,
    answersRequestOf: () => false,
    turnBehindMessage: () => null,
    wokenWaits: () => [],
    routineRunSource: () => null,
    routineOriginMemberId: () => null,
    requestsBehindSelfStartedTurn: () => [],
    ...overrides,
  };
}

describe("resolveComputerRequesterOrigin", () => {
  it("resolves a direct user message as uncontinued", () => {
    const result = resolveComputerRequesterOrigin(
      "agent-lion",
      "turn-1",
      [userDelivery("d-1", "m-1")],
      makePorts({ senderMemberId: (id) => (id === "m-1" ? "lionel" : undefined) }),
    );
    expect(result).toEqual({ kind: "person", memberId: "lionel", wakeKind: "direct", continued: false });
  });

  it("refuses channel, reminder, messaging, and script deliveries", () => {
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-1",
        [userDelivery("d-ch", "m-1", "ch-1")],
        makePorts({ senderMemberId: () => "lionel" }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-1",
        [userDelivery("d-rem", "m-1")],
        makePorts({ senderMemberId: () => "lionel", isReminderDelivery: () => true }),
      ),
    ).toEqual({ kind: "unknown" });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-1",
        [userDelivery("d-msg", "m-1")],
        makePorts({ senderMemberId: () => "lionel", hasMessagingOrigin: () => true }),
      ),
    ).toEqual({ kind: "unknown" });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-1",
        [userDelivery("d-script", "m-1")],
        makePorts({ senderMemberId: () => "lionel", isScriptDelivery: () => true }),
      ),
    ).toEqual({ kind: "script" });
  });

  it("allows a teammate reply only when it answers this agent's request from one person", () => {
    const origin = userDelivery("d-origin", "m-origin");
    const reply = agentDelivery("d-reply", "m-reply");
    const ports = makePorts({
      senderMemberId: (id) => (id === "m-origin" ? "lionel" : undefined),
      answersRequestOf: (agentId, msgId) => agentId === "agent-lion" && msgId === "m-reply",
      turnBehindMessage: (_agentId, msgId) => (msgId === "m-reply" ? "turn-origin" : null),
      deliveriesOfTurn: (_agentId, turnId) => (turnId === "turn-origin" ? [origin] : []),
    });
    expect(resolveComputerRequesterOrigin("agent-lion", "turn-reply", [reply], ports)).toEqual({
      kind: "person",
      memberId: "lionel",
      wakeKind: "teammate-reply",
      continued: true,
    });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-reply",
        [reply],
        makePorts({ senderMemberId: () => "lionel", answersRequestOf: () => false }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-reply",
        [reply],
        makePorts({
          ...ports,
          requesterIds: (msgId) => (msgId === "m-reply" ? ["other-member"] : []),
        }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });
  });

  it("resolves a wait wake tied to one person, including script wakes, and refuses webhooks and mixed waits", () => {
    const d1 = userDelivery("d-lionel", "m-lionel");
    const d2 = userDelivery("d-mike", "m-mike");
    const wake = routineDelivery("d-wake", "m-wake");
    const base = makePorts({
      deliveryById: (id) => (id === "d-lionel" ? d1 : id === "d-mike" ? d2 : null),
      senderMemberId: (id) => (id === "m-lionel" ? "lionel" : id === "m-mike" ? "mike" : undefined),
      wokenWaits: (id) => (id === "d-wake" ? [{ id: "w-1", requestMessageId: "d-lionel" }] : []),
      routineRunSource: () => "scheduled",
    });

    expect(resolveComputerRequesterOrigin("agent-lion", "turn-wake", [wake], base)).toEqual({
      kind: "person",
      memberId: "lionel",
      wakeKind: "wait",
      continued: true,
    });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({ ...base, routineRunSource: () => null }),
      ),
    ).toEqual({ kind: "unknown" });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({ ...base, routineRunSource: () => "script" }),
      ),
    ).toEqual({ kind: "person", memberId: "lionel", wakeKind: "wait", continued: true });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({ ...base, routineRunSource: () => "webhook" }),
      ),
    ).toEqual({ kind: "unknown" });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({
          ...base,
          wokenWaits: () => [{ requestMessageId: "d-lionel" }, { requestMessageId: "d-mike" }],
        }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });
  });

  it("allows a routine wake only when originMemberId is recorded and refuses script, webhook, or unknown routines", () => {
    const wake = routineDelivery("d-rt", "m-rt");
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-rt",
        [wake],
        makePorts({ routineRunSource: () => "test", routineOriginMemberId: () => "lionel" }),
      ),
    ).toEqual({ kind: "person", memberId: "lionel", wakeKind: "routine", continued: true });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-rt",
        [wake],
        makePorts({ routineRunSource: () => "scheduled" }),
      ),
    ).toEqual({ kind: "unknown" });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-rt",
        [wake],
        makePorts({ routineRunSource: () => "script", routineOriginMemberId: () => "lionel" }),
      ),
    ).toEqual({ kind: "unknown" });
  });

  it("resolves background job wakes from self-started origins and refuses empty or mixed origins", () => {
    const d1 = userDelivery("d-1", "m-1");
    const d2 = userDelivery("d-2", "m-2");
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-bg",
        [],
        makePorts({
          senderMemberId: (id) => (id === "m-1" ? "lionel" : id === "m-2" ? "mike" : undefined),
          requestsBehindSelfStartedTurn: () => [d1],
        }),
      ),
    ).toEqual({ kind: "person", memberId: "lionel", wakeKind: "background", continued: true });
    expect(resolveComputerRequesterOrigin("agent-lion", "turn-bg", [], makePorts())).toEqual({ kind: "unknown" });
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-bg",
        [],
        makePorts({
          senderMemberId: (id) => (id === "m-1" ? "lionel" : id === "m-2" ? "mike" : undefined),
          requestsBehindSelfStartedTurn: () => [d1, d2],
        }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });
  });

  it("enforces private thread ownership and guards against cycles", () => {
    const d1 = userDelivery("d-1", "m-1");
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-1",
        [d1],
        makePorts({ senderMemberId: () => "mike" }),
        "lionel",
      ),
    ).toEqual({ kind: "mixed-or-agent" });

    const loop = routineDelivery("d-loop", "m-loop");
    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-loop",
        [loop],
        makePorts({
          deliveryById: (id) => (id === "d-loop" ? loop : null),
          wokenWaits: () => [{ id: "w-loop", requestMessageId: "d-loop" }],
          routineRunSource: () => "scheduled",
        }),
      ),
    ).toEqual({ kind: "unknown" });
  });

  it("refuses a wait opened in a mixed-person or agent+user turn instead of laundering one delivery", () => {
    const lionel: ComputerOriginDelivery = {
      delivery: { id: "d-lionel", messageId: "m-lionel", sender: { kind: "user" }, turnId: "t-mixed" },
    };
    const other: ComputerOriginDelivery = {
      delivery: { id: "d-other", messageId: "m-other", sender: { kind: "user" }, turnId: "t-mixed" },
    };
    const unsolicited: ComputerOriginDelivery = {
      delivery: { id: "d-agent", messageId: "m-agent", sender: { kind: "agent", agentId: "peer" }, turnId: "t-agent" },
    };
    const lionelWithAgent: ComputerOriginDelivery = {
      delivery: { id: "d-lionel-2", messageId: "m-lionel-2", sender: { kind: "user" }, turnId: "t-agent" },
    };
    const wake = routineDelivery("d-wake", "m-wake");

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({
          deliveryById: (id) => (id === "d-lionel" ? lionel : null),
          deliveriesOfTurn: (_a, t) => (t === "t-mixed" ? [other, lionel] : []),
          senderMemberId: (id) => (id === "m-lionel" ? "lionel" : id === "m-other" ? "other" : undefined),
          wokenWaits: () => [{ id: "w-1", requestMessageId: "d-lionel" }],
          routineRunSource: () => "scheduled",
        }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });

    expect(
      resolveComputerRequesterOrigin(
        "agent-lion",
        "turn-wake",
        [wake],
        makePorts({
          deliveryById: (id) => (id === "d-lionel-2" ? lionelWithAgent : null),
          deliveriesOfTurn: (_a, t) => (t === "t-agent" ? [unsolicited, lionelWithAgent] : []),
          senderMemberId: (id) => (id === "m-lionel-2" ? "lionel" : undefined),
          wokenWaits: () => [{ id: "w-2", requestMessageId: "d-lionel-2" }],
          routineRunSource: () => "scheduled",
        }),
      ),
    ).toEqual({ kind: "mixed-or-agent" });
  });
});

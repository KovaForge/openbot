import type { AccountUsageWindow, AgentSummary, BallastFamily } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { Ballast } from "./ballast";
import { BallastController } from "./ballast-controller";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 0, 1);

function window(minutes: number, left: number, resetsAt: number | null): AccountUsageWindow {
  return {
    usedPercent: 100 - left,
    windowDurationMins: minutes,
    resetsAt: resetsAt === null ? null : resetsAt / 1_000,
  };
}

function observe(ballast: Ballast, id: BallastFamily, short: number, weekly = 80, remainingWeeklyHours = 96) {
  ballast.observe(
    id,
    id,
    [window(300, short, NOW + 5 * HOUR), window(10_080, weekly, NOW + remainingWeeklyHours * HOUR)],
    NOW,
  );
}

describe("Ballast schedule", () => {
  it("uses the tighter window and surges only with short-window room", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 85, 8);
    observe(ballast, "openai", 85, 80, 6);
    observe(ballast, "google", 10, 100, 1);
    ballast.evaluate([], "shadow", NOW, false);
    const claude = ballast.pool("anthropic");
    const codex = ballast.pool("openai");
    expect(claude?.weekly?.safePace).toBe(8 / 96);
    expect(claude?.score).toBeLessThan(codex?.score ?? 0);
    expect(codex?.regime).toBe("surge");
    expect(ballast.pool("google")).toMatchObject({ regime: "cooling", score: 0, targetShare: 0 });
    expect((claude?.targetShare ?? 0) + (codex?.targetShare ?? 0)).toBeCloseTo(100);
  });

  it("detects rapid burn, estimates consumption per turn and resets cleanly", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 90);
    ballast.completedTurn("anthropic");
    ballast.completedTurn("anthropic");
    ballast.observe("anthropic", "anthropic", [window(300, 30, NOW + 5 * HOUR)], NOW + HOUR);
    ballast.evaluate([], "shadow", NOW + HOUR, false);
    const pool = ballast.pool("anthropic");
    expect(pool?.regime).toBe("cooling");
    expect(pool?.short?.perTurn).toBeCloseTo(9.35);
    expect(pool?.short?.runwayHours).toBeLessThan(4);
    ballast.observe("anthropic", "anthropic", [window(300, 100, NOW + 10 * HOUR)], NOW + 5 * HOUR);
    ballast.evaluate([], "shadow", NOW + 5 * HOUR, false);
    expect(ballast.pool("anthropic")?.short?.perHour).toBe(2);
  });

  it("uses the full window for untouched plans with no reset timestamp", () => {
    const ballast = new Ballast();
    ballast.observe("google", "google", [window(300, 100, null), window(10_080, 100, null)], NOW);
    ballast.evaluate([], "shadow", NOW, false);
    expect(ballast.pool("google")?.short).toMatchObject({ safePace: 20, resetsAt: null });
    expect(ballast.pool("google")?.regime).toBe("balanced");
  });

  it("recommends different families, respects cooldown and moves at the emergency floor", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 90);
    observe(ballast, "openai", 90);
    const first = {
      id: "constructor",
      role: "builder" as const,
      current: "anthropic",
      choices: ["anthropic", "openai"],
    };
    const second = { ...first, id: "revision" };
    const result = ballast.evaluate([first, second], "auto", NOW, false);
    expect(result).toMatchObject([{ agentId: second.id, to: { id: "openai" }, reason: "diversity" }]);
    const decision = result[0];
    if (!decision) throw new Error("Expected a move.");
    ballast.record({ ...decision, action: "apply" });
    expect(ballast.evaluate([first, second], "auto", NOW + 5 * 60_000, false)).toEqual([]);
    expect(ballast.status().decisions[0]?.reason).toBe("cooldown");
    ballast.observe("anthropic", "anthropic", [window(300, 10, NOW + 5 * HOUR)], NOW + 10 * 60_000);
    expect(ballast.evaluate([first, second], "auto", NOW + 10 * 60_000, false)).toMatchObject([
      { agentId: first.id, reason: "emergency" },
      { agentId: second.id, reason: "emergency" },
    ]);
  });

  it("places constrained builders first and keeps refused switches on the real family", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 90);
    observe(ballast, "openai", 90);
    const flexible = { id: "flex", role: "builder" as const, current: "anthropic", choices: ["anthropic", "openai"] };
    const fixed = { ...flexible, id: "fixed", choices: ["anthropic"] };
    const other = { ...flexible, id: "other" };
    const moves = ballast.allocate([flexible, fixed, other], "auto", NOW, false);
    expect(moves.next().value).toMatchObject({ agentId: "flex", to: { id: "openai" } });
    expect(moves.next("refused").value).toMatchObject({ agentId: "other", to: { id: "openai" } });
    expect(moves.next("apply").done).toBe(true);
    expect(ballast.status().decisions).toContainEqual(expect.objectContaining({ agentId: "flex", action: "refused" }));
  });

  it("keeps small gains below hysteresis and lets the manual surge own routing", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 89);
    observe(ballast, "openai", 90);
    const seat = { id: "builder", role: "builder" as const, current: "anthropic", choices: ["openai", "anthropic"] };
    expect(ballast.evaluate([seat], "shadow", NOW, false)).toEqual([]);
    expect(ballast.status().decisions[0]?.reason).toBe("hysteresis");
    const count = ballast.status().decisions.length;
    ballast.evaluate([seat], "auto", NOW, true);
    ballast.evaluate([seat], "off", NOW, false);
    expect(ballast.status().decisions).toHaveLength(count);
  });

  it("keeps a fixed-size newest-first decision log", () => {
    const ballast = new Ballast();
    observe(ballast, "anthropic", 90);
    const seat = { id: "builder", role: "builder" as const, current: "anthropic", choices: ["anthropic"] };
    for (let offset = 0; offset < 120; offset++) ballast.evaluate([seat], "shadow", NOW + offset, false);
    const { decisions } = ballast.status();
    expect(decisions).toHaveLength(100);
    expect(decisions[0]?.at).toBe(NOW + 119);
    expect(decisions[99]?.at).toBe(NOW + 20);
  });
});

function ballastTestAgent(id: string, patch?: Partial<AgentSummary>): AgentSummary {
  return {
    id,
    name: id,
    title: "Builder",
    description: "",
    notifications: false,
    provider: "claude",
    model: "claude-sonnet-5-6",
    reasoningEffort: "medium",
    backupModels: { automatic: true, order: [{ provider: "codex", model: "gpt-6.2-sol" }] },
    threadId: null,
    workspacePath: "",
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
    ...patch,
  };
}

describe("Ballast controller", () => {
  it("deduplicates readiness checks and keeps Off and Shadow from changing Board availability", async () => {
    const controller = new BallastController();
    const agents = [ballastTestAgent("core")];
    const checked: string[] = [];
    const changes: boolean[] = [];
    const runtime = {
      agents: () => agents,
      readiness: () => (_: string, choice: { provider: string }) => {
        checked.push(choice.provider);
        return false;
      },
      apply: async () => "refused" as const,
      manualSurge: () => false,
      excluded: () => [],
      changed: (availabilityChanged: boolean) => changes.push(availabilityChanged),
    };
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    const now = Date.now();
    try {
      controller.connect(runtime, "off");
      controller.observe(
        { id: "claude", primary: window(300, 90, now + HOUR), secondary: window(10_080, 80, now + HOUR) },
        now,
      );
      await settle();
      expect(changes).toEqual([]);
      controller.setMode("shadow");
      await settle();
      expect(checked).toEqual(["claude", "codex"]);
      expect(changes).toEqual([false]);
      controller.setMode("auto");
      await settle();
      expect(controller.expirySurge()).toBe(false);
      expect(changes).toEqual([false, false]);
    } finally {
      controller.dispose();
    }
  });

  it("leaves reserve, excluded, pinned and user-queued seats untouched", async () => {
    const controller = new BallastController();
    const model = { provider: "codex" as const, model: "gpt-6.2-sol", reasoningEffort: "medium" as const };
    const agents = [
      ballastTestAgent("core"),
      ballastTestAgent("reserve", { name: "Astra" }),
      ballastTestAgent("excluded"),
      ballastTestAgent("pinned", { pinnedAccountId: "fixed" }),
      ballastTestAgent("pending", { pendingRuntime: model }),
      ballastTestAgent("worker", { title: "Assistant" }),
    ];
    const applied: string[] = [];
    const evaluated = Promise.withResolvers<void>();
    controller.connect(
      {
        agents: () => agents,
        readiness: () => () => true,
        apply: async (agent) => {
          applied.push(agent.id);
          return "apply";
        },
        manualSurge: () => false,
        excluded: () => ["excluded"],
        changed: () => evaluated.resolve(),
      },
      "auto",
    );
    const now = Date.now();
    try {
      controller.observe({ id: "claude", primary: window(300, 5, now + HOUR), secondary: null }, now);
      controller.observe({ id: "codex", primary: window(300, 90, now + HOUR), secondary: null }, now);
      await evaluated.promise;
      expect(applied).toEqual(["core"]);
      expect(controller.status().pinnedAgentIds).toEqual(["reserve", "excluded", "pinned"]);
    } finally {
      controller.dispose();
    }
  });
});

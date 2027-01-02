import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsageWindow, AgentSummary, BallastFamily } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { BALLAST_VERSION, Ballast } from "./ballast";
import { BallastController, type BallastHomes, decodeBallastHomes } from "./ballast-controller";
import { type BallastLogEvent, BallastLogFile } from "./ballast-log";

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
      await controller.dispose();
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
      await controller.dispose();
    }
  });

  it("logs mode, observe, decision, and availability events through the sink", async () => {
    const events: BallastLogEvent[] = [];
    const controller = new BallastController({ record: (event) => events.push(event) });
    let agents: AgentSummary[] = [ballastTestAgent("core")];
    let manualSurge = false;
    let applyOutcome: "apply" | "queue" | "refused" = "apply";
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    const now = Date.now();
    try {
      controller.connect(
        {
          agents: () => agents,
          readiness: () => () => true,
          apply: async (agent, choice) => {
            if (applyOutcome === "apply") {
              agents = agents.map((entry) =>
                entry.id === agent.id
                  ? {
                      ...entry,
                      provider: choice.provider,
                      model: choice.model,
                      providerAccountId: choice.providerAccountId,
                      reasoningEffort: choice.reasoningEffort ?? entry.reasoningEffort,
                    }
                  : entry,
              );
            }
            return applyOutcome;
          },
          manualSurge: () => manualSurge,
          excluded: () => [],
          changed: () => {},
        },
        "shadow",
      );
      await settle();

      controller.observe({ id: "grok", primary: window(300, 90, now + HOUR), secondary: null }, now);
      controller.observe(
        { id: "claude", readFailed: true, primary: window(300, 90, now + HOUR), secondary: null },
        now,
      );
      controller.observe({ id: "claude", primary: window(300, 5, now + HOUR), secondary: null }, now);
      controller.observe(
        {
          id: "codex",
          primary: window(300, 90, now + HOUR),
          secondary: window(10_080, 90, now + 6 * HOUR),
        },
        now,
      );
      await settle();

      expect(events.filter((event) => event.kind === "mode")).toEqual([{ kind: "mode", from: "off", to: "shadow" }]);
      const observations = events.filter((event) => event.kind === "observe");
      expect(observations).toHaveLength(2);
      expect(observations).toContainEqual(
        expect.objectContaining({
          kind: "observe",
          poolId: "claude:default",
          family: "anthropic",
          regime: "cooling",
          score: 0,
          targetShare: 0,
        }),
      );
      expect(observations).toContainEqual(
        expect.objectContaining({
          kind: "observe",
          poolId: "codex:default",
          family: "openai",
          regime: "surge",
          targetShare: 100,
        }),
      );
      expect(events.filter((event) => event.kind === "decision")).toEqual([
        expect.objectContaining({
          kind: "decision",
          agentId: "core",
          fromPool: "claude:default",
          toPool: "codex:default",
          fromModel: { provider: "claude", model: "claude-sonnet-5-6", effort: "medium" },
          toModel: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" },
          reason: "emergency",
          action: "recommend",
          fromScore: 0,
          fromRegime: "cooling",
          toRegime: "surge",
        }),
      ]);

      applyOutcome = "apply";
      controller.setMode("auto");
      await settle();
      expect(events.filter((event) => event.kind === "mode")).toEqual([
        { kind: "mode", from: "off", to: "shadow" },
        { kind: "mode", from: "shadow", to: "auto" },
      ]);
      expect(events.filter((event) => event.kind === "decision").at(-1)).toMatchObject({
        kind: "decision",
        agentId: "core",
        fromPool: "claude:default",
        toPool: "codex:default",
        reason: "emergency",
        action: "apply",
      });
      expect(events.filter((event) => event.kind === "availability")).toContainEqual({
        kind: "availability",
        mode: "auto",
        expirySurge: true,
        manualSurge: false,
        holds: { core: (now + HOUR) / 1_000 },
      });

      manualSurge = true;
      controller.schedule();
      await settle();
      expect(events.filter((event) => event.kind === "availability").at(-1)).toEqual({
        kind: "availability",
        mode: "auto",
        expirySurge: false,
        manualSurge: true,
        holds: {},
      });
    } finally {
      await controller.dispose();
    }
  });

  it("logs manual surge toggles without notifying the Board of an availability change", async () => {
    const events: BallastLogEvent[] = [];
    const controller = new BallastController({ record: (event) => events.push(event) });
    const changed = vi.fn();
    let manualSurge = false;
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    try {
      controller.connect(
        {
          agents: () => [],
          readiness: () => () => true,
          apply: async () => "refused",
          manualSurge: () => manualSurge,
          excluded: () => [],
          changed,
        },
        "auto",
      );
      await settle();
      manualSurge = true;
      controller.schedule();
      await settle();
      manualSurge = false;
      controller.schedule();
      await settle();
      controller.schedule();
      await settle();

      expect(changed.mock.calls).toEqual([[false], [false], [false], [false]]);
      expect(events.filter((event) => event.kind === "availability")).toEqual(
        [false, true, false].map((manualSurge) => ({
          kind: "availability",
          mode: "auto",
          expirySurge: false,
          manualSurge,
          holds: {},
        })),
      );
    } finally {
      await controller.dispose();
    }
  });

  it("logs each accepted sample at its own time and logs the state after a timed window expiry", async () => {
    vi.useFakeTimers({ now: NOW });
    const events: BallastLogEvent[] = [];
    const controller = new BallastController({ record: (event) => events.push(event) });
    const reset = NOW + HOUR;
    const weekly = window(10_080, 90, NOW + 6 * HOUR);
    try {
      controller.connect(
        {
          agents: () => [],
          readiness: () => () => true,
          apply: async () => "refused",
          manualSurge: () => false,
          excluded: () => [],
          changed: () => {},
        },
        "shadow",
      );
      controller.observe({ id: "claude", primary: window(300, 90, reset), secondary: weekly }, NOW - 2_000);
      controller.observe({ id: "claude", primary: window(300, 90, reset), secondary: weekly }, NOW - 1_000);
      await vi.advanceTimersByTimeAsync(0);

      const observations = () => events.filter((event) => event.kind === "observe");
      expect(observations()).toMatchObject([
        { at: new Date(NOW - 2_000).toISOString(), poolId: "claude:default", short: { percentLeft: 90, perHour: 2 } },
        {
          at: new Date(NOW - 1_000).toISOString(),
          poolId: "claude:default",
          short: { percentLeft: 90, perHour: expect.any(Number) },
          weekly: { percentLeft: 90 },
          regime: "surge",
          targetShare: 100,
        },
      ]);
      expect(observations()[1]?.short?.perHour).toBeLessThan(2);

      await vi.advanceTimersByTimeAsync(HOUR);
      expect(observations()).toHaveLength(3);
      expect(observations()[2]).toMatchObject({
        at: new Date(reset).toISOString(),
        poolId: "claude:default",
        short: null,
        weekly: { percentLeft: 90 },
        score: 0,
        regime: "balanced",
        targetShare: 0,
      });
      await vi.advanceTimersByTimeAsync(5 * HOUR);
      expect(observations()).toHaveLength(4);
      expect(observations()[3]).toMatchObject({
        at: new Date(NOW + 6 * HOUR).toISOString(),
        short: null,
        weekly: null,
      });
    } finally {
      await controller.dispose();
      vi.useRealTimers();
    }
  });

  it("flushes a deferred move and its availability to disk during shutdown", async () => {
    expect(BALLAST_VERSION).toBe("0.2.0");
    const directory = await mkdtemp(join(tmpdir(), "openbot-ballast-shutdown-"));
    const log = new BallastLogFile({ directory });
    const controller = new BallastController(log);
    const moveStarted = Promise.withResolvers<void>();
    const move = Promise.withResolvers<"apply">();
    const agents = vi.fn(() => [ballastTestAgent("core")]);
    const now = Date.now();
    try {
      controller.connect(
        {
          agents,
          readiness: () => () => true,
          apply: () => {
            moveStarted.resolve();
            return move.promise;
          },
          manualSurge: () => false,
          excluded: () => [],
          changed: () => {},
        },
        "auto",
      );
      controller.observe({ id: "claude", primary: window(300, 5, now + HOUR), secondary: null }, now);
      controller.observe({ id: "codex", primary: window(300, 90, now + HOUR), secondary: null }, now);
      await moveStarted.promise;

      controller.schedule();
      const shutdown = controller.dispose().then(() => Effect.runPromise(log.close()));
      controller.schedule();
      move.resolve("apply");
      await shutdown;

      const rows = (await readFile(log.path, "utf8"))
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row));
      expect(rows.slice(-2)).toMatchObject([
        { kind: "decision", agentId: "core", action: "apply", version: BALLAST_VERSION },
        { kind: "availability", mode: "auto", holds: { core: (now + HOUR) / 1_000 }, version: BALLAST_VERSION },
      ]);
      expect(agents).toHaveBeenCalledTimes(1);
    } finally {
      move.resolve("apply");
      await controller.dispose();
      await Effect.runPromise(log.close());
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("logs a fixed evaluation error code even when the exception contains an unlabeled token", async () => {
    const events: BallastLogEvent[] = [];
    const controller = new BallastController({ record: (event) => events.push(event) });
    try {
      controller.connect(
        {
          agents: () => {
            throw new Error("G8hxR2qpN5wVm4zF3yL7");
          },
          readiness: () => () => true,
          apply: async () => "refused",
          manualSurge: () => false,
          excluded: () => [],
          changed: () => {},
        },
        "auto",
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(events.filter((event) => event.kind === "error")).toEqual([
        { kind: "error", message: "evaluation-failed" },
      ]);
    } finally {
      await controller.dispose();
    }
  });

  it("deduplicates identical keep decisions per agent while logging transitions and every move attempt", async () => {
    const events: BallastLogEvent[] = [];
    const controller = new BallastController({ record: (event) => events.push(event) });
    let applyOutcome: "apply" | "queue" | "refused" = "refused";
    const agents = [ballastTestAgent("core")];
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    const now = Date.now();
    try {
      controller.connect(
        {
          agents: () => agents,
          readiness: () => () => true,
          apply: async () => applyOutcome,
          manualSurge: () => false,
          excluded: () => [],
          changed: () => {},
        },
        "auto",
      );
      controller.observe({ id: "claude", primary: window(300, 90, now + HOUR), secondary: null }, now);
      controller.observe({ id: "codex", primary: window(300, 80, now + HOUR), secondary: null }, now);
      await settle();

      controller.schedule();
      await settle();
      controller.schedule();
      await settle();

      const decisionEvents = () => events.filter((event) => event.kind === "decision");
      expect(decisionEvents()).toHaveLength(1);
      expect(decisionEvents()[0]).toMatchObject({
        agentId: "core",
        action: "keep",
        reason: "balanced",
        fromPool: "claude:default",
        toPool: "claude:default",
      });

      controller.observe({ id: "claude", primary: window(300, 89, now + HOUR), secondary: null }, now + 1_000);
      controller.observe({ id: "codex", primary: window(300, 90, now + HOUR), secondary: null }, now + 1_000);
      await settle();
      controller.schedule();
      await settle();

      expect(decisionEvents()).toHaveLength(2);
      expect(decisionEvents()[1]).toMatchObject({
        agentId: "core",
        action: "keep",
        reason: "hysteresis",
        fromPool: "claude:default",
        toPool: "codex:default",
      });

      controller.observe({ id: "claude", primary: window(300, 5, now + HOUR), secondary: null }, now + 2_000);
      await settle();
      controller.schedule();
      await settle();

      expect(decisionEvents()).toHaveLength(4);
      expect(decisionEvents()[2]).toMatchObject({ agentId: "core", action: "refused", reason: "emergency" });
      expect(decisionEvents()[3]).toMatchObject({ agentId: "core", action: "refused", reason: "emergency" });

      applyOutcome = "queue";
      controller.schedule();
      await settle();
      expect(decisionEvents()).toHaveLength(5);
      expect(decisionEvents()[4]).toMatchObject({ agentId: "core", action: "queue", reason: "emergency" });

      controller.observe({ id: "claude", primary: window(300, 95, now + HOUR), secondary: null }, now + 3_000);
      await settle();
      controller.schedule();
      await settle();
      expect(decisionEvents()).toHaveLength(6);
      expect(decisionEvents()[5]).toMatchObject({
        agentId: "core",
        action: "keep",
        reason: "cooldown",
        fromPool: "claude:default",
        toPool: "codex:default",
      });

      controller.observe({ id: "claude", primary: window(300, 95, now + 0.5 * HOUR), secondary: null }, now + 4_000);
      await settle();
      controller.schedule();
      await settle();
      expect(decisionEvents()).toHaveLength(7);
      expect(decisionEvents()[6]).toMatchObject({
        agentId: "core",
        action: "keep",
        reason: "balanced",
        fromPool: "claude:default",
        toPool: "claude:default",
      });
    } finally {
      await controller.dispose();
    }
  });
});

describe("Ballast homes and busy agents", () => {
  const settle = async () => {
    for (let turn = 0; turn < 4; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const neon = { provider: "antigravity" as const, model: "gemini-4-neon" };

  function server(first: AgentSummary) {
    let agents: AgentSummary[] = [first];
    let listed = true;
    let busy = false;
    let saved: BallastHomes = { homes: {} };
    const moves: { provider: string; effort: string | undefined; queueWhileBusy: boolean }[] = [];
    const start = (mode: "auto" | "off" = "auto") => {
      const controller = new BallastController();
      controller.connect(
        {
          agents: () => (listed ? agents : []),
          readiness: () => () => true,
          apply: async (agent, choice, queueWhileBusy) => {
            moves.push({ provider: choice.provider, effort: choice.reasoningEffort, queueWhileBusy });
            if (busy) {
              if (!queueWhileBusy) return "refused";
              agents = agents.map((entry) =>
                entry.id === agent.id
                  ? {
                      ...entry,
                      pendingRuntime: {
                        provider: choice.provider,
                        model: choice.model,
                        reasoningEffort: choice.reasoningEffort ?? entry.reasoningEffort,
                      },
                    }
                  : entry,
              );
              return "queue";
            }
            agents = agents.map((entry) =>
              entry.id === agent.id
                ? {
                    ...entry,
                    provider: choice.provider,
                    model: choice.model,
                    providerAccountId: choice.providerAccountId,
                  }
                : entry,
            );
            return "apply";
          },
          manualSurge: () => false,
          excluded: () => [],
          changed: () => {},
          homes: {
            load: () => saved,
            save: async (homes) => {
              saved = decodeBallastHomes(JSON.parse(JSON.stringify({ version: 1, ...homes }))) ?? { homes: {} };
            },
          },
        },
        mode,
      );
      return controller;
    };
    return {
      start,
      moves,
      agent: () => agents[0],
      saved: () => saved,
      work: (value: boolean) => {
        busy = value;
      },
      list: (value: boolean) => {
        listed = value;
      },
      choose: (patch: Partial<AgentSummary>) => {
        agents = agents.map((entry) => ({ ...entry, ...patch }));
      },
    };
  }

  const read = (
    controller: BallastController,
    id: "claude" | "antigravity" | "codex",
    left: number,
    now = Date.now(),
  ) => {
    controller.observe(
      { id, primary: window(300, left, now + HOUR), secondary: window(10_080, 90, now + 96 * HOUR) },
      now,
    );
  };
  const opus = (patch?: Partial<AgentSummary>) =>
    ballastTestAgent("lead", {
      title: "COO",
      model: "claude-opus-5-6",
      backupModels: { automatic: true, order: [neon] },
      ...patch,
    });

  it("returns an agent to its own model after a restart when its backups do not list that model", async () => {
    const host = server(opus());
    const before = host.start();
    read(before, "claude", 5);
    read(before, "antigravity", 90);
    await settle();
    await before.dispose();
    expect(host.agent()).toMatchObject(neon);
    expect(host.moves).toEqual([{ provider: "antigravity", effort: "medium", queueWhileBusy: true }]);

    host.list(false);
    const after = host.start();
    await settle();
    host.list(true);
    read(after, "antigravity", 4);
    read(after, "claude", 92);
    await settle();
    expect(host.agent()).toMatchObject({ provider: "claude", model: "claude-opus-5-6" });
    after.schedule();
    await settle();
    await after.dispose();
    expect(host.saved()).toEqual({ homes: {} });
  });

  it("forgets the earlier model when a person chooses another one", async () => {
    const host = server(opus());
    const controller = host.start();
    read(controller, "claude", 5);
    read(controller, "antigravity", 90);
    await settle();
    expect(Object.keys(host.saved().homes)).toEqual(["lead"]);
    host.choose({ provider: "codex", model: "gpt-6.2-sol", providerAccountId: undefined });
    controller.schedule();
    await settle();
    await controller.dispose();
    expect(host.saved()).toEqual({ homes: {} });
  });

  it("keeps the earlier model when a second move is queued and then fails", async () => {
    const sol = { provider: "codex" as const, model: "gpt-6.2-sol" };
    const host = server(opus({ backupModels: { automatic: true, order: [neon, sol] } }));
    const controller = host.start();
    const first = Date.now() - 60_000;
    read(controller, "claude", 5, first);
    read(controller, "antigravity", 90, first);
    await settle();
    expect(host.agent()).toMatchObject(neon);

    host.work(true);
    read(controller, "antigravity", 4);
    read(controller, "codex", 90);
    await settle();
    expect(host.agent()).toMatchObject({ ...neon, pendingRuntime: sol });

    controller.setMode("off");
    host.choose({ pendingRuntime: undefined });
    controller.schedule();
    await settle();
    expect(host.agent()).toMatchObject(neon);
    expect(host.saved().homes.lead?.home).toMatchObject({ provider: "claude", model: "claude-opus-5-6" });

    host.choose({ ...sol });
    controller.schedule();
    await settle();
    expect(host.saved().homes.lead).not.toHaveProperty("from");
    host.choose({ ...neon });
    controller.schedule();
    await settle();
    await controller.dispose();
    expect(host.saved()).toEqual({ homes: {} });
  });

  it("does not queue behind running work when the short window has just reset", async () => {
    const host = server(ballastTestAgent("builder", { provider: "codex", model: "gpt-6.2-sol" }));
    host.choose({ backupModels: { automatic: true, order: [{ provider: "claude", model: "claude-sonnet-5-6" }] } });
    host.work(true);
    const controller = host.start();
    const now = Date.now();
    controller.observe(
      { id: "codex", primary: window(300, 80, now - 60_000), secondary: window(10_080, 90, now + 96 * HOUR) },
      now - 2 * HOUR,
    );
    controller.observe(
      { id: "claude", primary: window(300, 95, now + HOUR), secondary: window(10_080, 95, now + 96 * HOUR) },
      now,
    );
    await settle();
    await controller.dispose();
    expect(host.moves.length).toBeGreaterThan(0);
    expect(host.moves.every((move) => !move.queueWhileBusy)).toBe(true);
    expect(host.agent()?.pendingRuntime).toBeUndefined();
  });

  it("queues behind running work only to leave a pool with no headroom", async () => {
    const host = server(ballastTestAgent("builder", { provider: "codex", model: "gpt-6.2-sol" }));
    host.choose({ backupModels: { automatic: true, order: [{ provider: "claude", model: "claude-sonnet-5-6" }] } });
    const controller = host.start();
    const now = Date.now();
    controller.observe(
      { id: "codex", primary: window(300, 20, now + 4 * HOUR), secondary: window(10_080, 90, now + 96 * HOUR) },
      now,
    );
    controller.observe(
      { id: "claude", primary: window(300, 95, now + HOUR), secondary: window(10_080, 95, now + 6 * HOUR) },
      now,
    );
    await settle();
    await controller.dispose();
    expect(host.moves).toEqual([{ provider: "claude", effort: "medium", queueWhileBusy: false }]);
  });

  it("drops damaged saved homes", () => {
    const home = { provider: "claude", model: "claude-opus-5-6" };
    expect(decodeBallastHomes({ version: 1, homes: { good: { home, target: neon }, bad: { home: 4 } } })).toEqual({
      homes: { good: { home, target: neon } },
    });
    expect(decodeBallastHomes({ version: 2, homes: {} })).toBeNull();
  });
});

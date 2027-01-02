import { usageQuotaForModel } from "@openbot/contracts/agent-providers";
import {
  type AccountUsageLimit,
  type AccountUsageWindow,
  type AgentBackupModelChoice,
  type AgentModelChoice,
  type AgentSummary,
  type BallastDecision,
  type BallastFamily,
  type BallastMode,
  type BallastPool,
  type BallastStatus,
  decodedModelId,
  isAgentModelChoice,
  sameAgentModelChoice,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Ballast, ballastPoolId } from "./ballast";
import type { BallastLogModel, BallastLogSink } from "./ballast-log";

const logger = createOpenBotLogger("ballast");

const MODEL_POLICY = {
  claude: { "claude-opus-5-6": "medium", "claude-sonnet-5-6": "medium" },
  codex: { "gpt-6.2-sol": "medium", "gpt-6.3-astra": "medium" },
  antigravity: { "gemini-4-neon": "medium", "gemini-helium": "medium" },
} as const;

const RESERVE_NAMES = new Set(["opus", "neon", "astra", "grok"]);
const ADVISOR_MODELS = new Set(["claude-opus-5-6", "gpt-6.2-sol", "gpt-6.3-astra", "gemini-4-neon"]);

function roleOf(agent: AgentSummary): "builder" | "advisor" | null {
  const title = agent.title.toLowerCase();
  if (/worker|visual|qa|junior|reserve/.test(title)) return null;
  if (/advisor|adviser|review|lead|coo|2ic|c5/.test(title)) return "advisor";
  if (/builder|engineer|developer|c4/.test(title)) return "builder";
  return null;
}

function providerFamily(provider: string): BallastFamily | undefined {
  if (provider === "claude") return "anthropic";
  if (provider === "codex") return "openai";
  if (provider === "antigravity") return "google";
  return undefined;
}

function policyEffort(choice: AgentBackupModelChoice) {
  const model = decodedModelId(choice.model);
  const policy = Object.entries(MODEL_POLICY).find(([provider]) => provider === choice.provider)?.[1];
  return policy && Object.entries(policy).find(([id]) => id === model)?.[1];
}

function windowsFor(limit: AccountUsageLimit, model?: string): AccountUsageWindow[] {
  const quota = usageQuotaForModel(limit, model);
  return [quota?.primary, quota?.secondary].filter((window) => window != null);
}

function activePool(agent: AgentSummary): string {
  return ballastPoolId(agent.provider, agent.providerAccountId);
}

export const isBallastReserve = (agent: AgentSummary): boolean => RESERVE_NAMES.has(agent.name.trim().toLowerCase());

export interface BallastHome {
  home: AgentModelChoice;
  target: AgentModelChoice;
  from?: AgentModelChoice;
}

export interface BallastHomes {
  homes: Record<string, BallastHome>;
}

export function decodeBallastHomes(value: unknown): BallastHomes | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !isDynamicRecord(value.homes)) return null;
  const homes: [string, BallastHome][] = [];
  for (const [agentId, entry] of Object.entries(value.homes)) {
    if (!isDynamicRecord(entry) || !isAgentModelChoice(entry.home) || !isAgentModelChoice(entry.target)) continue;
    homes.push([
      agentId,
      {
        home: modelChoice(entry.home),
        target: modelChoice(entry.target),
        ...(isAgentModelChoice(entry.from) ? { from: modelChoice(entry.from) } : {}),
      },
    ]);
  }
  return { homes: Object.fromEntries(homes) };
}

function modelChoice({ provider, model, providerAccountId }: AgentModelChoice): AgentModelChoice {
  return { provider, model, ...(providerAccountId ? { providerAccountId } : {}) };
}

function runsModel(agent: AgentSummary | undefined, choice: AgentModelChoice | undefined): boolean {
  return agent !== undefined && agent.provider === choice?.provider && agent.model === choice.model;
}

interface Runtime {
  agents(): readonly AgentSummary[];
  readiness(): (agentId: string, choice: AgentBackupModelChoice) => boolean;
  apply(
    agent: AgentSummary,
    target: AgentBackupModelChoice,
    queueWhileBusy: boolean,
  ): Promise<"apply" | "queue" | "refused">;
  homes?: { load(): BallastHomes; save(homes: BallastHomes): Promise<unknown> };
  manualSurge(): boolean;
  excluded(): readonly string[];
  changed(availabilityChanged: boolean): void;
}

export class BallastController {
  readonly #engine = new Ballast();
  readonly #home = new Map<string, BallastHome>();
  readonly #log: BallastLogSink | undefined;
  readonly #lastDecision = new Map<string, string>();
  #mode: BallastMode = "off";
  #runtime: Runtime | undefined;
  #scheduled = false;
  #evaluation: Promise<void> | undefined;
  #closing = false;
  #availability = "[false,[]]";
  #loggedAvailability = JSON.stringify(["off", false, false, []]);
  #lastMode: BallastMode = "off";
  #surge = false;
  #retryWhenIdle = new Set<string>();
  #resetTimer: ReturnType<typeof setTimeout> | undefined;
  #homeWrite: Promise<unknown> = Promise.resolve();

  constructor(log?: BallastLogSink) {
    this.#log = log;
  }

  connect(runtime: Runtime, mode: BallastMode): void {
    if (this.#closing) return;
    this.#runtime = runtime;
    for (const [agentId, entry] of Object.entries(runtime.homes?.load().homes ?? {})) this.#home.set(agentId, entry);
    this.setMode(mode);
  }

  setMode(mode: BallastMode): void {
    if (this.#closing) return;
    const previous = this.#mode;
    this.#mode = mode;
    if (previous !== mode) this.#log?.record({ kind: "mode", from: previous, to: mode });
    this.schedule();
  }

  manages(agent: AgentSummary): boolean {
    return (
      this.#mode === "auto" &&
      !this.#runtime?.manualSurge() &&
      !this.#pinned(agent) &&
      agent.backupModels?.automatic === true &&
      roleOf(agent) !== null
    );
  }

  #pinned(agent: AgentSummary, excluded = new Set(this.#runtime?.excluded())): boolean {
    return isBallastReserve(agent) || excluded.has(agent.id) || !!agent.pinnedAccountId;
  }

  observe(limit: AccountUsageLimit, now = Date.now()): void {
    if (this.#closing) return;
    const family = providerFamily(limit.id);
    if (!family || limit.readFailed || limit.sharedQuotaWith) return;
    const windows = windowsFor(limit, limit.id === "antigravity" ? "gemini-4-neon" : undefined);
    if (!windows.length) return;
    const poolId = ballastPoolId(limit.id, limit.accountId);
    const accepted = this.#engine.observe(poolId, family, windows, now);
    if (this.#log && accepted) {
      const pool = this.#engine.poolAt(poolId, now);
      if (pool) this.#recordPool(pool, now);
    }
    this.schedule();
  }

  #recordPool(pool: BallastPool, now: number): void {
    const { id: poolId, family, short, weekly, score, regime, targetShare } = pool;
    this.#log?.record({
      kind: "observe",
      at: new Date(now).toISOString(),
      poolId,
      family,
      short,
      weekly,
      score,
      regime,
      targetShare,
    });
  }

  completedTurn(agent: AgentSummary): void {
    this.#engine.completedTurn(activePool(agent));
    if (this.#retryWhenIdle.delete(agent.id)) this.schedule();
  }

  expirySurge(): boolean {
    return this.#mode === "auto" && this.#surge && !this.#runtime?.manualSurge();
  }

  async dispose(): Promise<void> {
    this.#closing = true;
    this.#scheduled = false;
    if (this.#resetTimer) clearTimeout(this.#resetTimer);
    this.#resetTimer = undefined;
    try {
      await this.#evaluation;
      await this.#homeWrite;
    } finally {
      this.#runtime = undefined;
    }
  }

  blockedUntil(agent: AgentSummary): { resetsAt: number | null } | null {
    if (this.#mode !== "auto" || this.#runtime?.manualSurge()) return null;
    const pool = this.#engine.pool(activePool(agent));
    if (!pool || (pool.regime !== "exhausted" && pool.regime !== "cooling")) return null;
    const reset = pool.weekly?.percentLeft === 0 ? pool.weekly.resetsAt : pool.short?.resetsAt;
    if (reset === null) return { resetsAt: null };
    return reset && reset > Date.now() ? { resetsAt: reset / 1_000 } : null;
  }

  status(): BallastStatus {
    const excluded = new Set(this.#runtime?.excluded());
    return {
      mode: this.#mode,
      ...this.#engine.status(),
      pinnedAgentIds: (this.#runtime?.agents() ?? [])
        .filter((agent) => this.#pinned(agent, excluded))
        .map((agent) => agent.id),
    };
  }

  schedule(): void {
    if (this.#closing) return;
    this.#scheduled = true;
    if (this.#evaluation || !this.#runtime) return;
    this.#evaluation = Promise.resolve()
      .then(() => {
        if (!this.#closing) return this.#evaluate();
      })
      .catch(() => {
        logger.warn("Ballast could not evaluate quota allocation.");
        this.#log?.record({ kind: "error", message: "evaluation-failed" });
      })
      .finally(() => {
        this.#evaluation = undefined;
        if (this.#scheduled) this.schedule();
      });
  }

  #saveHomes(runtime: Runtime): void {
    if (!runtime.homes) return;
    this.#homeWrite = runtime.homes.save({ homes: Object.fromEntries(this.#home) }).catch(() => {
      logger.warn("Ballast could not save the models that its agents return to.");
      this.#log?.record({ kind: "error", message: "homes-not-saved" });
    });
  }

  #pruneHomes(runtime: Runtime, agentById: ReadonlyMap<string, AgentSummary>, manualSurge: boolean): void {
    if (agentById.size === 0) return;
    let changed = false;
    for (const [agentId, { home, target, from }] of this.#home) {
      const agent = agentById.get(agentId);
      if (agent && (manualSurge || agent.pendingRuntime || agent.usageLimitReturn)) continue;
      const onTarget = runsModel(agent, target);
      if (agent && (onTarget || runsModel(agent, from)) && !sameAgentModelChoice(agent, home)) {
        if (!onTarget || !from) continue;
        this.#home.set(agentId, { home, target });
      } else this.#home.delete(agentId);
      changed = true;
    }
    if (changed) this.#saveHomes(runtime);
  }

  async #evaluate(): Promise<void> {
    this.#scheduled = false;
    const runtime = this.#runtime;
    if (!runtime) return;
    const agents = runtime.agents();
    const excluded = new Set(runtime.excluded());
    const manualSurge = runtime.manualSurge();
    const mode = this.#mode;
    const agentById = new Map(agents.map((agent) => [agent.id, agent]));
    this.#pruneHomes(runtime, agentById, manualSurge);
    for (const id of this.#retryWhenIdle) if (!agentById.has(id)) this.#retryWhenIdle.delete(id);
    const ready = runtime.readiness();
    const eligiblePools = new Set<string>();
    const options = new Map<string, Map<string, AgentBackupModelChoice>>();
    const seats = agents.flatMap((agent) => {
      const role = roleOf(agent);
      if (
        mode === "off" ||
        manualSurge ||
        !role ||
        this.#pinned(agent, excluded) ||
        !agent.backupModels?.automatic ||
        agent.pendingRuntime ||
        agent.usageLimitReturn ||
        agent.hiddenAt
      )
        return [];
      const home = this.#home.get(agent.id)?.home ?? agent;
      const byPool = new Map<string, AgentBackupModelChoice>();
      const checked = new Set<string>();
      for (const choice of [agent, home, ...agent.backupModels.order]) {
        const key = ballastPoolId(choice.provider, choice.providerAccountId);
        const identity = JSON.stringify([key, choice.model]);
        if (byPool.has(key) || checked.has(identity)) continue;
        checked.add(identity);
        const reasoningEffort = policyEffort(choice);
        if (
          !reasoningEffort ||
          (role === "advisor" && !ADVISOR_MODELS.has(decodedModelId(choice.model))) ||
          !ready(agent.id, choice)
        )
          continue;
        eligiblePools.add(key);
        byPool.set(key, {
          provider: choice.provider,
          model: choice.model,
          providerAccountId: choice.providerAccountId,
          reasoningEffort,
        });
      }
      options.set(agent.id, byPool);
      return [{ id: agent.id, role, current: activePool(agent), choices: [...byPool.keys()] }];
    });
    const now = Date.now();
    const seatIds = new Set(seats.map((seat) => seat.id));
    for (const id of this.#lastDecision.keys()) if (!seatIds.has(id)) this.#lastDecision.delete(id);
    const kept: BallastDecision[] = [];
    const flushKept = () => {
      for (const decision of kept) {
        const agent = agentById.get(decision.agentId);
        const choice = decision.to ? options.get(decision.agentId)?.get(decision.to.id) : undefined;
        this.#recordDecision(decision, decision.action, agent, choice);
      }
      kept.length = 0;
    };
    const allocation = this.#engine.allocate(
      seats,
      mode,
      now,
      manualSurge,
      (decision) => kept.push(decision),
      this.#log ? (pool) => this.#recordPool(pool, now) : undefined,
    );
    let step = allocation.next();
    const pools = [...this.#engine.pools()];
    this.#surge = pools.some((pool) => eligiblePools.has(pool.id) && pool.regime === "surge" && pool.score > 0);
    if (this.#resetTimer) clearTimeout(this.#resetTimer);
    this.#resetTimer = undefined;
    const nextReset = mode === "off" ? Infinity : this.#engine.nextExpiration(now);
    if (Number.isFinite(nextReset)) {
      this.#resetTimer = setTimeout(() => this.schedule(), nextReset - now);
      this.#resetTimer.unref();
    }
    const holds = new Map<string, number | null>();
    if (mode === "auto" && !manualSurge) {
      for (const agent of agents) {
        const hold = this.blockedUntil(agent);
        if (hold && ready(agent.id, agent)) holds.set(agent.id, hold.resetsAt);
      }
    }
    const expirySurge = this.expirySurge();
    const availability = JSON.stringify([expirySurge, [...holds]]);
    let availabilityChanged = this.#availability !== availability;
    this.#availability = availability;
    flushKept();
    while (!step.done) {
      const decision = step.value;
      const agent = agentById.get(decision.agentId);
      const choice = decision.to ? options.get(decision.agentId)?.get(decision.to.id) : undefined;
      if (mode !== "auto") {
        this.#recordDecision(decision, "recommend", agent, choice);
        step = allocation.next(undefined);
        flushKept();
        continue;
      }
      if (this.#closing || this.#mode !== "auto" || runtime.manualSurge()) break;
      if (!agent || !choice || this.#pinned(agent)) {
        this.#recordDecision(decision, "refused", agent, choice);
        step = allocation.next("refused");
        flushKept();
        continue;
      }
      let action: "apply" | "queue" | "refused" = "refused";
      try {
        const regime = decision.from?.regime;
        action = await runtime.apply(
          agent,
          choice,
          decision.reason === "emergency" || regime === "cooling" || regime === "exhausted",
        );
      } catch {
        action = "refused";
      }
      if (action !== "refused") {
        this.#home.set(agent.id, {
          home: this.#home.get(agent.id)?.home ?? modelChoice(agent),
          target: modelChoice(choice),
          ...(action === "queue" ? { from: modelChoice(agent) } : {}),
        });
        this.#saveHomes(runtime);
      }
      if (action === "refused") this.#retryWhenIdle.add(agent.id);
      else this.#retryWhenIdle.delete(agent.id);
      if (action === "apply") availabilityChanged = true;
      this.#recordDecision(decision, action, agent, choice);
      step = allocation.next(action);
      flushKept();
    }
    if (this.#log) {
      const loggedAvailability = JSON.stringify([mode, manualSurge, expirySurge, [...holds]]);
      if (this.#loggedAvailability !== loggedAvailability || availabilityChanged) {
        this.#log.record({
          kind: "availability",
          mode,
          expirySurge,
          manualSurge,
          holds: Object.fromEntries(holds),
        });
        this.#loggedAvailability = loggedAvailability;
      }
    }
    const modeChanged = mode !== this.#lastMode;
    this.#lastMode = mode;
    if (mode !== "off" || modeChanged || availabilityChanged) runtime.changed(availabilityChanged);
  }

  #modelFor(choice: { provider: string; model: string; reasoningEffort?: string | undefined }): BallastLogModel {
    return {
      provider: choice.provider,
      model: decodedModelId(choice.model),
      effort: choice.reasoningEffort ?? null,
    };
  }

  #recordDecision(
    decision: BallastDecision,
    action: BallastDecision["action"],
    agent: AgentSummary | undefined,
    toChoice: AgentBackupModelChoice | undefined,
  ): void {
    if (!this.#log) return;
    const fromPool = decision.from?.id ?? null;
    const toPool = decision.to?.id ?? null;
    const key = JSON.stringify([action, decision.reason, fromPool, toPool]);
    if (action === "keep" && this.#lastDecision.get(decision.agentId) === key) return;
    this.#lastDecision.set(decision.agentId, key);
    const fromModel = agent ? this.#modelFor(agent) : null;
    const toModel = toChoice
      ? this.#modelFor(toChoice)
      : decision.to && agent && decision.to.id === activePool(agent)
        ? fromModel
        : null;
    this.#log.record({
      kind: "decision",
      agentId: decision.agentId,
      fromPool,
      toPool,
      fromModel,
      toModel,
      reason: decision.reason,
      action,
      fromScore: decision.from?.score ?? null,
      toScore: decision.to?.score ?? null,
      fromRegime: decision.from?.regime ?? null,
      toRegime: decision.to?.regime ?? null,
    });
  }
}

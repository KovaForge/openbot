import { usageQuotaForModel } from "@openbot/contracts/agent-providers";
import {
  type AccountUsageLimit,
  type AccountUsageWindow,
  type AgentBackupModelChoice,
  type AgentSummary,
  type BallastFamily,
  type BallastMode,
  type BallastStatus,
  decodedModelId,
} from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";
import { Ballast, ballastPoolId } from "./ballast";

const logger = createOpenBotLogger("ballast");

const MODEL_POLICY = {
  claude: { "claude-opus-5-6": "medium", "claude-sonnet-5-6": "medium" },
  codex: { "gpt-6.2-sol": "medium", "gpt-6.3-astra": "medium" },
  antigravity: { "gemini-4-neon": "high", "gemini-helium": "high" },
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

interface Runtime {
  agents(): readonly AgentSummary[];
  readiness(): (agentId: string, choice: AgentBackupModelChoice) => boolean;
  apply(agent: AgentSummary, target: AgentBackupModelChoice): Promise<"apply" | "queue" | "refused">;
  manualSurge(): boolean;
  excluded(): readonly string[];
  changed(availabilityChanged: boolean): void;
}

export class BallastController {
  readonly #engine = new Ballast();
  readonly #home = new Map<string, AgentBackupModelChoice>();
  #mode: BallastMode = "off";
  #runtime: Runtime | undefined;
  #scheduled = false;
  #running = false;
  #availability = "[false,[]]";
  #lastMode: BallastMode = "off";
  #surge = false;
  #retryWhenIdle = new Set<string>();
  #resetTimer: ReturnType<typeof setTimeout> | undefined;

  connect(runtime: Runtime, mode: BallastMode): void {
    this.#runtime = runtime;
    this.setMode(mode);
  }

  setMode(mode: BallastMode): void {
    this.#mode = mode;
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
    const family = providerFamily(limit.id);
    if (!family || limit.readFailed || limit.sharedQuotaWith) return;
    const windows = windowsFor(limit, limit.id === "antigravity" ? "gemini-4-neon" : undefined);
    if (!windows.length) return;
    this.#engine.observe(ballastPoolId(limit.id, limit.accountId), family, windows, now);
    this.schedule();
  }

  completedTurn(agent: AgentSummary): void {
    this.#engine.completedTurn(activePool(agent));
    if (this.#retryWhenIdle.delete(agent.id)) this.schedule();
  }

  expirySurge(): boolean {
    return this.#mode === "auto" && this.#surge && !this.#runtime?.manualSurge();
  }

  dispose(): void {
    if (this.#resetTimer) clearTimeout(this.#resetTimer);
    this.#runtime = undefined;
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
    this.#scheduled = true;
    if (this.#running || !this.#runtime) return;
    this.#running = true;
    queueMicrotask(() => {
      void this.#evaluate()
        .catch(() => logger.warn("Ballast could not evaluate quota allocation."))
        .finally(() => {
          this.#running = false;
          if (this.#scheduled && this.#runtime) this.schedule();
        });
    });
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
    for (const id of this.#home.keys()) if (!agentById.has(id)) this.#home.delete(id);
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
      const home = this.#home.get(agent.id) ?? agent;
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
    const allocation = this.#engine.allocate(seats, mode, now, manualSurge);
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
    const availability = JSON.stringify([this.expirySurge(), [...holds]]);
    let availabilityChanged = this.#availability !== availability;
    this.#availability = availability;
    while (!step.done) {
      const decision = step.value;
      if (mode !== "auto") {
        step = allocation.next(undefined);
        continue;
      }
      if (this.#mode !== "auto" || runtime.manualSurge()) break;
      const agent = agentById.get(decision.agentId);
      const choice = decision.to && options.get(decision.agentId)?.get(decision.to.id);
      if (!agent || !choice || this.#pinned(agent)) {
        step = allocation.next("refused");
        continue;
      }
      let action: "apply" | "queue" | "refused" = "refused";
      try {
        action = await runtime.apply(agent, choice);
      } catch {
        action = "refused";
      }
      if (action !== "refused" && !this.#home.has(agent.id)) {
        this.#home.set(agent.id, {
          provider: agent.provider,
          model: agent.model,
          providerAccountId: agent.providerAccountId,
        });
      }
      if (action === "refused") this.#retryWhenIdle.add(agent.id);
      else this.#retryWhenIdle.delete(agent.id);
      if (action === "apply") availabilityChanged = true;
      step = allocation.next(action);
    }
    const modeChanged = mode !== this.#lastMode;
    this.#lastMode = mode;
    if (mode !== "off" || modeChanged || availabilityChanged) runtime.changed(availabilityChanged);
  }
}

import type {
  AccountUsageWindow,
  BallastDecision,
  BallastFamily,
  BallastMode,
  BallastPool,
  BallastWindow,
} from "@openbot/contracts/ipc";

// Bump this version (SemVer) when Ballast scoring, policy, or controller behavior changes.
export const BALLAST_VERSION = "0.2.0";

const HOUR = 3_600_000;
const SHORT_FLOOR = 10;
const COOLDOWN = 40 * 60_000;
const HYSTERESIS = 15;
const LOG_LIMIT = 100;
const POOL_LIMIT = 128;
const SHORT_MINUTES = 300;
const WEEK_MINUTES = 10_080;
const readingExpires = (reading: Reading, hours: number) =>
  Math.min(reading.resetsAt ?? Infinity, reading.observedAt + hours * HOUR);

interface Reading {
  percentLeft: number;
  resetsAt: number | null;
  observedAt: number;
  turns: number;
  perHour: number;
  perTurn: number;
}

interface PoolReading {
  family: BallastFamily;
  short: Reading | null;
  weekly: Reading | null;
  turns: number;
}

interface Seat {
  id: string;
  role: "builder" | "advisor";
  current: string | null;
  choices: readonly string[];
}

function observeWindow(
  previous: Reading | null,
  window: AccountUsageWindow | undefined,
  now: number,
  turns: number,
  prior: number,
): Reading | null {
  if (!window || !Number.isFinite(window.usedPercent)) return null;
  const percentLeft = Math.max(0, Math.min(100, 100 - window.usedPercent));
  const resetsAt = window.resetsAt === null ? null : window.resetsAt * 1_000;
  if (resetsAt !== null && resetsAt <= now) return previous;
  if (previous && now <= previous.observedAt) return previous;
  if (
    !previous ||
    (previous.resetsAt !== resetsAt &&
      (previous.resetsAt === null || resetsAt === null || Math.abs(previous.resetsAt - resetsAt) > 60_000))
  ) {
    return { percentLeft, resetsAt, turns, observedAt: now, perHour: prior, perTurn: 0.5 };
  }
  const consumed = Math.max(0, previous.percentLeft - percentLeft);
  const elapsed = (now - previous.observedAt) / HOUR;
  const weight = 1 - Math.exp(-elapsed);
  const completed = turns - previous.turns;
  return {
    percentLeft,
    resetsAt,
    observedAt: now,
    turns: completed > 0 ? turns : previous.turns,
    perHour: previous.perHour * (1 - weight) + (consumed / elapsed) * weight,
    perTurn: completed > 0 ? previous.perTurn * 0.7 + (consumed / completed) * 0.3 : previous.perTurn,
  };
}

function windowStatus(reading: Reading | null, now: number, durationHours: number): BallastWindow | null {
  if (!reading || readingExpires(reading, Math.min(durationHours, 24)) <= now) return null;
  const hoursToReset = reading.resetsAt === null ? durationHours : (reading.resetsAt - now) / HOUR;
  return {
    percentLeft: reading.percentLeft,
    resetsAt: reading.resetsAt,
    perHour: reading.perHour,
    perTurn: reading.perTurn,
    safePace: reading.percentLeft / Math.max(hoursToReset, 1 / 60),
    runwayHours: reading.percentLeft / Math.max(reading.perHour, 0.01),
  };
}

function scorePool(id: string, reading: PoolReading, now: number): BallastPool {
  const short = windowStatus(reading.short, now, 5);
  const weekly = windowStatus(reading.weekly, now, 168);
  const exhausted = short?.percentLeft === 0 || weekly?.percentLeft === 0;
  const cooling = short !== null && (short.percentLeft <= SHORT_FLOOR || short.perHour > short.safePace);
  const weeklySafe = weekly === null || weekly.perHour <= weekly.safePace;
  const timeToWeeklyReset = weekly?.resetsAt != null ? (weekly.resetsAt - now) / HOUR : Infinity;
  const surplus =
    short && weekly && weeklySafe && short.percentLeft >= 2 * SHORT_FLOOR
      ? Math.max(0, 1 - timeToWeeklyReset / 24) * (weekly.percentLeft / 100)
      : 0;
  const paceRatio = Math.min(
    short ? short.safePace / Math.max(short.perHour, 0.01) : Infinity,
    weekly ? weekly.safePace / Math.max(weekly.perHour, 0.01) : Infinity,
  );
  const baseScore = 100 * (1 - Math.exp(-paceRatio / 4));
  const score = short && !exhausted && !cooling ? Math.min(100, baseScore + 40 * surplus) : 0;
  return {
    id,
    family: reading.family,
    short,
    weekly,
    score,
    targetShare: 0,
    regime: exhausted ? "exhausted" : cooling ? "cooling" : surplus > 0 ? "surge" : "balanced",
  };
}

export function ballastPoolId(provider: string, accountId?: string): string {
  return `${provider}:${accountId ?? "default"}`;
}

export class Ballast {
  readonly #readings = new Map<string, PoolReading>();
  readonly #lastMoves = new Map<string, number>();
  readonly #log: BallastDecision[] = [];
  #logPosition = 0;
  #pools = new Map<string, BallastPool>();

  observe(id: string, family: BallastFamily, windows: readonly AccountUsageWindow[], now: number): boolean {
    const previous = this.#readings.get(id);
    const turns = previous?.turns ?? 0;
    const short = observeWindow(
      previous?.short ?? null,
      windows.find((window) => window.windowDurationMins === SHORT_MINUTES),
      now,
      turns,
      2,
    );
    const weekly = observeWindow(
      previous?.weekly ?? null,
      windows.find((window) => window.windowDurationMins === WEEK_MINUTES),
      now,
      turns,
      0.2,
    );
    if (!previous && this.#readings.size >= POOL_LIMIT) {
      const oldest = this.#readings.keys().next();
      if (!oldest.done) this.#readings.delete(oldest.value);
    }
    this.#readings.delete(id);
    this.#readings.set(id, { family, short, weekly, turns });
    return short !== (previous?.short ?? null) || weekly !== (previous?.weekly ?? null);
  }

  completedTurn(poolId: string): void {
    const reading = this.#readings.get(poolId);
    if (reading) reading.turns++;
  }

  pool(id: string): BallastPool | undefined {
    return this.#pools.get(id);
  }

  poolAt(id: string, now: number): BallastPool | undefined {
    return this.#scorePools(now).find((pool) => pool.id === id);
  }

  #scorePools(now: number): BallastPool[] {
    const pools = [...this.#readings].map(([id, reading]) => scorePool(id, reading, now));
    const total = pools.reduce((sum, pool) => sum + pool.score, 0);
    for (const pool of pools) pool.targetShare = total > 0 ? (pool.score / total) * 100 : 0;
    return pools;
  }

  evaluate(seats: readonly Seat[], mode: BallastMode, now: number, manualSurge: boolean): BallastDecision[] {
    const decisions: BallastDecision[] = [];
    for (const decision of this.allocate(seats, mode, now, manualSurge)) decisions.push(decision);
    return decisions;
  }

  nextExpiration(now: number): number {
    let next = Infinity;
    for (const { short, weekly } of this.#readings.values()) {
      for (const expiry of [short ? readingExpires(short, 5) : 0, weekly ? readingExpires(weekly, 24) : 0]) {
        if (expiry > now) next = Math.min(next, expiry);
      }
    }
    return next;
  }

  *allocate(
    seats: readonly Seat[],
    mode: BallastMode,
    now: number,
    manualSurge: boolean,
    onKeep?: (decision: BallastDecision) => void,
    onExpire?: (pool: BallastPool) => void,
  ): Generator<BallastDecision, void, "apply" | "queue" | "refused" | undefined> {
    const pools = this.#scorePools(now);
    if (onExpire) {
      for (const pool of pools) {
        const previous = this.#pools.get(pool.id);
        const reading = this.#readings.get(pool.id);
        if (
          (previous?.short && reading?.short && !pool.short) ||
          (previous?.weekly && reading?.weekly && !pool.weekly)
        ) {
          onExpire(pool);
        }
      }
    }
    this.#pools = new Map(pools.map((pool) => [pool.id, pool]));
    if (mode === "off" || manualSurge || !pools.length) return;
    const assigned = new Map<string, number>();
    const used = { builder: new Set<BallastFamily>(), advisor: new Set<BallastFamily>() };
    const buckets: { seat: Seat; candidates: BallastPool[] }[][] = Array.from({ length: 8 }, () => []);
    for (const seat of seats) {
      const candidates = seat.choices.flatMap((id) => {
        const pool = this.#pools.get(id);
        return pool && pool.score > 0 ? [pool] : [];
      });
      const count = new Set(candidates.map((pool) => pool.family)).size;
      buckets[(seat.role === "builder" ? 0 : 4) + count]?.push({ seat, candidates });
    }
    for (const { seat, candidates } of buckets.flat()) {
      const current = seat.current === null ? undefined : this.#pools.get(seat.current);
      const incumbent = candidates.find((pool) => pool.id === seat.current);
      const canMove = now - (this.#lastMoves.get(seat.id) ?? -Infinity) >= COOLDOWN;
      const emergency =
        (current?.short != null && current.short.percentLeft <= SHORT_FLOOR) || current?.weekly?.percentLeft === 0;
      const roleFamilies = used[seat.role];
      const fresh = candidates.filter((pool) => !roleFamilies.has(pool.family));
      const otherFamilies = seat.role === "advisor" ? used.builder : used.advisor;
      const crossFamily = fresh.filter((pool) => !otherFamilies.has(pool.family));
      const preferred = crossFamily.length ? crossFamily : fresh.length ? fresh : candidates;
      let target: BallastPool | undefined;
      let best = -1;
      for (const pool of preferred) {
        const weight = pool.score / (1 + (assigned.get(pool.id) ?? 0));
        if (weight <= best) continue;
        best = weight;
        target = pool;
      }
      const diversity =
        target !== undefined &&
        current !== undefined &&
        target.family !== current.family &&
        ((fresh.length > 0 && roleFamilies.has(current.family)) ||
          (crossFamily.length > 0 && otherFamilies.has(current.family)));
      const currentWeight = incumbent ? incumbent.score / (1 + (assigned.get(incumbent.id) ?? 0)) : 0;
      const scoreGain = best - currentWeight + (diversity ? HYSTERESIS : 0);
      const reason = !target
        ? "no-headroom"
        : target.id === seat.current
          ? "balanced"
          : emergency
            ? "emergency"
            : !canMove
              ? "cooldown"
              : scoreGain >= HYSTERESIS
                ? diversity
                  ? "diversity"
                  : "score"
                : "hysteresis";
      const move = reason === "emergency" || reason === "diversity" || reason === "score";
      const decision: BallastDecision = {
        at: now,
        agentId: seat.id,
        from: current ?? null,
        to: target ?? null,
        reason,
        action: move ? "recommend" : "keep",
      };
      this.record(decision);
      if (!move) onKeep?.(decision);
      const outcome = move ? yield decision : undefined;
      if (outcome) this.record({ ...decision, action: outcome });
      const allocation = move && outcome !== "refused" ? target : current;
      if (allocation) {
        assigned.set(allocation.id, (assigned.get(allocation.id) ?? 0) + 1);
        roleFamilies.add(allocation.family);
      }
    }
  }

  record(decision: BallastDecision): void {
    if (decision.action === "apply" || decision.action === "queue") {
      this.#lastMoves.delete(decision.agentId);
      this.#lastMoves.set(decision.agentId, decision.at);
      if (this.#lastMoves.size > 500) {
        const oldest = this.#lastMoves.keys().next();
        if (!oldest.done) this.#lastMoves.delete(oldest.value);
      }
    }
    this.#log[this.#logPosition] = decision;
    this.#logPosition = (this.#logPosition + 1) % LOG_LIMIT;
  }

  pools(): Iterable<BallastPool> {
    return this.#pools.values();
  }

  status(): { pools: BallastPool[]; decisions: BallastDecision[] } {
    return {
      pools: [...this.#pools.values()],
      decisions: [...this.#log.slice(this.#logPosition), ...this.#log.slice(0, this.#logPosition)].reverse(),
    };
  }
}

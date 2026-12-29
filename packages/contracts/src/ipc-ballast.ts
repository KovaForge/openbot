import { isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export const BALLAST_MODES = ["off", "shadow", "auto"] as const;
const FAMILIES = ["anthropic", "openai", "google"] as const;
const REGIMES = ["balanced", "cooling", "surge", "exhausted"] as const;
const REASONS = ["balanced", "no-headroom", "emergency", "cooldown", "diversity", "score", "hysteresis"] as const;
const ACTIONS = ["keep", "recommend", "apply", "queue", "refused"] as const;

export type BallastMode = (typeof BALLAST_MODES)[number];
export type BallastFamily = (typeof FAMILIES)[number];

export interface BallastWindow {
  percentLeft: number;
  resetsAt: number | null;
  perHour: number;
  perTurn: number;
  safePace: number;
  runwayHours: number;
}

export interface BallastPool {
  id: string;
  family: BallastFamily;
  short: BallastWindow | null;
  weekly: BallastWindow | null;
  score: number;
  targetShare: number;
  regime: (typeof REGIMES)[number];
}

export interface BallastDecision {
  at: number;
  agentId: string;
  from: BallastPool | null;
  to: BallastPool | null;
  reason: (typeof REASONS)[number];
  action: (typeof ACTIONS)[number];
}

export interface BallastStatus {
  mode: BallastMode;
  pools: BallastPool[];
  decisions: BallastDecision[];
  pinnedAgentIds: string[];
}

export function isBallastMode(value: unknown): value is BallastMode {
  return BALLAST_MODES.some((mode) => value === mode);
}

export function parseBallastMode(value: unknown): BallastMode {
  if (!isDynamicRecord(value) || !isBallastMode(value.mode)) throw new Error("Invalid Ballast mode.");
  return value.mode;
}

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function percentage(value: unknown): value is number {
  return nonNegative(value) && value <= 100;
}

function isWindow(value: unknown): value is BallastWindow {
  return (
    isDynamicRecord(value) &&
    percentage(value.percentLeft) &&
    (value.resetsAt === null || nonNegative(value.resetsAt)) &&
    nonNegative(value.perHour) &&
    nonNegative(value.perTurn) &&
    nonNegative(value.safePace) &&
    nonNegative(value.runwayHours)
  );
}

function isPool(value: unknown): value is BallastPool {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    FAMILIES.some((family) => family === value.family) &&
    (value.short === null || isWindow(value.short)) &&
    (value.weekly === null || isWindow(value.weekly)) &&
    percentage(value.score) &&
    percentage(value.targetShare) &&
    REGIMES.some((regime) => regime === value.regime)
  );
}

function isDecision(value: unknown): value is BallastDecision {
  return (
    isDynamicRecord(value) &&
    nonNegative(value.at) &&
    isIdentifier(value.agentId) &&
    (value.from === null || isPool(value.from)) &&
    (value.to === null || isPool(value.to)) &&
    REASONS.some((reason) => reason === value.reason) &&
    ACTIONS.some((action) => action === value.action)
  );
}

export function isBallastStatus(value: unknown): value is BallastStatus {
  return (
    isDynamicRecord(value) &&
    isBallastMode(value.mode) &&
    Array.isArray(value.pools) &&
    value.pools.length <= 128 &&
    value.pools.every(isPool) &&
    Array.isArray(value.decisions) &&
    value.decisions.length <= 100 &&
    value.decisions.every(isDecision) &&
    Array.isArray(value.pinnedAgentIds) &&
    value.pinnedAgentIds.length <= 500 &&
    value.pinnedAgentIds.every(isIdentifier)
  );
}

export function decodeBallastStatus(value: unknown): BallastStatus {
  if (!isBallastStatus(value)) throw new Error("Invalid Ballast status.");
  return value;
}

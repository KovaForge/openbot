import { BALLAST_MODES } from "../ipc-ballast";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, empty, fields, identifier, list, nullable, type OptionalRouteCodec, oneOf } from "./admin-wire";

export const BALLAST_CAPABILITY = "ballast-v1";
export const BALLAST_ROUTES = {
  status: "/v1/admin/host/ballast",
  update: "/v1/admin/host/ballast/update",
} as const;

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid Ballast number.");
  return value;
}

const window = fields({
  percentLeft: number,
  resetsAt: nullable(number),
  perHour: number,
  perTurn: number,
  safePace: number,
  runwayHours: number,
});
const pool = fields({
  id: identifier,
  family: oneOf("anthropic", "openai", "google"),
  short: nullable(window),
  weekly: nullable(window),
  score: number,
  targetShare: number,
  regime: oneOf("balanced", "cooling", "surge", "exhausted"),
});
const decision = fields({
  at: number,
  agentId: identifier,
  from: nullable(pool),
  to: nullable(pool),
  reason: oneOf("balanced", "no-headroom", "emergency", "cooldown", "diversity", "score", "hysteresis"),
  action: oneOf("keep", "recommend", "apply", "queue", "refused"),
});
const mode = oneOf(...BALLAST_MODES);
const status = fields({
  mode,
  pools: list(pool, 128),
  decisions: list(decision, 100),
  pinnedAgentIds: list(identifier, 500),
});

export const BALLAST_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [BALLAST_ROUTES.status, adminRoute(empty, status)],
  [BALLAST_ROUTES.update, adminRoute(fields({ mode }), status)],
]);

export type BallastEvent = { type: "ballast-changed" };

export function ballastEvent(value: unknown): BallastEvent | null {
  return isDynamicRecord(value) && value.type === "ballast-changed" ? { type: "ballast-changed" } : null;
}

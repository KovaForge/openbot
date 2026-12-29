import {
  FREE_RESET_MODE_EXCLUDED_AGENTS_MAX,
  FREE_RESET_MODE_FAMILIES,
  FREE_RESET_MODE_NOTE_MAX,
  FREE_RESET_MODE_PHASES,
} from "../ipc-free-reset-mode";
import { isDynamicRecord } from "../runtime-values";
import {
  adminRoute,
  boolean,
  count,
  empty,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";

export const FREE_RESET_MODE_CAPABILITY = "free-reset-mode-v1";

export const FREE_RESET_MODE_ROUTES = {
  status: "/v1/admin/host/free-reset-mode",
  update: "/v1/admin/host/free-reset-mode/update",
  stop: "/v1/admin/host/free-reset-mode/stop",
} as const;

const settings = fields(
  {
    overrideMixedModelFamilies: boolean,
    autoScheduleCrossModelReview: boolean,
  },
  {
    excludedAgentIds: list(identifier, FREE_RESET_MODE_EXCLUDED_AGENTS_MAX),
  },
);

const status = fields({
  settings,
  active: boolean,
  phase: oneOf(...FREE_RESET_MODE_PHASES),
  family: nullable(oneOf(...FREE_RESET_MODE_FAMILIES)),
  startedAt: nullable(string(64)),
  until: nullable(string(64)),
  damaged: boolean,
  agentCount: count,
  problemCount: count,
  note: nullable(string(FREE_RESET_MODE_NOTE_MAX)),
});

export const FREE_RESET_MODE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [FREE_RESET_MODE_ROUTES.status, adminRoute(empty, status)],
  [FREE_RESET_MODE_ROUTES.update, adminRoute(settings, status)],
  [FREE_RESET_MODE_ROUTES.stop, adminRoute(empty, status)],
]);

export type FreeResetModeEvent = { type: "free-reset-mode-changed" };

export function freeResetModeEvent(value: unknown): FreeResetModeEvent | null {
  if (!isDynamicRecord(value) || value.type !== "free-reset-mode-changed") return null;
  return { type: "free-reset-mode-changed" };
}

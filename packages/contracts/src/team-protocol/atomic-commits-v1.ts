import { ATOMIC_COMMIT_OWNERS_MAX } from "../ipc-atomic-commits";
import { adminRoute, empty, fields, list, type OptionalRouteCodec, string } from "./admin-wire";

export const ATOMIC_COMMITS_CAPABILITY = "atomic-commits-v1";

export const ATOMIC_COMMITS_ROUTES = {
  settings: "/v1/admin/host/atomic-commits",
  update: "/v1/admin/host/atomic-commits/update",
} as const;

const settings = fields({ owners: list(string(39), ATOMIC_COMMIT_OWNERS_MAX) });

export const ATOMIC_COMMITS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [ATOMIC_COMMITS_ROUTES.settings, adminRoute(empty, settings)],
  [ATOMIC_COMMITS_ROUTES.update, adminRoute(settings, settings)],
]);

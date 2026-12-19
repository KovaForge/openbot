import {
  CONFIG_SYNC_BRANCH_MAX,
  CONFIG_SYNC_ERRORS,
  CONFIG_SYNC_FOLDER_MAX,
  CONFIG_SYNC_STATES,
  CONFIG_SYNC_URL_MAX,
} from "../ipc-config-sync";
import {
  adminRoute,
  boolean,
  count,
  empty,
  fields,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";

export const CONFIG_SYNC_CAPABILITY = "config-sync-v1";

export const CONFIG_SYNC_ROUTES = {
  status: "/v1/admin/host/config-sync",
  update: "/v1/admin/host/config-sync/update",
  sync: "/v1/admin/host/config-sync/sync",
} as const;

const settings = fields({
  enabled: boolean,
  repositoryUrl: string(CONFIG_SYNC_URL_MAX),
  folder: string(CONFIG_SYNC_FOLDER_MAX),
  branch: string(CONFIG_SYNC_BRANCH_MAX),
});
const status = fields({
  settings,
  state: oneOf(...CONFIG_SYNC_STATES),
  error: nullable(oneOf(...CONFIG_SYNC_ERRORS)),
  pending: boolean,
  lastSyncedAt: nullable(string(64)),
  lastCommit: nullable(string(64)),
  fileCount: nullable(count),
  installUrl: nullable(string(512)),
});

export const CONFIG_SYNC_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [CONFIG_SYNC_ROUTES.status, adminRoute(empty, status)],
  [CONFIG_SYNC_ROUTES.update, adminRoute(settings, status)],
  [CONFIG_SYNC_ROUTES.sync, adminRoute(empty, status)],
]);

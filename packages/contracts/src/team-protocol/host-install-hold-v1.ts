import { adminRoute, count, empty, fields, nullable, type OptionalRouteCodec, string } from "./admin-wire";

export const HOST_INSTALL_HOLD_CAPABILITY = "host-install-hold-v1";

export const HOST_INSTALL_HOLD_ROUTES = {
  status: "/v1/admin/host/install-hold",
  cancel: "/v1/admin/host/install-hold/cancel",
} as const;

const snapshot = fields({ hold: nullable(fields({ since: count, until: count, version: nullable(string(128)) })) });

export const HOST_INSTALL_HOLD_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [HOST_INSTALL_HOLD_ROUTES.status, adminRoute(empty, snapshot)],
  [HOST_INSTALL_HOLD_ROUTES.cancel, adminRoute(empty, snapshot)],
]);

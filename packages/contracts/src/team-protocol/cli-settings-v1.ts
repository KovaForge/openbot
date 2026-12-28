import { adminRoute, boolean, empty, fields, type OptionalRouteCodec } from "./admin-wire";

export const CLI_SETTINGS_CAPABILITY = "cli-settings-v1";

export const CLI_SETTINGS_ROUTES = {
  settings: "/v1/admin/host/cli-settings",
  update: "/v1/admin/host/cli-settings/update",
} as const;

const settings = fields({ enabled: boolean });

export const CLI_SETTINGS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [CLI_SETTINGS_ROUTES.settings, adminRoute(empty, settings)],
  [CLI_SETTINGS_ROUTES.update, adminRoute(settings, settings)],
]);

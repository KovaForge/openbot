import { parseConfigSyncSettings } from "@openbot/contracts/ipc";
import { CONFIG_SYNC_CAPABILITY, CONFIG_SYNC_ROUTES } from "@openbot/contracts/team-protocol/config-sync-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireOwner } from "./request-helpers";

const ROUTES: readonly string[] = Object.values(CONFIG_SYNC_ROUTES);

export async function routeConfigSync(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.includes(url.pathname)) return "unmatched";
  const configSync = admin?.configSync;
  if (!configSync || !capabilities.has(CONFIG_SYNC_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.configSyncUnsupported"));
  requireOwner(member);
  const body = await readJson(request);
  if (url.pathname === CONFIG_SYNC_ROUTES.status) return json(200, configSync.status());
  if (url.pathname === CONFIG_SYNC_ROUTES.sync) return json(200, await runCauseEffect(configSync.syncNow()));
  let settings: ReturnType<typeof parseConfigSyncSettings>;
  try {
    settings = parseConfigSyncSettings(body);
  } catch {
    throw new HttpError(400, sourceText("error.host.configSyncTarget"));
  }
  try {
    return json(200, await runCauseEffect(configSync.update(settings)));
  } catch {
    throw new HttpError(400, sourceText("error.host.configSyncTarget"));
  }
}

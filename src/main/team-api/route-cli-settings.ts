import { type CliSettingsAccess, parseCliSettingsAccess } from "@openbot/contracts/ipc";
import { CLI_SETTINGS_CAPABILITY, CLI_SETTINGS_ROUTES } from "@openbot/contracts/team-protocol/cli-settings-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: readonly string[] = Object.values(CLI_SETTINGS_ROUTES);

export async function routeCliSettings(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.includes(url.pathname)) return "unmatched";
  const cliSettings = admin?.cliSettings;
  if (!cliSettings || !capabilities.has(CLI_SETTINGS_CAPABILITY))
    throw new HttpError(400, sourceText("error.remote.cliSettingsUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === CLI_SETTINGS_ROUTES.settings) return json(200, cliSettings.get());
  let settings: CliSettingsAccess;
  try {
    settings = parseCliSettingsAccess(body);
  } catch {
    throw new HttpError(400, sourceText("error.remote.cliSettingsInvalid"));
  }
  return json(200, await runCauseEffect(cliSettings.set(settings)));
}

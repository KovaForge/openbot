import { type FreeResetModeSettings, parseFreeResetModeSettings } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import {
  FREE_RESET_MODE_CAPABILITY,
  FREE_RESET_MODE_ROUTES,
} from "@openbot/contracts/team-protocol/free-reset-mode-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: readonly string[] = Object.values(FREE_RESET_MODE_ROUTES);

export async function routeFreeResetMode(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.includes(url.pathname)) return "unmatched";
  const freeResetMode = admin?.freeResetMode;
  if (!freeResetMode || !capabilities.has(FREE_RESET_MODE_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.freeResetModeUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === FREE_RESET_MODE_ROUTES.status) return json(200, freeResetMode.status());
  if (url.pathname === FREE_RESET_MODE_ROUTES.stop) return json(200, await runCauseEffect(freeResetMode.stop()));
  let settings: FreeResetModeSettings;
  try {
    const parsed = parseFreeResetModeSettings(body);
    settings =
      isDynamicRecord(body) && body.excludedAgentIds === undefined
        ? { ...parsed, excludedAgentIds: [...freeResetMode.status().settings.excludedAgentIds] }
        : parsed;
  } catch {
    throw new HttpError(400, sourceText("error.team.freeResetModeInvalid"));
  }
  return json(200, await runCauseEffect(freeResetMode.update(settings)));
}

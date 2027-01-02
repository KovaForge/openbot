import {
  HOST_INSTALL_HOLD_CAPABILITY,
  HOST_INSTALL_HOLD_ROUTES,
} from "@openbot/contracts/team-protocol/host-install-hold-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeHostInstallHold(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== HOST_INSTALL_HOLD_ROUTES.status && url.pathname !== HOST_INSTALL_HOLD_ROUTES.cancel)
  )
    return "unmatched";
  const installHold = admin?.installHold;
  if (!installHold || !capabilities.has(HOST_INSTALL_HOLD_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.installHoldUnsupported"));
  requireAdmin(member);
  await readJson(request);
  return json(200, url.pathname === HOST_INSTALL_HOLD_ROUTES.cancel ? installHold.cancel() : installHold.status());
}

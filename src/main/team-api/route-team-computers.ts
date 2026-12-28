import { TEAM_COMPUTERS_CAPABILITY, TEAM_COMPUTERS_ROUTES } from "@openbot/contracts/team-protocol/team-computers-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiComputers } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

export async function routeTeamComputers(
  context: TeamApiRequestContext,
  computers: TeamApiComputers | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || url.pathname !== TEAM_COMPUTERS_ROUTES.read) return "unmatched";
  if (!computers || !capabilities.has(TEAM_COMPUTERS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.computersUnsupported"));
  await readJson(request);
  const snapshot = await computers.read({ memberId: member.id, isOwner: member.role === "owner" });
  return json(200, snapshot);
}

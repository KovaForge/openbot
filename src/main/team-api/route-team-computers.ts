import {
  decodeSetComputerSharingPolicyInput,
  TEAM_COMPUTER_SHARING_POLICY_CAPABILITY,
  TEAM_COMPUTERS_CAPABILITY,
  TEAM_COMPUTERS_ROUTES,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiComputers } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, validInput } from "./request-helpers";

export async function routeTeamComputers(
  context: TeamApiRequestContext,
  computers: TeamApiComputers | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (
    method !== "POST" ||
    (url.pathname !== TEAM_COMPUTERS_ROUTES.read && url.pathname !== TEAM_COMPUTERS_ROUTES.setPolicy)
  )
    return "unmatched";
  if (!computers || !capabilities.has(TEAM_COMPUTERS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.computersUnsupported"));
  const body = await readJson(request);
  if (url.pathname === TEAM_COMPUTERS_ROUTES.setPolicy) {
    if (!capabilities.has(TEAM_COMPUTER_SHARING_POLICY_CAPABILITY) || !computers.setPolicy)
      throw new HttpError(400, sourceText("error.team.computersUnsupported"));
    const input = validInput(decodeSetComputerSharingPolicyInput, body, sourceText("error.team.requestFailed"));
    const ok = computers.setPolicy({ memberId: member.id, isOwner: member.role === "owner" }, input);
    if (!ok) throw new HttpError(404, sourceText("error.team.computerPolicyNotFound"));
    return json(200, {});
  }
  const snapshot = await computers.read({ memberId: member.id, isOwner: member.role === "owner" });
  return json(200, snapshot);
}

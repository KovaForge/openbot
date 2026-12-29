import {
  CLIENT_COMPUTER_CAPABILITY,
  CLIENT_COMPUTER_LIMITS,
  CLIENT_COMPUTER_ROUTES,
  type ClientComputerPresence,
  decodeClientComputerAnswer,
  decodeClientComputerPresence,
  normalizeTailscaleIp,
} from "@openbot/contracts/team-protocol/client-computer-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiClientComputer } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, validInput } from "./request-helpers";

export async function routeClientComputer(
  context: TeamApiRequestContext,
  clientComputer: TeamApiClientComputer | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json, member, sessionId } = context;
  if (
    method !== "POST" ||
    (url.pathname !== CLIENT_COMPUTER_ROUTES.presence && url.pathname !== CLIENT_COMPUTER_ROUTES.result)
  )
    return "unmatched";
  if (!clientComputer || !capabilities.has(CLIENT_COMPUTER_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.clientComputerUnsupported"));
  const body = await readJson(request);
  if (url.pathname === CLIENT_COMPUTER_ROUTES.presence) {
    const decoded = validInput(decodeClientComputerPresence, body, sourceText("error.team.requestFailed"));
    const observedIp = normalizeTailscaleIp(request.socket?.remoteAddress);
    const presence: ClientComputerPresence =
      decoded.sharing && observedIp
        ? {
            ...decoded,
            tailscaleIps: [...new Set([observedIp, ...(decoded.tailscaleIps ?? [])])].slice(
              0,
              CLIENT_COMPUTER_LIMITS.tailscaleIps,
            ),
          }
        : decoded;
    clientComputer.setPresence(member.id, sessionId, presence);
    return json(200, {});
  }
  const answer = validInput(decodeClientComputerAnswer, body, sourceText("error.team.requestFailed"));
  if (!clientComputer.resolve(member.id, sessionId, answer))
    throw new HttpError(404, sourceText("error.team.clientComputerCommandUnknown"));
  return json(200, {});
}

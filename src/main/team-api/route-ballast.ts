import { type BallastMode, parseBallastMode } from "@openbot/contracts/ipc";
import { BALLAST_CAPABILITY, BALLAST_ROUTES } from "@openbot/contracts/team-protocol/ballast-v1";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeBallast(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  ballast: TeamApiAdmin["ballast"],
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || (url.pathname !== BALLAST_ROUTES.status && url.pathname !== BALLAST_ROUTES.update)) {
    return "unmatched";
  }
  if (!ballast || !capabilities.has(BALLAST_CAPABILITY)) return "unmatched";
  requireAdmin(member);
  if (url.pathname === BALLAST_ROUTES.status) return json(200, ballast.status());
  const body = await readJson(request);
  let mode: BallastMode;
  try {
    mode = parseBallastMode(body);
  } catch {
    throw new HttpError(400, "Invalid Ballast mode.");
  }
  return json(200, await runCauseEffect(ballast.update(mode)));
}

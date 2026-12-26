import { type AtomicCommitSettings, parseAtomicCommitSettings } from "@openbot/contracts/ipc";
import { ATOMIC_COMMITS_CAPABILITY, ATOMIC_COMMITS_ROUTES } from "@openbot/contracts/team-protocol/atomic-commits-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const ROUTES: readonly string[] = Object.values(ATOMIC_COMMITS_ROUTES);

export async function routeAtomicCommits(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.includes(url.pathname)) return "unmatched";
  const atomicCommits = admin?.atomicCommits;
  if (!atomicCommits || !capabilities.has(ATOMIC_COMMITS_CAPABILITY))
    throw new HttpError(400, sourceText("error.remote.atomicCommitsUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  if (url.pathname === ATOMIC_COMMITS_ROUTES.settings) return json(200, atomicCommits.get());
  let settings: AtomicCommitSettings;
  try {
    settings = parseAtomicCommitSettings(body);
  } catch {
    throw new HttpError(400, sourceText("error.remote.atomicCommitsInvalid"));
  }
  return json(200, await runCauseEffect(atomicCommits.set(settings)));
}

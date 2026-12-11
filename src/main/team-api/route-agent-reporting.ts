import { type AgentReportingChanges, parseAgentReportingChanges } from "@openbot/contracts/ipc";
import {
  AGENT_REPORTING_CAPABILITY,
  AGENT_REPORTING_ROUTES,
} from "@openbot/contracts/team-protocol/agent-reporting-v1";
import { sourceText } from "@openbot/i18n/source";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeAgentReporting(
  context: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "readReportingLines" | "saveReportingLines"> | undefined,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, json } = context;
  if (method !== "POST" || !Object.values(AGENT_REPORTING_ROUTES).some((path) => path === url.pathname))
    return "unmatched";
  if (!agents || !capabilities.has(AGENT_REPORTING_CAPABILITY))
    throw new HttpError(400, sourceText("error.agent.reportingUnsupported"));
  if (url.pathname === AGENT_REPORTING_ROUTES.read) {
    await readJson(request);
    return json(200, agents.readReportingLines(hiddenAgentIds));
  }
  requireAdmin(context.member);
  const body = await readJson(request);
  let input: AgentReportingChanges;
  try {
    input = parseAgentReportingChanges(body);
  } catch {
    throw new HttpError(400, sourceText("error.agent.reportingInvalid"));
  }
  try {
    return json(200, agents.saveReportingLines(input, hiddenAgentIds));
  } catch (error) {
    if (error instanceof Error && error.message === sourceText("error.agent.reportingUnknown"))
      throw new HttpError(404, sourceText("error.team.agentNotFound"));
    if (error instanceof Error && error.message === sourceText("error.agent.reportingInvalid"))
      throw new HttpError(400, sourceText("error.agent.reportingInvalid"));
    throw error;
  }
}

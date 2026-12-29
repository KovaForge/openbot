import { agentAccessRank, isWorkflowBuilderAgentId, parseResolveApprovalInboxItemInput } from "@openbot/contracts/ipc";
import {
  APPROVALS_INBOX_CAPABILITY,
  APPROVALS_INBOX_ROUTES,
} from "@openbot/contracts/team-protocol/approvals-inbox-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { ApprovalInboxNotFoundError, ApprovalInboxValidationError } from "../../backend/approvals/service";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

const ROUTES: readonly string[] = Object.values(APPROVALS_INBOX_ROUTES);

export async function routeApprovalsInbox(
  context: Pick<
    TeamApiRequestContext,
    "method" | "url" | "capabilities" | "member" | "agentLevel" | "request" | "json"
  >,
  agents: Pick<TeamApiAgents, "listApprovalsInbox" | "resolveApprovalInboxItem" | "listApprovalsLiveAttention"> & {
    listAgents(): readonly { id: string }[];
  },
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !ROUTES.includes(url.pathname)) return "unmatched";
  if (!capabilities.has(APPROVALS_INBOX_CAPABILITY)) {
    throw new HttpError(400, sourceText("error.team.approvalsInboxUnsupported"));
  }
  if (url.pathname === APPROVALS_INBOX_ROUTES.list) {
    return json(200, agents.listApprovalsInbox(member.id));
  }
  if (url.pathname === APPROVALS_INBOX_ROUTES.live) {
    const shownAgentIds = new Set(
      agents
        .listAgents()
        .map((agent) => agent.id)
        .filter(
          (agentId) =>
            !hiddenAgentIds.has(agentId) &&
            !isWorkflowBuilderAgentId(agentId) &&
            agentAccessRank(context.agentLevel(agentId)) > 0,
        ),
    );
    return json(200, agents.listApprovalsLiveAttention(shownAgentIds, member.id));
  }
  const body = await readJson(request);
  let input: ReturnType<typeof parseResolveApprovalInboxItemInput>;
  try {
    input = parseResolveApprovalInboxItemInput(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.approvalsInboxInvalid"));
  }
  const outcome = await Effect.runPromise(Effect.result(agents.resolveApprovalInboxItem(member.id, input)));
  if (Result.isFailure(outcome)) {
    const cause = outcome.failure;
    if (cause instanceof ApprovalInboxNotFoundError) {
      throw new HttpError(404, sourceText("error.team.approvalsInboxNotFound"));
    }
    if (cause instanceof ApprovalInboxValidationError) {
      throw new HttpError(400, sourceText("error.team.approvalsInboxInvalid"));
    }
    throw cause;
  }
  return json(200, outcome.success);
}

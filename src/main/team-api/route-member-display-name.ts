import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { isString } from "@openbot/contracts/runtime-values";
import {
  MEMBER_DISPLAY_NAME_CAPABILITY,
  MEMBER_DISPLAY_NAME_ROUTES,
} from "@openbot/contracts/team-protocol/member-display-name-v1";
import { validateServerMemberName } from "@openbot/contracts/validation";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import { memberAuditName } from "../server-audit-store";
import { serverMemberNameErrorText, type TeamStore } from "../team-store";
import type { TeamApiOptions } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin, stringField } from "./request-helpers";

export interface MemberDisplayNameRouteDependencies {
  store: Pick<TeamStore, "listMembers" | "updateMember">;
  updateMember?: TeamApiOptions["updateMember"];
  refreshPresence: () => void;
}

export function memberUpdateHttpError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message === sourceText("error.team.ownerCannotChange")) throw new HttpError(403, message);
  if (message === sourceText("error.team.memberNotFound") || message === sourceText("error.host.memberNotFound")) {
    throw new HttpError(404, message);
  }
  if (
    message === sourceText("error.team.memberNameTooShort", { min: INPUT_LIMITS.profileNameMin }) ||
    message === sourceText("error.team.memberNameTooLong", { max: INPUT_LIMITS.profileName }) ||
    message === sourceText("error.team.memberNameInvalid")
  ) {
    throw new HttpError(400, message);
  }
  throw error;
}

export function parseServerDisplayNameField(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value) || value.length > INPUT_LIMITS.accountName) {
    throw new HttpError(400, sourceText("error.team.memberNameInvalid"));
  }
  const result = validateServerMemberName(value);
  if (result.error) throw new HttpError(400, serverMemberNameErrorText(result.error));
  return result.name || null;
}

export async function routeMemberDisplayName(
  context: Pick<TeamApiRequestContext, "method" | "url" | "capabilities" | "member" | "request" | "json">,
  { store, updateMember, refreshPresence }: MemberDisplayNameRouteDependencies,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || url.pathname !== MEMBER_DISPLAY_NAME_ROUTES.set) return "unmatched";
  if (!capabilities.has(MEMBER_DISPLAY_NAME_CAPABILITY)) {
    throw new HttpError(400, sourceText("error.team.memberNameUnsupported"));
  }
  requireAdmin(member);
  const body = await readJson(request);
  const memberId = stringField(body, "memberId", false, INPUT_LIMITS.identifier);
  const serverDisplayName = parseServerDisplayNameField(body.serverDisplayName);
  const target = store.listMembers().find((candidate) => candidate.id === memberId);
  if (target?.role === "owner") throw new HttpError(403, sourceText("error.team.ownerCannotChange"));
  try {
    if (updateMember) {
      return json(200, await runCauseEffect(updateMember({ memberId, serverDisplayName }, memberAuditName(member))));
    }
    const updated = await runCauseEffect(store.updateMember(memberId, { serverDisplayName }));
    refreshPresence();
    return json(200, updated);
  } catch (error) {
    memberUpdateHttpError(error);
  }
}

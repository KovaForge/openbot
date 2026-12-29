import { INPUT_LIMITS } from "../input-limits";
import {
  AGENT_RUNTIME_PERMISSION_PATHS_LIMIT,
  AGENT_RUNTIME_QUESTION_DESCRIPTION_LIMIT,
  AGENT_RUNTIME_QUESTION_HEADER_LIMIT,
  AGENT_RUNTIME_TEXT_LIMIT,
} from "../ipc-agent-runtime";
import { BROWSER_TAKEOVER_REASONS, BROWSER_VAULT_SKIP_REASONS, isBrowserTakeoverRequest } from "../ipc-approvals";
import {
  APPROVAL_INBOX_KINDS,
  APPROVAL_INBOX_LIMITS,
  APPROVAL_INBOX_RESOLUTION_STATUSES,
  APPROVAL_INBOX_STATUSES,
  isSafeApprovalExternalUrl,
} from "../ipc-approvals-inbox";
import { isDynamicRecord, isString } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  empty,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const APPROVALS_INBOX_CAPABILITY = "approvals-inbox-v1";

export const APPROVALS_INBOX_ROUTES = {
  list: "/v1/approvals-inbox/list",
  resolve: "/v1/approvals-inbox/resolve",
  live: "/v1/approvals-inbox/live",
} as const;

const externalUrl: AdminDecoder = (value) => {
  if (!isSafeApprovalExternalUrl(value)) throw new Error("Invalid approval external URL.");
  return value;
};

const requestId: AdminDecoder = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (isString(value) && value.length > 0 && value.length <= 128) return value;
  throw new Error("Invalid request ID.");
};

const item = fields({
  id: string(APPROVAL_INBOX_LIMITS.id),
  dedupeKey: nullable(string(APPROVAL_INBOX_LIMITS.dedupeKey)),
  kind: oneOf(...APPROVAL_INBOX_KINDS),
  status: oneOf(...APPROVAL_INBOX_STATUSES),
  title: string(APPROVAL_INBOX_LIMITS.title),
  summary: string(APPROVAL_INBOX_LIMITS.summary),
  recommendation: nullable(string(APPROVAL_INBOX_LIMITS.recommendation)),
  externalUrl: nullable(externalUrl),
  externalLabel: nullable(string(APPROVAL_INBOX_LIMITS.externalLabel)),
  sourceAgentId: nullable(identifier),
  sourceChannelId: nullable(identifier),
  sourceThreadId: nullable(identifier),
  sourceLabel: nullable(string(APPROVAL_INBOX_LIMITS.sourceLabel)),
  resolutionNote: nullable(string(APPROVAL_INBOX_LIMITS.resolutionNote)),
  createdAt: string(APPROVAL_INBOX_LIMITS.timestamp),
  updatedAt: string(APPROVAL_INBOX_LIMITS.timestamp),
  resolvedAt: nullable(string(APPROVAL_INBOX_LIMITS.timestamp)),
});

const resolveRequest = fields(
  {
    id: string(APPROVAL_INBOX_LIMITS.id),
    status: oneOf(...APPROVAL_INBOX_RESOLUTION_STATUSES),
  },
  {
    note: string(APPROVAL_INBOX_LIMITS.resolutionNote),
  },
);

const runtimeQuestionOption = fields({
  label: string(INPUT_LIMITS.promptOptionLabel),
  description: string(AGENT_RUNTIME_QUESTION_DESCRIPTION_LIMIT),
});

const runtimeQuestion = fields(
  {
    id: identifier,
    header: string(AGENT_RUNTIME_QUESTION_HEADER_LIMIT),
    question: string(AGENT_RUNTIME_TEXT_LIMIT),
    isSecret: boolean,
    options: nullable(list(runtimeQuestionOption, INPUT_LIMITS.promptOptions)),
  },
  {
    detail: string(AGENT_RUNTIME_TEXT_LIMIT),
    multiSelect: boolean,
  },
);

const runtimePrompt = fields(
  {
    requestId,
    agentId: identifier,
    threadId: identifier,
    turnId: identifier,
    questions: list(runtimeQuestion, INPUT_LIMITS.promptQuestions),
  },
  {
    detached: boolean,
  },
);

const runtimePaths = list(string(AGENT_RUNTIME_TEXT_LIMIT), AGENT_RUNTIME_PERMISSION_PATHS_LIMIT);

const runtimeApproval = fields({
  requestId,
  agentId: identifier,
  threadId: identifier,
  turnId: identifier,
  kind: oneOf("command", "file-change", "permissions"),
  command: nullable(string(AGENT_RUNTIME_TEXT_LIMIT)),
  cwd: nullable(string(AGENT_RUNTIME_TEXT_LIMIT)),
  reason: nullable(string(AGENT_RUNTIME_TEXT_LIMIT)),
  grantRoot: nullable(string(AGENT_RUNTIME_TEXT_LIMIT)),
  truncated: boolean,
  permissions: nullable(fields({ fileSystem: fields({ read: runtimePaths, write: runtimePaths }), network: boolean })),
});

const browserTakeover: AdminDecoder = (value) => {
  if (!isBrowserTakeoverRequest(value)) throw new Error("Invalid browser takeover request.");
  const decoded: Record<string, TeamProtocolV2Json> = {
    requestId: value.requestId,
    agentId: value.agentId,
    threadId: value.threadId,
    turnId: value.turnId,
    tabId: value.tabId,
  };
  if (value.secret !== undefined) {
    const secret: Record<string, TeamProtocolV2Json> = {
      method: value.secret.method,
      origin: value.secret.origin,
      digits: value.secret.digits,
    };
    if (value.secret.requiresReload === true) secret.requiresReload = true;
    decoded.secret = secret;
  }
  if (value.reason !== undefined && BROWSER_TAKEOVER_REASONS.includes(value.reason)) {
    decoded.reason = value.reason;
  }
  if (value.vaultSkip !== undefined && BROWSER_VAULT_SKIP_REASONS.includes(value.vaultSkip)) {
    decoded.vaultSkip = value.vaultSkip;
  }
  return decoded;
};

export const APPROVALS_INBOX_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [APPROVALS_INBOX_ROUTES.list, adminRoute(empty, fields({ items: list(item, APPROVAL_INBOX_LIMITS.items) }))],
  [APPROVALS_INBOX_ROUTES.resolve, adminRoute(resolveRequest, item)],
  [
    APPROVALS_INBOX_ROUTES.live,
    adminRoute(
      empty,
      fields({
        pendingPrompts: list(runtimePrompt, APPROVAL_INBOX_LIMITS.liveAttention),
        pendingApprovals: list(runtimeApproval, APPROVAL_INBOX_LIMITS.liveAttention),
        pendingBrowserTakeovers: list(browserTakeover, APPROVAL_INBOX_LIMITS.liveAttention),
      }),
    ),
  ],
]);

export type ApprovalsInboxEvent = { type: "approvals-inbox-changed" };

export function approvalsInboxEvent(value: unknown): ApprovalsInboxEvent | null {
  if (!isDynamicRecord(value) || value.type !== "approvals-inbox-changed") return null;
  return { type: "approvals-inbox-changed" };
}

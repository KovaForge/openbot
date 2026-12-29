import {
  type AgentRuntimeApproval,
  type AgentRuntimePrompt,
  isRuntimeApproval,
  isRuntimePrompt,
} from "./ipc-agent-runtime";
import { type BrowserTakeoverRequest, isBrowserTakeoverRequest } from "./ipc-approvals";
import { isBoundedString, isIdentifier, isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export const APPROVAL_INBOX_KINDS = ["approval", "decision"] as const;
export type ApprovalInboxKind = (typeof APPROVAL_INBOX_KINDS)[number];

export const APPROVAL_INBOX_STATUSES = ["pending", "approved", "declined", "done"] as const;
export type ApprovalInboxStatus = (typeof APPROVAL_INBOX_STATUSES)[number];

export const APPROVAL_INBOX_RESOLUTION_STATUSES = ["approved", "declined", "done"] as const;
export type ApprovalInboxResolutionStatus = (typeof APPROVAL_INBOX_RESOLUTION_STATUSES)[number];

export const APPROVAL_INBOX_LIMITS = {
  items: 200,
  resolvedKeep: 100,
  liveAttention: 64,
  id: 128,
  dedupeKey: 160,
  title: 160,
  summary: 1000,
  recommendation: 400,
  externalUrl: 1024,
  externalLabel: 80,
  sourceLabel: 80,
  resolutionNote: 400,
  timestamp: 64,
} as const;

export interface ApprovalInboxItem {
  id: string;
  dedupeKey: string | null;
  kind: ApprovalInboxKind;
  status: ApprovalInboxStatus;
  title: string;
  summary: string;
  recommendation: string | null;
  externalUrl: string | null;
  externalLabel: string | null;
  sourceAgentId: string | null;
  sourceChannelId: string | null;
  sourceThreadId: string | null;
  sourceLabel: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ApprovalsInboxListResponse {
  items: ApprovalInboxItem[];
}

export interface ResolveApprovalInboxItemInput {
  id: string;
  status: ApprovalInboxResolutionStatus;
  note?: string;
}

export interface ApprovalsLiveAttentionResponse {
  pendingPrompts: AgentRuntimePrompt[];
  pendingApprovals: AgentRuntimeApproval[];
  pendingBrowserTakeovers: BrowserTakeoverRequest[];
}

function hasControlOrWhitespace(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isSafeApprovalExternalUrl(value: unknown): value is string {
  if (!isString(value) || value.length === 0 || value.length > APPROVAL_INBOX_LIMITS.externalUrl) return false;
  if (hasControlOrWhitespace(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    isBoundedString(value, APPROVAL_INBOX_LIMITS.timestamp) && value.length > 0 && Number.isFinite(Date.parse(value))
  );
}

function isNullableIdentifier(value: unknown): value is string | null {
  return value === null || isIdentifier(value);
}

export function isApprovalInboxItem(value: unknown): value is ApprovalInboxItem {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, APPROVAL_INBOX_LIMITS.id) &&
    value.id.length > 0 &&
    isNullableBoundedString(value.dedupeKey, APPROVAL_INBOX_LIMITS.dedupeKey) &&
    isOneOf(APPROVAL_INBOX_KINDS, value.kind) &&
    isOneOf(APPROVAL_INBOX_STATUSES, value.status) &&
    isBoundedString(value.title, APPROVAL_INBOX_LIMITS.title) &&
    value.title.length > 0 &&
    isBoundedString(value.summary, APPROVAL_INBOX_LIMITS.summary) &&
    isNullableBoundedString(value.recommendation, APPROVAL_INBOX_LIMITS.recommendation) &&
    (value.externalUrl === null || isSafeApprovalExternalUrl(value.externalUrl)) &&
    isNullableBoundedString(value.externalLabel, APPROVAL_INBOX_LIMITS.externalLabel) &&
    isNullableIdentifier(value.sourceAgentId) &&
    isNullableIdentifier(value.sourceChannelId) &&
    isNullableIdentifier(value.sourceThreadId) &&
    isNullableBoundedString(value.sourceLabel, APPROVAL_INBOX_LIMITS.sourceLabel) &&
    isNullableBoundedString(value.resolutionNote, APPROVAL_INBOX_LIMITS.resolutionNote) &&
    isIsoTimestamp(value.createdAt) &&
    isIsoTimestamp(value.updatedAt) &&
    (value.resolvedAt === null || isIsoTimestamp(value.resolvedAt))
  );
}

export function decodeApprovalInboxItem(value: unknown): ApprovalInboxItem {
  if (!isApprovalInboxItem(value)) throw new Error("Invalid approval inbox item.");
  return value;
}

export function decodeApprovalsInboxListResponse(value: unknown): ApprovalsInboxListResponse {
  if (
    !isDynamicRecord(value) ||
    !Array.isArray(value.items) ||
    value.items.length > APPROVAL_INBOX_LIMITS.items ||
    !value.items.every(isApprovalInboxItem)
  ) {
    throw new Error("Invalid approvals inbox list.");
  }
  return { items: value.items };
}

export function parseResolveApprovalInboxItemInput(value: unknown): ResolveApprovalInboxItemInput {
  if (!isDynamicRecord(value)) throw new Error("Invalid approval resolution input.");
  if (!isBoundedString(value.id, APPROVAL_INBOX_LIMITS.id) || value.id.trim().length === 0) {
    throw new Error("Invalid approval item ID.");
  }
  if (!isOneOf(APPROVAL_INBOX_RESOLUTION_STATUSES, value.status)) {
    throw new Error("Invalid approval resolution status.");
  }
  if (value.note !== undefined) {
    if (!isBoundedString(value.note, APPROVAL_INBOX_LIMITS.resolutionNote)) {
      throw new Error("Invalid approval resolution note.");
    }
    const trimmed = value.note.trim();
    return trimmed.length > 0
      ? { id: value.id.trim(), status: value.status, note: trimmed }
      : { id: value.id.trim(), status: value.status };
  }
  return { id: value.id.trim(), status: value.status };
}

export function decodeApprovalsLiveAttentionResponse(value: unknown): ApprovalsLiveAttentionResponse {
  if (
    !isDynamicRecord(value) ||
    !Array.isArray(value.pendingPrompts) ||
    value.pendingPrompts.length > APPROVAL_INBOX_LIMITS.liveAttention ||
    !value.pendingPrompts.every(isRuntimePrompt) ||
    !Array.isArray(value.pendingApprovals) ||
    value.pendingApprovals.length > APPROVAL_INBOX_LIMITS.liveAttention ||
    !value.pendingApprovals.every(isRuntimeApproval) ||
    !Array.isArray(value.pendingBrowserTakeovers) ||
    value.pendingBrowserTakeovers.length > APPROVAL_INBOX_LIMITS.liveAttention ||
    !value.pendingBrowserTakeovers.every(isBrowserTakeoverRequest)
  ) {
    throw new Error("Invalid approvals live attention response.");
  }
  return {
    pendingPrompts: value.pendingPrompts,
    pendingApprovals: value.pendingApprovals,
    pendingBrowserTakeovers: value.pendingBrowserTakeovers,
  };
}

import { isIdentifier } from "./ipc-bounded-values";
import { type DynamicRecord, isDynamicRecord } from "./runtime-values";

export const AGENT_REPORTING_CHANGES_LIMIT = 200;
export const AGENT_REPORTING_LINES_LIMIT = 1000;

export type AgentReportingLineStyle = "dotted";

export type AgentPlacement =
  | { kind: "top" }
  | { kind: "under"; managerId: string; style?: AgentReportingLineStyle }
  | { kind: "unplaced" };

export interface AgentReportingLine {
  agentId: string;
  placement: AgentPlacement;
}

export interface AgentReportingLines {
  lines: AgentReportingLine[];
}

export interface AgentReportingChange {
  agentId: string;
  expected: AgentPlacement;
  next: AgentPlacement;
}

export interface AgentReportingChanges {
  changes: AgentReportingChange[];
}

export const UNPLACED: AgentPlacement = { kind: "unplaced" };

function hasOnlyKeys(value: DynamicRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

export function isAgentPlacement(value: unknown): value is AgentPlacement {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "top" || value.kind === "unplaced") return hasOnlyKeys(value, ["kind"]);
  return (
    value.kind === "under" &&
    hasOnlyKeys(value, ["kind", "managerId", "style"]) &&
    isIdentifier(value.managerId) &&
    (!("style" in value) || value.style === "dotted")
  );
}

export function samePlacement(left: AgentPlacement, right: AgentPlacement): boolean {
  if (left.kind !== right.kind) return false;
  return (
    left.kind !== "under" ||
    (right.kind === "under" &&
      left.managerId === right.managerId &&
      (left.style ?? "solid") === (right.style ?? "solid"))
  );
}

function isAgentReportingLine(value: unknown): value is AgentReportingLine {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["agentId", "placement"]) &&
    isIdentifier(value.agentId) &&
    isAgentPlacement(value.placement)
  );
}

export function isAgentReportingLines(value: unknown): value is AgentReportingLines {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["lines"]) &&
    Array.isArray(value.lines) &&
    value.lines.length <= AGENT_REPORTING_LINES_LIMIT &&
    value.lines.every(isAgentReportingLine) &&
    new Set(value.lines.map((line) => line.agentId)).size === value.lines.length
  );
}

function isAgentReportingChange(value: unknown): value is AgentReportingChange {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["agentId", "expected", "next"]) &&
    isIdentifier(value.agentId) &&
    isAgentPlacement(value.expected) &&
    isAgentPlacement(value.next)
  );
}

function isAgentReportingChanges(value: unknown): value is AgentReportingChanges {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["changes"]) &&
    Array.isArray(value.changes) &&
    value.changes.length <= AGENT_REPORTING_CHANGES_LIMIT &&
    value.changes.every(isAgentReportingChange) &&
    new Set(value.changes.map((change) => change.agentId)).size === value.changes.length
  );
}

function copyPlacement(placement: AgentPlacement): AgentPlacement {
  if (placement.kind !== "under") return { kind: placement.kind };
  return placement.style === "dotted"
    ? { kind: "under", managerId: placement.managerId, style: "dotted" }
    : { kind: "under", managerId: placement.managerId };
}

export function parseAgentReportingChanges(value: unknown): AgentReportingChanges {
  if (!isAgentReportingChanges(value)) throw new Error("Invalid reporting changes.");
  return {
    changes: value.changes.map((change) => ({
      agentId: change.agentId,
      expected: copyPlacement(change.expected),
      next: copyPlacement(change.next),
    })),
  };
}

export function parseAgentReportingLines(value: unknown): AgentReportingLines {
  if (!isAgentReportingLines(value)) throw new Error("Invalid reporting lines.");
  return {
    lines: value.lines.map((line) => ({ agentId: line.agentId, placement: copyPlacement(line.placement) })),
  };
}

export interface AgentReportingResult {
  status: "saved" | "conflict";
  lines: AgentReportingLine[];
}

export function isAgentReportingResult(value: unknown): value is AgentReportingResult {
  return (
    isDynamicRecord(value) &&
    hasOnlyKeys(value, ["status", "lines"]) &&
    (value.status === "saved" || value.status === "conflict") &&
    isAgentReportingLines({ lines: value.lines })
  );
}

export function parseAgentReportingResult(value: unknown): AgentReportingResult {
  if (!isAgentReportingResult(value)) throw new Error("Invalid reporting result.");
  return { status: value.status, lines: parseAgentReportingLines({ lines: value.lines }).lines };
}

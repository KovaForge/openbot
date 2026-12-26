import {
  AGENT_REPORTING_CHANGES_LIMIT,
  type AgentPlacement,
  type AgentReportingChange,
  type AgentReportingLine,
  samePlacement,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";

export class ReportingSaveError extends Error {
  constructor(readonly kind: "unknown" | "invalid") {
    super(kind === "unknown" ? sourceText("error.agent.reportingUnknown") : sourceText("error.agent.reportingInvalid"));
  }
}

export type ReportingLinks = ReadonlyMap<string, string | null>;
export type ReportingWrites = ReadonlyMap<string, string | null | undefined>;
export type ReportingStyles = ReadonlyMap<string, "dotted">;
export type ReportingStyleWrites = ReadonlyMap<string, "dotted" | undefined>;

export type ReportingPlan =
  | { kind: "unknown" }
  | { kind: "conflict" }
  | { kind: "invalid" }
  | { kind: "unchanged" }
  | { kind: "write"; writes: ReportingWrites; styles: ReportingStyleWrites };

const UNPLACED: AgentPlacement = { kind: "unplaced" };

function rawPlacement(
  agentId: string,
  link: string | null | undefined,
  style: "dotted" | undefined,
  visible: ReadonlySet<string>,
): AgentPlacement {
  if (link === undefined) return UNPLACED;
  if (link === null) return { kind: "top" };
  if (link === agentId || !visible.has(link)) return UNPLACED;
  return style === "dotted" ? { kind: "under", managerId: link, style: "dotted" } : { kind: "under", managerId: link };
}

function loopMembers(placements: ReadonlyMap<string, AgentPlacement>): Set<string> {
  const settled = new Set<string>();
  const members = new Set<string>();
  for (const start of placements.keys()) {
    if (settled.has(start)) continue;
    const path: string[] = [];
    const onPath = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !settled.has(current)) {
      const seen = onPath.get(current);
      if (seen !== undefined) {
        for (const member of path.slice(seen)) members.add(member);
        break;
      }
      onPath.set(current, path.length);
      path.push(current);
      const placement: AgentPlacement | undefined = placements.get(current);
      current = placement?.kind === "under" ? placement.managerId : undefined;
    }
    for (const id of path) settled.add(id);
  }
  return members;
}

export function resolvePlacements(
  visibleIds: readonly string[],
  links: ReportingLinks,
  styles?: ReportingStyles,
): Map<string, AgentPlacement> {
  const visible = new Set(visibleIds);
  const placements = new Map<string, AgentPlacement>();
  for (const id of visibleIds) placements.set(id, rawPlacement(id, links.get(id), styles?.get(id), visible));
  for (const id of loopMembers(placements)) placements.set(id, UNPLACED);
  return placements;
}

export function reportingLinesOf(placements: ReadonlyMap<string, AgentPlacement>): AgentReportingLine[] {
  return [...placements].map(([agentId, placement]) => ({ agentId, placement }));
}

function isKnown(placement: AgentPlacement, visible: ReadonlySet<string>): boolean {
  return placement.kind !== "under" || visible.has(placement.managerId);
}

export function planReportingSave(
  visibleIds: readonly string[],
  links: ReportingLinks,
  changes: readonly AgentReportingChange[],
  styles?: ReportingStyles,
): ReportingPlan {
  if (changes.length > AGENT_REPORTING_CHANGES_LIMIT) return { kind: "invalid" };
  const visible = new Set(visibleIds);
  const current = resolvePlacements(visibleIds, links, styles);
  for (const change of changes) {
    if (!visible.has(change.agentId) || !isKnown(change.expected, visible) || !isKnown(change.next, visible))
      return { kind: "unknown" };
  }
  const differing = changes.filter((change) => {
    const placement = current.get(change.agentId) ?? UNPLACED;
    return !samePlacement(placement, change.next);
  });
  if (differing.length === 0) return { kind: "unchanged" };
  for (const change of changes) {
    if (!samePlacement(current.get(change.agentId) ?? UNPLACED, change.expected)) return { kind: "conflict" };
  }
  const proposed = new Map(current);
  for (const change of differing) {
    if (change.next.kind === "under" && change.next.managerId === change.agentId) return { kind: "invalid" };
    proposed.set(change.agentId, change.next);
  }
  if (loopMembers(proposed).size > 0) return { kind: "invalid" };
  const writes = new Map<string, string | null | undefined>();
  const styleWrites = new Map<string, "dotted" | undefined>();
  for (const change of differing) {
    writes.set(
      change.agentId,
      change.next.kind === "top" ? null : change.next.kind === "under" ? change.next.managerId : undefined,
    );
    styleWrites.set(
      change.agentId,
      change.next.kind === "under" && change.next.style === "dotted" ? "dotted" : undefined,
    );
  }
  return { kind: "write", writes, styles: styleWrites };
}

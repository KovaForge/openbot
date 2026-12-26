import {
  type AgentPlacement,
  type AgentReportingChange,
  type AgentReportingLine,
  type AgentReportingResult,
  samePlacement,
  UNPLACED,
} from "@openbot/contracts/ipc";
import type { TeamMemberRow } from "./team-rows";

export type TeamChartView = "chart" | "list";

export type TeamChartSaveResult = AgentReportingResult | { status: "failed" };

export type TeamChartSource =
  | { kind: "unavailable" }
  | { kind: "loading" }
  | { kind: "failed"; retry: () => void }
  | {
      kind: "ready";
      lines: readonly AgentReportingLine[];
      canEdit: boolean;
      view: TeamChartView;
      setView: (view: TeamChartView) => void;
      save: (changes: AgentReportingChange[]) => Promise<TeamChartSaveResult>;
    };

export interface TeamChartNode {
  row: TeamMemberRow;
  managerName: string | null;
  dotted: boolean;
  depth: number;
  columns: number;
  reports: TeamChartNode[];
}

export interface TeamChartTree {
  tops: TeamChartNode[];
  unplaced: TeamChartNode[];
  linked: number;
}

function compareRows(left: TeamMemberRow, right: TeamMemberRow): number {
  return left.agent.name.localeCompare(right.agent.name, "en") || left.agent.id.localeCompare(right.agent.id, "en");
}

export function placementMap(lines: readonly AgentReportingLine[]): Map<string, AgentPlacement> {
  return new Map(lines.map((line) => [line.agentId, line.placement]));
}

export function buildTeamChart(
  rows: readonly TeamMemberRow[],
  lines: readonly AgentReportingLine[],
  folded?: ReadonlySet<string>,
): TeamChartTree {
  const placements = placementMap(lines);
  const present = new Map(rows.map((row) => [row.agent.id, row]));
  const reportsOf = new Map<string, Array<{ row: TeamMemberRow; dotted: boolean }>>();
  const topRows: TeamMemberRow[] = [];
  const unplacedRows: TeamMemberRow[] = [];
  let linked = 0;
  for (const row of rows) {
    const placement = placements.get(row.agent.id) ?? UNPLACED;
    if (placement.kind === "top") {
      topRows.push(row);
      linked++;
    } else if (placement.kind === "under" && placement.managerId !== row.agent.id && present.has(placement.managerId)) {
      reportsOf.set(placement.managerId, [
        ...(reportsOf.get(placement.managerId) ?? []),
        { row, dotted: placement.style === "dotted" },
      ]);
      linked++;
    } else {
      unplacedRows.push(row);
    }
  }
  const seen = new Set<string>();
  const node = (row: TeamMemberRow, depth: number, manager: TeamMemberRow | null, dotted = false): TeamChartNode => {
    seen.add(row.agent.id);
    const reports = (reportsOf.get(row.agent.id) ?? [])
      .toSorted((left, right) => Number(left.dotted) - Number(right.dotted) || compareRows(left.row, right.row))
      .filter((report) => !seen.has(report.row.agent.id))
      .map((report) => node(report.row, depth + 1, row, report.dotted));
    const columns = folded?.has(row.agent.id)
      ? 1
      : Math.max(
          1,
          reports.reduce((sum, child) => sum + child.columns, 0),
        );
    return { row, managerName: manager?.agent.name ?? null, dotted, depth, columns, reports };
  };
  const tops = topRows.toSorted(compareRows).map((row) => node(row, 0, null));
  const unplaced = unplacedRows.toSorted(compareRows).map((row) => node(row, 0, null));
  const stranded: TeamChartNode[] = [];
  for (const row of rows.toSorted(compareRows)) {
    if (!seen.has(row.agent.id)) stranded.push(node(row, 0, null));
  }
  return { tops, unplaced: [...unplaced, ...stranded], linked };
}

export function hasTeamChartLinks(rows: readonly TeamMemberRow[], lines: readonly AgentReportingLine[]): boolean {
  return buildTeamChart(rows, lines).linked > 0;
}

export type TeamListSort = "hierarchy" | "name" | "status" | "model";

const STATE_ORDER: Readonly<Record<TeamMemberRow["state"]["kind"], number>> = {
  working: 0,
  limited: 1,
  onBackup: 2,
  idle: 3,
};

export function sortedRows(rows: readonly TeamMemberRow[]): TeamMemberRow[] {
  return rows.toSorted(compareRows);
}

export function orderTeamRows(
  rows: readonly TeamMemberRow[],
  sort: TeamListSort,
  lines?: readonly AgentReportingLine[],
): TeamMemberRow[] {
  if (sort === "name") return sortedRows(rows);
  if (sort === "status") {
    return rows.toSorted(
      (left, right) => STATE_ORDER[left.state.kind] - STATE_ORDER[right.state.kind] || compareRows(left, right),
    );
  }
  if (sort === "model") {
    return rows.toSorted(
      (left, right) =>
        left.current.providerName.localeCompare(right.current.providerName, "en") ||
        left.current.modelName.localeCompare(right.current.modelName, "en") ||
        compareRows(left, right),
    );
  }
  if (!lines || lines.length === 0) return sortedRows(rows);
  const tree = buildTeamChart(rows, lines);
  if (tree.linked === 0) return sortedRows(rows);
  const ordered: TeamMemberRow[] = [];
  const queue = [...tree.tops];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) continue;
    ordered.push(next.row);
    queue.push(...next.reports);
  }
  for (const node of tree.unplaced) ordered.push(node.row);
  return ordered;
}

export function placementOf(placements: ReadonlyMap<string, AgentPlacement>, agentId: string): AgentPlacement {
  return placements.get(agentId) ?? UNPLACED;
}

export function reportsUnder(placements: ReadonlyMap<string, AgentPlacement>, agentId: string): ReadonlySet<string> {
  const found = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, placement] of placements) {
      if (found.has(id) || id === agentId || placement.kind !== "under") continue;
      if (placement.managerId === agentId || found.has(placement.managerId)) {
        found.add(id);
        grew = true;
      }
    }
  }
  return found;
}

export function changedPlacements(
  base: ReadonlyMap<string, AgentPlacement>,
  draft: ReadonlyMap<string, AgentPlacement>,
  ids: readonly string[],
): AgentReportingChange[] {
  return ids.flatMap((agentId) => {
    const expected = placementOf(base, agentId);
    const next = placementOf(draft, agentId);
    return samePlacement(expected, next) ? [] : [{ agentId, expected, next }];
  });
}

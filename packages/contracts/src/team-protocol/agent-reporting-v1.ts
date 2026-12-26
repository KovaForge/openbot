import {
  AGENT_REPORTING_CHANGES_LIMIT,
  AGENT_REPORTING_LINES_LIMIT,
  type AgentReportingChanges,
  type AgentReportingLines,
  type AgentReportingResult,
  parseAgentReportingChanges,
  parseAgentReportingLines,
  parseAgentReportingResult,
} from "../ipc-agent-reporting";
import { isDynamicRecord } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  empty,
  fields,
  identifier,
  list,
  type OptionalRouteCodec,
  oneOf,
  variant,
} from "./admin-wire";

export const AGENT_REPORTING_CAPABILITY = "agent-reporting";
export const AGENT_REPORTING_ROUTES = {
  read: "/v1/agent-reporting",
  save: "/v1/agent-reporting/save",
} as const;

const exactKeys =
  (keys: readonly string[], decode: AdminDecoder): AdminDecoder =>
  (input) => {
    if (!isDynamicRecord(input) || Object.keys(input).some((key) => !keys.includes(key)))
      throw new Error("Invalid reporting request.");
    return decode(input);
  };

const uniqueAgents =
  (key: string, decode: AdminDecoder): AdminDecoder =>
  (input) => {
    const decoded = decode(input);
    const items = isDynamicRecord(decoded) && Array.isArray(decoded[key]) ? decoded[key] : [];
    const ids = items.map((item) => (isDynamicRecord(item) ? item.agentId : null));
    if (new Set(ids).size !== ids.length) throw new Error("Invalid reporting request.");
    return decoded;
  };

const placement = variant({
  top: exactKeys(["kind"], fields({ kind: oneOf("top") })),
  unplaced: exactKeys(["kind"], fields({ kind: oneOf("unplaced") })),
  under: exactKeys(
    ["kind", "managerId", "style"],
    fields({ kind: oneOf("under"), managerId: identifier }, { style: oneOf("dotted") }),
  ),
});
const line = exactKeys(["agentId", "placement"], fields({ agentId: identifier, placement }));
const change = exactKeys(
  ["agentId", "expected", "next"],
  fields({ agentId: identifier, expected: placement, next: placement }),
);

const lines = exactKeys(["lines"], uniqueAgents("lines", fields({ lines: list(line, AGENT_REPORTING_LINES_LIMIT) })));
const changes = exactKeys(
  ["changes"],
  uniqueAgents("changes", fields({ changes: list(change, AGENT_REPORTING_CHANGES_LIMIT) })),
);
const result = exactKeys(
  ["status", "lines"],
  uniqueAgents("lines", fields({ status: oneOf("saved", "conflict"), lines: list(line, AGENT_REPORTING_LINES_LIMIT) })),
);

export const AGENT_REPORTING_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [AGENT_REPORTING_ROUTES.read, adminRoute(empty, lines)],
  [AGENT_REPORTING_ROUTES.save, adminRoute(changes, result)],
]);

export function decodeAgentReportingLines(input: unknown): AgentReportingLines {
  return parseAgentReportingLines(input);
}

export function decodeAgentReportingResult(input: unknown): AgentReportingResult {
  return parseAgentReportingResult(input);
}

export function decodeAgentReportingChanges(input: unknown): AgentReportingChanges {
  return parseAgentReportingChanges(input);
}

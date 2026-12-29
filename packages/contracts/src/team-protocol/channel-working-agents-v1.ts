import { INPUT_LIMITS } from "../input-limits";
import { isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord, isValueArray } from "../runtime-values";
import { CHANNEL_THREADS_ROUTES } from "./channel-threads-v1";
import { CHANNEL_ROUTES } from "./channels-v1";
import { teamRoutePathname } from "./route-pathname";
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const CHANNEL_WORKING_AGENTS_CAPABILITY = "channel-working-agents-v1";

function workingAgentIds(value: unknown): TeamProtocolV2Json {
  if (!isValueArray(value) || value.length > INPUT_LIMITS.hostAgents)
    throw new Error("Invalid channel working agents.");
  const ids: string[] = [];
  for (const item of value) {
    if (!isIdentifier(item)) throw new Error("Invalid channel working agents.");
    ids.push(item);
  }
  return ids;
}

function withWorkingAgents(projected: TeamProtocolV2Json[], source: unknown): TeamProtocolV2Json[] {
  if (!isValueArray(source)) return projected;
  return projected.map((summary, index) => {
    const original = source[index];
    if (!isDynamicRecord(summary) || !isDynamicRecord(original) || original.workingAgentIds === undefined)
      return summary;
    return { ...summary, workingAgentIds: workingAgentIds(original.workingAgentIds) };
  });
}

export function withChannelWorkingAgents(
  path: string,
  projected: TeamProtocolV2Json,
  source: unknown,
): TeamProtocolV2Json {
  const pathname = teamRoutePathname(path);
  if (pathname === CHANNEL_ROUTES.list && Array.isArray(projected)) return withWorkingAgents(projected, source);
  if (pathname !== CHANNEL_THREADS_ROUTES.list || !isDynamicRecord(projected) || !isDynamicRecord(source))
    return projected;
  return Array.isArray(projected.threads)
    ? { ...projected, threads: withWorkingAgents(projected.threads, source.threads) }
    : projected;
}

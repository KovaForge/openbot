import {
  type AgentSummary,
  type ChannelDraft,
  type ChannelModelFamilyStatus,
  channelRequiresMixedModelFamilies,
  decodedModelId,
} from "@openbot/contracts/ipc";

export const AWAITING_MIXED_MODELS_TAG = "awaiting-mixed-models";
export const POST_FREE_RESET_REVIEW_TAG = "post-free-reset-review";
export const FREE_RESET_FAMILY_TAG_PREFIX = "free-reset-family:";
export const CORE_MODEL_FAMILIES: ReadonlySet<string> = new Set(["anthropic", "google", "openai"]);

export function freeResetFamilyTag(family: string): string {
  return `${FREE_RESET_FAMILY_TAG_PREFIX}${family.trim().toLowerCase()}`;
}

export function producedFreeResetFamily(tags: readonly string[]): string | null {
  const match = tags.find((tag) => tag.startsWith(FREE_RESET_FAMILY_TAG_PREFIX));
  if (!match) return null;
  const family = match.slice(FREE_RESET_FAMILY_TAG_PREFIX.length).trim().toLowerCase();
  return family.length > 0 ? family : null;
}

const ANTHROPIC_MODEL_PATTERN = /(?:^|[^a-z0-9])(?:claude|opus|sonnet|haiku)/u;
const GOOGLE_MODEL_PATTERN = /(?:^|[^a-z0-9])(?:gemini|neon|helium|hydrogen|carbon)/u;
const OPENAI_MODEL_PATTERN = /(?:^|[^a-z0-9])(?:gpt|astra|sol)(?:[^a-z]|$)|(?:^|[^a-z0-9])o[134](?:[^a-z0-9]|$)/u;

export function modelFamilyOf(provider: string, model: string): string {
  const normalizedProvider = provider.trim().toLowerCase();
  const normalizedModel = decodedModelId(model).trim().toLowerCase();
  if (ANTHROPIC_MODEL_PATTERN.test(normalizedModel)) return "anthropic";
  if (GOOGLE_MODEL_PATTERN.test(normalizedModel)) return "google";
  if (OPENAI_MODEL_PATTERN.test(normalizedModel)) return "openai";
  if (normalizedProvider === "claude" || normalizedProvider === "anthropic") return "anthropic";
  if (normalizedProvider === "google" || normalizedProvider === "gemini") return "google";
  if (normalizedProvider === "openai" || normalizedProvider === "codex") return "openai";
  if (normalizedProvider) return normalizedProvider;
  const slash = normalizedModel.indexOf("/");
  if (slash > 0) return normalizedModel.slice(0, slash);
  return "unknown";
}

export interface ChannelUsageLimitReader {
  quotaHold(agentId: string): { resetsAt: number | null } | null;
}

export interface ChannelModelFamilyMember {
  agentId: string;
  name: string;
  provider: string;
  model: string;
  family: string;
  available: boolean;
  resetsAt: string | null;
}

export interface ChannelModelFamilyAvailability {
  requireMixedModelFamilies: boolean;
  availableFamilies: string[];
  mixedAvailable: boolean;
  members: ChannelModelFamilyMember[];
}

export function channelModelFamilyAvailability<Agent extends Pick<AgentSummary, "id" | "name" | "provider" | "model">>(
  channel: Pick<ChannelDraft, "members" | "requireMixedModelFamilies">,
  agents: readonly Agent[],
  usageLimits: ChannelUsageLimitReader,
  options?: {
    freeResetActive?: boolean;
    observedQuotaHold?: (agent: Agent) => { resetsAt: number | null } | null;
    ready?: (agent: Agent) => boolean;
  },
): ChannelModelFamilyAvailability {
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const availableFamilySet = new Set<string>();
  const members: ChannelModelFamilyMember[] = [];
  for (const member of channel.members) {
    const agent = agentsById.get(member.agentId);
    if (!agent) continue;
    const family = modelFamilyOf(agent.provider, agent.model);
    const hold = usageLimits.quotaHold(agent.id) ?? options?.observedQuotaHold?.(agent) ?? null;
    const available = hold === null && (options?.ready?.(agent) ?? true);
    const resetsAt = hold && hold.resetsAt !== null ? new Date(hold.resetsAt * 1_000).toISOString() : null;
    if (available && CORE_MODEL_FAMILIES.has(family)) availableFamilySet.add(family);
    members.push({
      agentId: agent.id,
      name: agent.name,
      provider: agent.provider,
      model: agent.model,
      family,
      available,
      resetsAt,
    });
  }
  const availableFamilies = [...availableFamilySet].sort();
  return {
    requireMixedModelFamilies: !options?.freeResetActive && channelRequiresMixedModelFamilies(channel),
    availableFamilies,
    mixedAvailable: availableFamilies.length >= 2,
    members,
  };
}

export function channelModelFamilyStatus(
  availability: ChannelModelFamilyAvailability,
  nowMs: number = Date.now(),
): ChannelModelFamilyStatus {
  const availableSet = new Set(availability.availableFamilies);
  let nextResetMs: number | null = null;
  for (const member of availability.members) {
    if (member.available || !CORE_MODEL_FAMILIES.has(member.family) || availableSet.has(member.family)) continue;
    if (!member.resetsAt) continue;
    const parsed = Date.parse(member.resetsAt);
    if (!Number.isFinite(parsed) || parsed <= nowMs) continue;
    if (nextResetMs === null || parsed < nextResetMs) nextResetMs = parsed;
  }
  return {
    requireMixedModelFamilies: availability.requireMixedModelFamilies,
    availableFamilies: [...availability.availableFamilies],
    mixedAvailable: availability.mixedAvailable,
    nextResetAt: nextResetMs === null ? null : new Date(nextResetMs).toISOString(),
  };
}

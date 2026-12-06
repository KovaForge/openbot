import { isHostAgentTaskLimit } from "./ipc-agent-tasks";
import { integerInRange } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export const HOST_TURN_LIMIT_MAX = 128;
export type HostTurnLimit = number | "unlimited";
const AUTOMATIC_TURN_LIMIT_MAX = 1_024;

export function isHostTurnLimit(value: unknown): value is HostTurnLimit {
  return value === "unlimited" || integerInRange(value, 1, HOST_TURN_LIMIT_MAX);
}

/**
 * What the server does when an agent's channel task fails (KovaForge fork).
 * - "ask": stop and show Continue / Reassign / Cancel task.
 * - "continue": continue once by itself, then ask.
 * - "reassign": continue once, then reassign once, then ask.
 */
export const CHANNEL_TASK_RECOVERY_MODES = ["reassign", "continue", "ask"] as const;
export type ChannelTaskRecovery = (typeof CHANNEL_TASK_RECOVERY_MODES)[number];
export const DEFAULT_CHANNEL_TASK_RECOVERY: ChannelTaskRecovery = "reassign";

export function isChannelTaskRecovery(value: unknown): value is ChannelTaskRecovery {
  return CHANNEL_TASK_RECOVERY_MODES.some((mode) => mode === value);
}

export interface HostTurnLimits {
  turnLimit: HostTurnLimit | null;
  automaticTurnLimit: number | null;
  agentTaskLimit: number | null;
  defaultAgentTaskLimit: number;
  /** Missing on servers without the fork's failed-task recovery. */
  channelTaskRecovery?: ChannelTaskRecovery;
}

export interface HostTurnLimitsInput {
  turnLimit: HostTurnLimit | null;
  agentTaskLimit: number | null;
  /** Missing keeps the saved choice, so older clients do not reset it. */
  channelTaskRecovery?: ChannelTaskRecovery;
}

function optionalRecovery(value: unknown): { channelTaskRecovery?: ChannelTaskRecovery } {
  if (value === undefined) return {};
  if (!isChannelTaskRecovery(value)) throw new Error("Invalid turn limit.");
  return { channelTaskRecovery: value };
}

function nullableLimit<Limit>(value: unknown, valid: (value: unknown) => value is Limit): Limit | null {
  if (value !== null && !valid(value)) throw new Error("Invalid turn limit.");
  return value;
}

const isAutomaticTurnLimit = (value: unknown): value is number => integerInRange(value, 1, AUTOMATIC_TURN_LIMIT_MAX);

export function decodeHostTurnLimits(value: unknown): HostTurnLimits {
  if (!isDynamicRecord(value) || !isHostAgentTaskLimit(value.defaultAgentTaskLimit))
    throw new Error("Invalid turn limit.");
  return {
    turnLimit: nullableLimit(value.turnLimit, isHostTurnLimit),
    automaticTurnLimit: nullableLimit(value.automaticTurnLimit, isAutomaticTurnLimit),
    agentTaskLimit: nullableLimit(value.agentTaskLimit, isHostAgentTaskLimit),
    defaultAgentTaskLimit: value.defaultAgentTaskLimit,
    ...(isChannelTaskRecovery(value.channelTaskRecovery) ? { channelTaskRecovery: value.channelTaskRecovery } : {}),
  };
}

export function parseHostTurnLimitsInput(value: unknown): HostTurnLimitsInput {
  if (!isDynamicRecord(value)) throw new Error("Invalid turn limit.");
  return {
    turnLimit: nullableLimit(value.turnLimit, isHostTurnLimit),
    agentTaskLimit: nullableLimit(value.agentTaskLimit, isHostAgentTaskLimit),
    ...optionalRecovery(value.channelTaskRecovery),
  };
}

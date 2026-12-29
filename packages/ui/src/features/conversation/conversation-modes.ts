import type { ChannelModelFamilyStatus, FreeResetModeFamily, FreeResetModeStatus } from "@openbot/contracts/ipc";

export interface ConversationFreeResetMode {
  family: FreeResetModeFamily;
  until: string | null;
  restoring: boolean;
}

export interface ConversationMixedModels {
  availableFamilies: readonly string[];
  mixedAvailable: boolean;
  nextResetAt: string | null;
}

export interface ConversationModes {
  freeReset?: ConversationFreeResetMode | undefined;
  mixedModels?: ConversationMixedModels | undefined;
}

export interface ConversationModesInput {
  freeReset: FreeResetModeStatus | null | undefined;
  families?: ChannelModelFamilyStatus | null | undefined;
  agentId?: string | undefined;
}

export function conversationModes(input: ConversationModesInput): ConversationModes {
  const modes: ConversationModes = {};
  const status = input.freeReset;
  const excluded = input.agentId !== undefined && status?.settings.excludedAgentIds.includes(input.agentId) === true;
  if (status?.family && status.phase !== "idle" && !excluded) {
    modes.freeReset = { family: status.family, until: status.until, restoring: status.phase === "restoring" };
  }
  const overridden = status?.phase === "active" && status.settings.overrideMixedModelFamilies;
  const families = input.families;
  if (families?.requireMixedModelFamilies && !overridden) {
    modes.mixedModels = {
      availableFamilies: families.availableFamilies,
      mixedAvailable: families.mixedAvailable,
      nextResetAt: families.nextResetAt,
    };
  }
  return modes;
}

import {
  AGENT_TASK_LIMIT_DEFAULT,
  DEFAULT_CHANNEL_TASK_RECOVERY,
  type HostAdminDesktopApi,
  type HostTurnLimits,
  type HostTurnLimitsInput,
  parseHostTurnLimitsInput,
} from "@openbot/contracts/ipc";

export function createMockHostTurnLimits(
  changed: () => void,
): Pick<HostAdminDesktopApi, "getTurnLimits" | "setTurnLimits"> {
  let limits: HostTurnLimitsInput = {
    turnLimit: null,
    agentTaskLimit: null,
    channelTaskRecovery: DEFAULT_CHANNEL_TASK_RECOVERY,
  };
  const snapshot = (): HostTurnLimits => ({
    ...limits,
    automaticTurnLimit: 8,
    defaultAgentTaskLimit: AGENT_TASK_LIMIT_DEFAULT,
  });
  return {
    getTurnLimits: async () => snapshot(),
    setTurnLimits: async (input) => {
      const parsed = parseHostTurnLimitsInput(input);
      limits = { ...parsed, channelTaskRecovery: parsed.channelTaskRecovery ?? limits.channelTaskRecovery };
      changed();
      return snapshot();
    },
  };
}

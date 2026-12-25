import {
  DEFAULT_FREE_RESET_MODE_SETTINGS,
  type FreeResetModeSettings,
  type FreeResetModeStatus,
  type HostAdminDesktopApi,
  parseFreeResetModeSettings,
} from "@openbot/contracts/ipc";

export function createMockFreeResetMode(): Pick<
  HostAdminDesktopApi,
  "getFreeResetMode" | "setFreeResetMode" | "stopFreeResetMode"
> {
  let settings: FreeResetModeSettings = { ...DEFAULT_FREE_RESET_MODE_SETTINGS, excludedAgentIds: [] };
  const snapshot = (): FreeResetModeStatus => ({
    settings: { ...settings, excludedAgentIds: [...settings.excludedAgentIds] },
    active: false,
    phase: "idle",
    family: null,
    startedAt: null,
    until: null,
    damaged: false,
    agentCount: 0,
    problemCount: 0,
    note: null,
  });
  return {
    getFreeResetMode: async () => snapshot(),
    setFreeResetMode: async (input) => {
      settings = parseFreeResetModeSettings(input);
      return snapshot();
    },
    stopFreeResetMode: async () => snapshot(),
  };
}

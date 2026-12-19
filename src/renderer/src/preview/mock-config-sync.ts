import {
  type ConfigSyncSettings,
  type ConfigSyncStatus,
  DEFAULT_CONFIG_SYNC_SETTINGS,
  type HostAdminDesktopApi,
  parseConfigSyncSettings,
} from "@openbot/contracts/ipc";

export function createMockConfigSync(): Pick<HostAdminDesktopApi, "getConfigSync" | "setConfigSync" | "syncConfigNow"> {
  let settings: ConfigSyncSettings = DEFAULT_CONFIG_SYNC_SETTINGS;
  let lastSyncedAt: string | null = null;
  const snapshot = (): ConfigSyncStatus => ({
    settings,
    state: settings.enabled ? "idle" : "off",
    error: null,
    pending: false,
    lastSyncedAt,
    lastCommit: lastSyncedAt === null ? null : "0000000",
    fileCount: lastSyncedAt === null ? null : 12,
    installUrl: null,
  });
  return {
    getConfigSync: async () => snapshot(),
    setConfigSync: async (input) => {
      settings = parseConfigSyncSettings(input);
      return snapshot();
    },
    syncConfigNow: async () => {
      if (settings.enabled) lastSyncedAt = new Date().toISOString();
      return snapshot();
    },
  };
}

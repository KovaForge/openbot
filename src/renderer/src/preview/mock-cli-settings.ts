import { type CliSettingsAccess, type OpenBotDesktopApi, parseCliSettingsAccess } from "@openbot/contracts/ipc";

export function createMockCliSettings(): Pick<OpenBotDesktopApi["hostAdmin"], "getCliSettings" | "setCliSettings"> {
  let settings: CliSettingsAccess = { enabled: false };
  return {
    getCliSettings: async () => ({ ...settings }),
    setCliSettings: async (input) => {
      settings = parseCliSettingsAccess(input);
      return { ...settings };
    },
  };
}

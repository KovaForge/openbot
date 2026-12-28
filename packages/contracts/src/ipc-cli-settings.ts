import { isBoolean, isDynamicRecord } from "./runtime-values";

/** Whether `openbot-cli` may read and change server settings. Off until an owner or admin turns it on. */
export interface CliSettingsAccess {
  enabled: boolean;
}

export function parseCliSettingsAccess(value: unknown): CliSettingsAccess {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid command line setting.");
  return { enabled: value.enabled };
}

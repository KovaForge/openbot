import { isBoolean, isDynamicRecord } from "./runtime-values";

export interface CliSettingsAccess {
  enabled: boolean;
}

export function parseCliSettingsAccess(value: unknown): CliSettingsAccess {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid command line setting.");
  return { enabled: value.enabled };
}

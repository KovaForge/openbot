import { isBoolean, isDynamicRecord } from "./runtime-values";

export interface SideThreadsSetting {
  enabled: boolean;
}

export const DEFAULT_SIDE_THREADS: SideThreadsSetting = { enabled: true };

export function decodeSideThreadsSetting(value: unknown): SideThreadsSetting {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid side threads setting.");
  return { enabled: value.enabled };
}

export function sideThreadsOffByCapabilities(capabilities: readonly string[]): boolean {
  return (
    capabilities.includes("agent-thread-replies-v1") &&
    !capabilities.includes("agent-queue-task-v1") &&
    !capabilities.includes("agent-thread-branches-v1")
  );
}

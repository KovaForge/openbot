import { isBoolean, isDynamicRecord, isString } from "./runtime-values";

export const CONFIG_SYNC_STATES = ["off", "idle", "pending", "syncing", "error"] as const;
export type ConfigSyncState = (typeof CONFIG_SYNC_STATES)[number];

export const CONFIG_SYNC_ERRORS = [
  "invalid-target",
  "not-connected",
  "no-access",
  "not-private",
  "repository-changed",
  "conflict",
  "blocked-secret",
  "unreachable",
  "failed",
] as const;
export type ConfigSyncError = (typeof CONFIG_SYNC_ERRORS)[number];

export const CONFIG_SYNC_URL_MAX = 300;
export const CONFIG_SYNC_FOLDER_MAX = 200;
export const CONFIG_SYNC_BRANCH_MAX = 100;

export interface ConfigSyncSettings {
  enabled: boolean;
  repositoryUrl: string;
  folder: string;
  branch: string;
}

export interface ConfigSyncStatus {
  settings: ConfigSyncSettings;
  state: ConfigSyncState;
  error: ConfigSyncError | null;
  pending: boolean;
  lastSyncedAt: string | null;
  lastCommit: string | null;
  fileCount: number | null;
  installUrl: string | null;
}

export const DEFAULT_CONFIG_SYNC_SETTINGS: ConfigSyncSettings = {
  enabled: false,
  repositoryUrl: "",
  folder: "",
  branch: "",
};

export function isConfigSyncState(value: unknown): value is ConfigSyncState {
  return CONFIG_SYNC_STATES.some((state) => state === value);
}

export function isConfigSyncError(value: unknown): value is ConfigSyncError {
  return CONFIG_SYNC_ERRORS.some((error) => error === value);
}

function boundedText(value: unknown, maximum: number): string {
  if (!isString(value) || value.length > maximum) throw new Error("Invalid configuration sync setting.");
  return value;
}

function nullableText(value: unknown, maximum: number): string | null {
  return value === null ? null : boundedText(value, maximum);
}

export function parseConfigSyncSettings(value: unknown): ConfigSyncSettings {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Invalid configuration sync setting.");
  return {
    enabled: value.enabled,
    repositoryUrl: boundedText(value.repositoryUrl, CONFIG_SYNC_URL_MAX).trim(),
    folder: boundedText(value.folder, CONFIG_SYNC_FOLDER_MAX).trim(),
    branch: boundedText(value.branch ?? "", CONFIG_SYNC_BRANCH_MAX).trim(),
  };
}

export function decodeConfigSyncStatus(value: unknown): ConfigSyncStatus {
  if (
    !isDynamicRecord(value) ||
    !isConfigSyncState(value.state) ||
    !isBoolean(value.pending) ||
    (value.error !== null && !isConfigSyncError(value.error)) ||
    (value.fileCount !== null && !(typeof value.fileCount === "number" && Number.isSafeInteger(value.fileCount)))
  )
    throw new Error("Invalid configuration sync status.");
  return {
    settings: parseConfigSyncSettings(value.settings),
    state: value.state,
    error: value.error,
    pending: value.pending,
    lastSyncedAt: nullableText(value.lastSyncedAt, 64),
    lastCommit: nullableText(value.lastCommit, 64),
    fileCount: value.fileCount,
    installUrl: nullableText(value.installUrl, 512),
  };
}

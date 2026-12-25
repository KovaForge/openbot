import { isBoolean, isDynamicRecord, isString } from "./runtime-values";

export const FREE_RESET_MODE_FAMILIES = ["google", "anthropic", "openai"] as const;
export type FreeResetModeFamily = (typeof FREE_RESET_MODE_FAMILIES)[number];

export const FREE_RESET_MODE_PHASES = ["idle", "active", "restoring"] as const;
export type FreeResetModePhase = (typeof FREE_RESET_MODE_PHASES)[number];

export const FREE_RESET_MODE_NOTE_MAX = 500;

export interface FreeResetModeSettings {
  overrideMixedModelFamilies: boolean;
  autoScheduleCrossModelReview: boolean;
}

export interface FreeResetModeStatus {
  settings: FreeResetModeSettings;
  active: boolean;
  phase: FreeResetModePhase;
  family: FreeResetModeFamily | null;
  startedAt: string | null;
  until: string | null;
  damaged: boolean;
  agentCount: number;
  problemCount: number;
  note: string | null;
}

export const DEFAULT_FREE_RESET_MODE_SETTINGS: FreeResetModeSettings = {
  overrideMixedModelFamilies: true,
  autoScheduleCrossModelReview: true,
};

export function isFreeResetModeFamily(value: unknown): value is FreeResetModeFamily {
  return FREE_RESET_MODE_FAMILIES.some((family) => family === value);
}

export function isFreeResetModePhase(value: unknown): value is FreeResetModePhase {
  return FREE_RESET_MODE_PHASES.some((phase) => phase === value);
}

function nullableText(value: unknown, maximum: number): string | null {
  if (value === null) return null;
  if (!isString(value) || value.length > maximum) throw new Error("Invalid free-reset mode status.");
  return value;
}

function nonNegativeCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid free-reset mode status.");
  return value;
}

export function parseFreeResetModeSettings(value: unknown): FreeResetModeSettings {
  if (
    !isDynamicRecord(value) ||
    !isBoolean(value.overrideMixedModelFamilies) ||
    !isBoolean(value.autoScheduleCrossModelReview)
  ) {
    throw new Error("Invalid free-reset mode settings.");
  }
  return {
    overrideMixedModelFamilies: value.overrideMixedModelFamilies,
    autoScheduleCrossModelReview: value.autoScheduleCrossModelReview,
  };
}

export function decodeFreeResetModeStatus(value: unknown): FreeResetModeStatus {
  if (
    !isDynamicRecord(value) ||
    !isBoolean(value.active) ||
    !isFreeResetModePhase(value.phase) ||
    (value.family !== null && !isFreeResetModeFamily(value.family)) ||
    !isBoolean(value.damaged)
  ) {
    throw new Error("Invalid free-reset mode status.");
  }
  return {
    settings: parseFreeResetModeSettings(value.settings),
    active: value.active,
    phase: value.phase,
    family: value.family,
    startedAt: nullableText(value.startedAt, 64),
    until: nullableText(value.until, 64),
    damaged: value.damaged,
    agentCount: nonNegativeCount(value.agentCount),
    problemCount: nonNegativeCount(value.problemCount),
    note: nullableText(value.note, FREE_RESET_MODE_NOTE_MAX),
  };
}

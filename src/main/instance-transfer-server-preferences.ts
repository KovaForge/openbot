import {
  type AgentDefaults,
  type AgentMemoryLimitPreference,
  type AgentSkillLimitPreference,
  type AtomicCommitSettings,
  type BusyMessageModePreference,
  type ContextCompactionSize,
  decodeContextCompactionSizes,
  decodeMachineAlertSettings,
  type HostPersonality,
  type HostSharedInstructions,
  type HostTurnLimitsInput,
  isClaudeCompactWindowTokens,
  isPromptCacheTtl,
  isServerNotificationLevel,
  isSkillLearningMode,
  type MachineAlertSettings,
  type MediaApprovalCreditsSetting,
  type MemoryReviewPreference,
  type PromptCacheTtl,
  parseAtomicCommitSettings,
  parseHostTurnLimitsInput,
  parseMediaApprovalCreditsSetting,
  type ServerNotificationLevel,
  type SkillLearningPreference,
} from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import { type GoogleAppsState, parseGoogleAppsState } from "./google-apps-allowance";
import {
  parseAgentDefaults,
  parseAgentMemoryLimitPreference,
  parseAgentSkillLimitPreference,
  parseBusyMessageModePreference,
  parseMemoryReviewPreference,
} from "./ipc/app-inputs";
import { parseServerPersonality } from "./server-personality-preference-store";
import { parseServerSharedInstructions } from "./server-shared-instructions-preference-store";
import { parseServerTimezone } from "./server-timezone-preference-store";

interface Preference<T> {
  get(): T;
  set(value: T): Effect.Effect<unknown, unknown>;
}

export interface TransferServerPreferencePort {
  timezone: Preference<string | null>;
  personality: Preference<HostPersonality>;
  sharedInstructions: Preference<HostSharedInstructions>;
  atomicCommits: Preference<AtomicCommitSettings>;
  busyMessageMode: Preference<BusyMessageModePreference>;
  agentDefaults: Preference<AgentDefaults>;
  memoryLimit: Preference<AgentMemoryLimitPreference>;
  skillLimit: Preference<AgentSkillLimitPreference>;
  memoryReview: Preference<MemoryReviewPreference>;
  skillLearning: Preference<SkillLearningPreference>;
  promptCacheTtl: Preference<PromptCacheTtl>;
  ownerNotificationLevel: Preference<ServerNotificationLevel | null>;
  browsingMemory: Preference<{ enabled: boolean }>;
  claudeUserSetup: Preference<boolean>;
  cacheExpiryCompaction: Preference<boolean>;
  backgroundCompaction: Preference<boolean>;
  appStudio: Preference<boolean>;
  promptSuggestions: Preference<boolean>;
  sideThreads: Preference<boolean>;
  mediaApprovalCredits: Preference<MediaApprovalCreditsSetting>;
  claudeCompactWindow: Preference<number | null>;
  contextCompactionSizes: Preference<ContextCompactionSize[]>;
  machineAlerts: Preference<MachineAlertSettings>;
  modelVisibility: Preference<HiddenModels>;
  turnLimits: Preference<HostTurnLimitsInput>;
  googleAppsUsage: Preference<GoogleAppsState>;
}

type HiddenModels = { provider: string; hidden: string[] }[];

export type TransferServerPreferences = {
  [K in keyof TransferServerPreferencePort]?: ReturnType<TransferServerPreferencePort[K]["get"]>;
};

export const ServerPreferencesInFile = Schema.Record(Schema.String, Schema.Unknown);

function parseTimezone(value: unknown): string | null {
  return value === null ? null : parseServerTimezone(value);
}

function parseSkillLearning(value: unknown): SkillLearningPreference {
  if (!isDynamicRecord(value) || !isSkillLearningMode(value.mode)) throw new Error("Skill learning mode is required.");
  return { mode: value.mode };
}

function parsePromptCacheTtl(value: unknown): PromptCacheTtl {
  if (!isPromptCacheTtl(value)) throw new Error("Prompt cache time is required.");
  return value;
}

function parseNotificationLevel(value: unknown): ServerNotificationLevel | null {
  if (value !== null && !isServerNotificationLevel(value)) throw new Error("Notification level is required.");
  return value;
}

function parseBrowsingMemory(value: unknown): { enabled: boolean } {
  if (!isDynamicRecord(value) || !isBoolean(value.enabled)) throw new Error("Browsing memory is required.");
  return { enabled: value.enabled };
}

function parseBoolean(value: unknown): boolean {
  if (!isBoolean(value)) throw new Error("A switch value is required.");
  return value;
}

function parseCompactWindow(value: unknown): number | null {
  if (!isClaudeCompactWindowTokens(value)) throw new Error("Compact window size is required.");
  return value;
}

function parseContextCompactionSizes(value: unknown): ContextCompactionSize[] {
  return decodeContextCompactionSizes({ sizes: value }).sizes;
}

function parseMediaApprovalCredits(value: unknown): MediaApprovalCreditsSetting {
  const setting = parseMediaApprovalCreditsSetting(value);
  if (!setting) throw new Error("Media approval credits are required.");
  return setting;
}

function parseGoogleAppsUsage(value: unknown): GoogleAppsState {
  const state = parseGoogleAppsState(value);
  if (!state) throw new Error("Google app usage is required.");
  return state;
}

function parseMachineAlerts(value: unknown): MachineAlertSettings {
  return { ...decodeMachineAlertSettings(value), responsibleMemberId: null };
}

const PROVIDER_LIMIT = 64;
const isBoundedString = (value: unknown, maximum: number): value is string =>
  isString(value) && value.length <= maximum;
const MODEL_LIMIT = 2000;

function parseHiddenModels(value: unknown): HiddenModels {
  if (!Array.isArray(value) || value.length > PROVIDER_LIMIT) throw new Error("Model visibility is required.");
  return value.map((entry) => {
    if (
      !isDynamicRecord(entry) ||
      !isBoundedString(entry.provider, 128) ||
      !Array.isArray(entry.hidden) ||
      entry.hidden.length > MODEL_LIMIT ||
      !entry.hidden.every((id) => isBoundedString(id, 256))
    )
      throw new Error("Model visibility is required.");
    return { provider: entry.provider, hidden: entry.hidden };
  });
}

function savers(
  port: TransferServerPreferencePort,
): Record<
  keyof TransferServerPreferencePort,
  (value: unknown) => Effect.Effect<PreparedPreference, PreferenceValueRefused>
> {
  return {
    timezone: (value) => prepare(port.timezone, parseTimezone, value),
    personality: (value) => prepare(port.personality, parseServerPersonality, value),
    sharedInstructions: (value) => prepare(port.sharedInstructions, parseServerSharedInstructions, value),
    atomicCommits: (value) => prepare(port.atomicCommits, parseAtomicCommitSettings, value),
    busyMessageMode: (value) => prepare(port.busyMessageMode, parseBusyMessageModePreference, value),
    agentDefaults: (value) => prepare(port.agentDefaults, parseAgentDefaults, value),
    memoryLimit: (value) => prepare(port.memoryLimit, parseAgentMemoryLimitPreference, value),
    skillLimit: (value) => prepare(port.skillLimit, parseAgentSkillLimitPreference, value),
    memoryReview: (value) => prepare(port.memoryReview, parseMemoryReviewPreference, value),
    skillLearning: (value) => prepare(port.skillLearning, parseSkillLearning, value),
    promptCacheTtl: (value) => prepare(port.promptCacheTtl, parsePromptCacheTtl, value),
    ownerNotificationLevel: (value) => prepare(port.ownerNotificationLevel, parseNotificationLevel, value),
    browsingMemory: (value) => prepare(port.browsingMemory, parseBrowsingMemory, value),
    claudeUserSetup: (value) => prepare(port.claudeUserSetup, parseBoolean, value),
    cacheExpiryCompaction: (value) => prepare(port.cacheExpiryCompaction, parseBoolean, value),
    backgroundCompaction: (value) => prepare(port.backgroundCompaction, parseBoolean, value),
    appStudio: (value) => prepare(port.appStudio, parseBoolean, value),
    promptSuggestions: (value) => prepare(port.promptSuggestions, parseBoolean, value),
    sideThreads: (value) => prepare(port.sideThreads, parseBoolean, value),
    mediaApprovalCredits: (value) => prepare(port.mediaApprovalCredits, parseMediaApprovalCredits, value),
    claudeCompactWindow: (value) =>
      value === null
        ? Effect.succeed({ value, save: Effect.void })
        : prepare(port.claudeCompactWindow, parseCompactWindow, value),
    contextCompactionSizes: (value) => prepare(port.contextCompactionSizes, parseContextCompactionSizes, value),
    machineAlerts: (value) => prepare(port.machineAlerts, parseMachineAlerts, value),
    modelVisibility: (value) => prepare(port.modelVisibility, parseHiddenModels, value),
    turnLimits: (value) => prepare(port.turnLimits, parseHostTurnLimitsInput, value),
    googleAppsUsage: (value) => prepare(port.googleAppsUsage, parseGoogleAppsUsage, value),
  };
}

export function readServerPreferences(port: TransferServerPreferencePort, owner: boolean): TransferServerPreferences {
  return {
    timezone: port.timezone.get(),
    personality: port.personality.get(),
    sharedInstructions: port.sharedInstructions.get(),
    atomicCommits: port.atomicCommits.get(),
    busyMessageMode: port.busyMessageMode.get(),
    agentDefaults: port.agentDefaults.get(),
    memoryLimit: port.memoryLimit.get(),
    skillLimit: port.skillLimit.get(),
    memoryReview: port.memoryReview.get(),
    skillLearning: port.skillLearning.get(),
    promptCacheTtl: port.promptCacheTtl.get(),
    browsingMemory: port.browsingMemory.get(),
    claudeUserSetup: port.claudeUserSetup.get(),
    cacheExpiryCompaction: port.cacheExpiryCompaction.get(),
    backgroundCompaction: port.backgroundCompaction.get(),
    appStudio: port.appStudio.get(),
    promptSuggestions: port.promptSuggestions.get(),
    sideThreads: port.sideThreads.get(),
    mediaApprovalCredits: port.mediaApprovalCredits.get(),
    claudeCompactWindow: port.claudeCompactWindow.get(),
    contextCompactionSizes: port.contextCompactionSizes.get(),
    machineAlerts: { ...port.machineAlerts.get(), responsibleMemberId: null },
    modelVisibility: port.modelVisibility.get(),
    turnLimits: port.turnLimits.get(),
    googleAppsUsage: port.googleAppsUsage.get(),
    ...(owner ? { ownerNotificationLevel: port.ownerNotificationLevel.get() } : {}),
  };
}

export const applyServerPreferences = Effect.fn("InstanceTransfer.applyServerPreferences")(function* (
  port: TransferServerPreferencePort,
  preferences: typeof ServerPreferencesInFile.Type,
  owner: boolean,
  warnings: string[],
) {
  let skipped = 0;
  for (const [key, saveValue] of Object.entries(savers(port))) {
    if (!(key in preferences) || (key === "ownerNotificationLevel" && !owner)) continue;
    yield* saveValue(preferences[key]).pipe(
      Effect.flatMap((prepared) => prepared.save),
      Effect.catch(() =>
        Effect.sync(() => {
          skipped += 1;
        }),
      ),
    );
  }
  if (skipped > 0) warnings.push(sourceText("error.import.transferServerPreferencesSkipped", { count: skipped }));
});

export class PreferenceValueRefused extends Error {
  constructor(cause: unknown) {
    super("The preference value is not allowed.", { cause });
    this.name = "PreferenceValueRefused";
  }
}

export interface PreparedPreference {
  value: unknown;
  save: Effect.Effect<unknown, unknown>;
}

export function preparePreference(
  port: TransferServerPreferencePort,
  name: keyof TransferServerPreferencePort,
  value: unknown,
) {
  return savers(port)[name](value);
}

export function readServerPreference(port: TransferServerPreferencePort, name: keyof TransferServerPreferencePort) {
  return port[name].get();
}

function prepare<T>(preference: Preference<T>, parse: (value: unknown) => T, value: unknown) {
  return Effect.try({ try: () => parse(value), catch: (cause) => new PreferenceValueRefused(cause) }).pipe(
    Effect.map((parsed) => ({ value: parsed, save: Effect.suspend(() => preference.set(parsed)) })),
  );
}

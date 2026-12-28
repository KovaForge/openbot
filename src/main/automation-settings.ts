/**
 * The server settings that `openbot-cli setting` reads and changes. This is the allow-list: a setting
 * without a `write` cannot be changed, and a name that is not here does not exist.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  CHANNEL_TASK_RECOVERY_MODES,
  type Channel,
  type ChannelCommand,
  type ChannelTaskRecovery,
  CONTEXT_COMPACTION_SIZE_PROVIDERS,
  type ConfigSyncStatus,
  type FreeResetModeSettings,
  type FreeResetModeStatus,
  type HostTurnLimitsInput,
  isChannelTaskRecovery,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isBoolean, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { ChannelActor, ChannelService } from "../backend/channel-service";
import { runCauseEffect } from "../backend/effect-boundary";
import {
  PreferenceValueRefused,
  preparePreference,
  readServerPreference,
  type TransferServerPreferencePort,
} from "./instance-transfer-server-preferences";
import { HttpError } from "./team-api/http-error";

type PreferenceName = keyof TransferServerPreferencePort;

type PreferenceRule =
  | {
      allowed: string;
      /** The one key of the stored object, so that `set <name> steer` works. */
      field?: string;
      fromText?: (text: string) => string[];
    }
  | { readOnly: string; show?: (value: unknown) => unknown };

const SWITCH = "on | off";
const PROMPT_TEXT = "Read-only: this text goes into every agent's prompt.";
const SPENDING = "Read-only: a spending or credit limit is changed only in the app.";

const characters = (value: unknown): number => (isString(value) ? value.length : 0);

// `Record` over every preference: a new one does not compile until it says whether the CLI may change it.
const PREFERENCE_RULES: Record<PreferenceName, PreferenceRule> = {
  atomicCommits: {
    allowed: "GitHub owner names, separated by commas; an empty value removes all",
    field: "owners",
    fromText: (text) => text.split(/[\s,]+/u).filter(Boolean),
  },
  timezone: { allowed: "an IANA time zone such as Australia/Perth, or null for the computer's zone" },
  busyMessageMode: { allowed: "queue | steer", field: "mode" },
  memoryLimit: { allowed: "a memory limit that the app offers", field: "limit" },
  skillLimit: { allowed: "a skill limit that the app offers", field: "limit" },
  memoryReview: { allowed: "0 | 10 | 20 | 40", field: "interval" },
  skillLearning: { allowed: "automatic | ask | off", field: "mode" },
  promptCacheTtl: { allowed: "5m | 1h" },
  ownerNotificationLevel: { allowed: "a notification level that the app offers, or null" },
  cacheExpiryCompaction: { allowed: SWITCH },
  backgroundCompaction: { allowed: SWITCH },
  promptSuggestions: { allowed: SWITCH },
  contextCompactionSizes: {
    allowed: `a JSON list of {provider, tokens} objects; providers: ${CONTEXT_COMPACTION_SIZE_PROVIDERS.join(", ")}`,
  },
  modelVisibility: {
    readOnly: "Read-only: model IDs are free text, so only counts are shown. Hide models in the app.",
    show: (value) => {
      const providers: unknown[] = Array.isArray(value) ? value : [];
      const hidden = providers.map((entry) =>
        isDynamicRecord(entry) && Array.isArray(entry.hidden) ? entry.hidden.length : 0,
      );
      return { providers: providers.length, hiddenModels: hidden.reduce((total, count) => total + count, 0) };
    },
  },
  turnLimits: { allowed: 'JSON such as {"turnLimit":4,"agentTaskLimit":null}' },
  personality: { readOnly: PROMPT_TEXT },
  sharedInstructions: {
    readOnly: `${PROMPT_TEXT} Only its size is shown.`,
    show: (value) =>
      isDynamicRecord(value)
        ? {
            enabled: value.enabled,
            aboutUserCharacters: characters(value.aboutUser),
            rulesCharacters: characters(value.rules),
          }
        : null,
  },
  agentDefaults: { readOnly: "Read-only: it holds the Local scripts default and other agent permissions." },
  claudeUserSetup: { readOnly: "Read-only: it loads hooks, MCP servers and permissions of the computer's user." },
  browsingMemory: { readOnly: "Read-only: it records what agents browse." },
  appStudio: { readOnly: "Read-only: it opens a feature to all members of the server." },
  mediaApprovalCredits: { readOnly: SPENDING },
  googleAppsUsage: {
    readOnly: SPENDING,
    show: (value) => (isDynamicRecord(value) ? { limitCredits: value.limitCredits } : null),
  },
  machineAlerts: {
    readOnly: "Read-only: saving it would remove the member who is responsible for alerts.",
    show: (value) => (isDynamicRecord(value) ? { ...value, responsibleMemberId: undefined } : null),
  },
  claudeCompactWindow: { readOnly: "Read-only: change the claude entry of contextCompactionSizes." },
};

function isPreferenceName(name: string): name is PreferenceName {
  return Object.hasOwn(PREFERENCE_RULES, name);
}

export interface AutomationSettingsSources {
  preferences: TransferServerPreferencePort;
  freeReset: {
    status(): FreeResetModeStatus;
    update(settings: FreeResetModeSettings): Effect.Effect<FreeResetModeStatus, { readonly cause: unknown }>;
  };
  agents(): readonly { id: string; name: string }[];
  turnLimits: {
    get(): HostTurnLimitsInput;
    channelTaskRecovery(): ChannelTaskRecovery;
    set(input: HostTurnLimitsInput): Effect.Effect<unknown, { readonly cause: unknown }>;
  };
  channels(): readonly { id: string; name: string; requireMixedModelFamilies: boolean }[];
  setMixedModelFamilies(channelId: string, required: boolean): Promise<void>;
  backup: { status(): ConfigSyncStatus; syncNow(): Promise<ConfigSyncStatus> };
}

export interface AutomationSetting {
  name: string;
  value: unknown;
  allowed: string;
  writable: boolean;
  note?: string;
}

interface Entry {
  name: string;
  allowed: string;
  note?: string;
  read(): unknown;
  /** Checks the text without saving anything. */
  prepare?: (text: string) => Promise<Prepared>;
}

interface Prepared {
  to: unknown;
  apply(): Promise<void>;
}

/** The save command of a channel with only "Require mixed model families" changed. */
export function mixedModelFamiliesCommand(
  channel: Channel,
  requireMixedModelFamilies: boolean,
  operationId: string = randomUUID(),
) {
  const { id, name, title, instructions, members, leadAgentId, isolated, browser, icon } = channel;
  return {
    type: "save",
    operationId,
    channelId: id,
    update: true,
    draft: {
      name,
      title,
      instructions,
      members,
      leadAgentId,
      requireMixedModelFamilies,
      ...(isolated === undefined ? {} : { isolated }),
      ...(browser === undefined ? {} : { browser }),
      ...(icon === undefined ? {} : { icon }),
    },
  } satisfies ChannelCommand;
}

/** Changes only the flag, built from the channel as it is when its turn comes. */
export function setMixedModelFamilies(
  channels: ChannelService,
  channelId: string,
  required: boolean,
  actor: ChannelActor,
) {
  const command = mixedModelFamiliesCommand(channels.store.get(channelId), required);
  // Built again inside the channel lock, so an edit that ran first is kept.
  const latest = () => mixedModelFamiliesCommand(channels.store.get(channelId), required, command.operationId);
  return channels.command(command, actor, latest);
}

export interface SettingChange {
  setting: string;
  from: unknown;
  to: unknown;
}

export class AutomationSettings {
  readonly #sources: AutomationSettingsSources;
  #last: Promise<unknown> = Promise.resolve();

  constructor(sources: AutomationSettingsSources) {
    this.#sources = sources;
  }

  list(): AutomationSetting[] {
    return this.#entries().map(shown);
  }

  get(name: string): AutomationSetting {
    return shown(this.#entry(name));
  }

  /**
   * Saves a value. The audit entry is saved first, so no change happens without one. Changes run one at a
   * time, and `allowed` throws when the switch went off while the request waited.
   */
  set(
    name: string,
    text: string,
    record: (change: SettingChange) => Promise<void>,
    allowed: () => void,
  ): Promise<{ name: string; previous: unknown; value: unknown }> {
    return this.#inTurn(async () => {
      const entry = this.#entry(name);
      if (!entry.prepare) throw new HttpError(403, `${entry.name} cannot be changed here. ${entry.note ?? ""}`.trim());
      allowed();
      const { to, apply } = await entry.prepare(text);
      const previous = entry.read();
      if (isDeepStrictEqual(previous, to)) return { name: entry.name, previous, value: previous };
      await record({ setting: entry.name, from: previous, to });
      try {
        allowed();
        await apply();
      } catch (error) {
        // The first entry says what was asked. This one says what the setting holds now.
        await record({ setting: entry.name, from: to, to: this.#entry(entry.name).read() });
        throw error;
      }
      return { name: entry.name, previous, value: this.#entry(entry.name).read() };
    });
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#last.then(work);
    this.#last = result.catch(() => undefined);
    return result;
  }

  backupStatus() {
    return backupSummary(this.#sources.backup.status());
  }

  backUpNow(record: () => Promise<void>, allowed: () => void) {
    return this.#inTurn(async () => {
      allowed();
      if (!this.#sources.backup.status().settings.enabled)
        throw new HttpError(409, "The configuration backup is off. Turn it on in the app.");
      await record();
      allowed();
      return backupSummary(await this.#sources.backup.syncNow());
    });
  }

  #entry(reference: string): Entry {
    const entries = this.#entries();
    const exact = entries.find((entry) => entry.name === reference);
    if (exact) return exact;
    const channel = this.#channelByName(reference);
    const found = channel && entries.find((entry) => entry.name === `mixedModels:${channel}`);
    if (found) return found;
    throw new HttpError(404, `No setting "${reference}". Run "openbot-cli setting list".`);
  }

  #channelByName(reference: string): string | null {
    const prefix = "mixedModels:";
    if (!reference.startsWith(prefix)) return null;
    const wanted = reference.slice(prefix.length).trim().toLocaleLowerCase();
    const matches = this.#sources.channels().filter((channel) => channel.name.trim().toLocaleLowerCase() === wanted);
    return matches.length === 1 ? (matches[0]?.id ?? null) : null;
  }

  #entries(): Entry[] {
    const { preferences } = this.#sources;
    const names = Object.keys(PREFERENCE_RULES).filter(isPreferenceName);
    return [...names.map((name) => preferenceEntry(preferences, name, PREFERENCE_RULES[name])), ...this.#forkEntries()];
  }

  #forkEntries(): Entry[] {
    const { freeReset, turnLimits, channels, backup } = this.#sources;
    const freeResetSettings = () => freeReset.status().settings;
    const saveFreeReset = async (change: Partial<FreeResetModeSettings>) => {
      await runCauseEffect(freeReset.update({ ...freeResetSettings(), ...change }));
    };
    const prepared = <T>(to: T, apply: (value: T) => Promise<unknown>): Prepared => ({
      to,
      apply: async () => {
        await apply(to);
      },
    });
    const freeResetSwitch = (key: "overrideMixedModelFamilies" | "autoScheduleCrossModelReview"): Entry => ({
      name: `freeResetMode.${key}`,
      allowed: SWITCH,
      read: () => freeResetSettings()[key],
      prepare: async (text) =>
        prepared(switchValue(`freeResetMode.${key}`, text), (value) => saveFreeReset({ [key]: value })),
    });
    return [
      {
        name: "freeResetMode",
        allowed: "status only",
        note: "Read-only: change its options below.",
        read: () => {
          const { settings: _settings, ...status } = freeReset.status();
          return status;
        },
      },
      freeResetSwitch("overrideMixedModelFamilies"),
      freeResetSwitch("autoScheduleCrossModelReview"),
      {
        name: "freeResetMode.excludedAgentIds",
        allowed: "agent IDs or names, separated by commas; an empty value removes all",
        read: () => freeResetSettings().excludedAgentIds,
        prepare: async (text) =>
          prepared(this.#agentIds(text), (excludedAgentIds) => saveFreeReset({ excludedAgentIds })),
      },
      {
        name: "channelTaskRecovery",
        allowed: CHANNEL_TASK_RECOVERY_MODES.join(" | "),
        read: () => turnLimits.channelTaskRecovery(),
        prepare: async (text) => {
          const mode = parsed(text);
          if (!isChannelTaskRecovery(mode))
            throw refused("channelTaskRecovery", CHANNEL_TASK_RECOVERY_MODES.join(" | "));
          return prepared(mode, (channelTaskRecovery) =>
            runCauseEffect(turnLimits.set({ ...turnLimits.get(), channelTaskRecovery })),
          );
        },
      },
      {
        name: "configBackup",
        allowed: 'status only; "openbot-cli setting backup-now" runs it',
        note: "Read-only: the target repository is changed only in the app.",
        read: () => backupSummary(backup.status()),
      },
      ...channels().map(
        (channel): Entry => ({
          name: `mixedModels:${channel.id}`,
          allowed: SWITCH,
          note: `Require mixed model families in ${channel.name}`,
          read: () => channels().find((candidate) => candidate.id === channel.id)?.requireMixedModelFamilies,
          prepare: async (text) =>
            prepared(switchValue(`mixedModels:${channel.id}`, text), (required) =>
              this.#sources.setMixedModelFamilies(channel.id, required),
            ),
        }),
      ),
    ];
  }

  #agentIds(text: string): string[] {
    const value = parsed(text);
    const references = Array.isArray(value) ? value : isString(value) ? value.split(",") : [value];
    const agents = this.#sources.agents();
    return references.flatMap((reference) => {
      if (!isString(reference)) throw refused("freeResetMode.excludedAgentIds", "agent IDs or names");
      const wanted = reference.trim();
      if (!wanted) return [];
      const matches = agents.filter(
        (agent) => agent.id === wanted || agent.name.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase(),
      );
      if (matches.length !== 1 || !matches[0]) throw new HttpError(400, `No single agent "${wanted}".`);
      return [matches[0].id];
    });
  }
}

function shown({ name, read, allowed, prepare, note }: Entry): AutomationSetting {
  return { name, value: read(), allowed, writable: prepare !== undefined, ...(note ? { note } : {}) };
}

function preferenceEntry(port: TransferServerPreferencePort, name: PreferenceName, rule: PreferenceRule): Entry {
  const current = () => readServerPreference(port, name);
  if ("readOnly" in rule)
    return {
      name,
      allowed: "read-only",
      note: rule.readOnly,
      read: () => (rule.show ? rule.show(current()) : current()),
    };
  return {
    name,
    allowed: rule.allowed,
    read: current,
    prepare: async (text) => {
      const value = preferenceValue(name, rule, text);
      try {
        const prepare = preparePreference(port, name, value);
        const prepared = await runCauseEffect(prepare.pipe(Effect.mapError((cause) => ({ cause }))));
        return {
          to: prepared.value,
          apply: () =>
            runCauseEffect(
              prepared.save.pipe(
                Effect.asVoid,
                Effect.mapError((cause) => ({ cause })),
              ),
            ),
        };
      } catch (error) {
        if (error instanceof PreferenceValueRefused) throw refused(name, rule.allowed);
        throw error;
      }
    },
  };
}

function preferenceValue(
  name: PreferenceName,
  rule: Exclude<PreferenceRule, { readOnly: string }>,
  text: string,
): Parsed {
  let value = parsed(text);
  if (rule.allowed === SWITCH) return switchValue(name, text);
  if (rule.fromText && isString(value)) value = rule.fromText(value);
  if (name === "contextCompactionSizes") requireKnownProviders(value, rule.allowed);
  // The parser also takes channelTaskRecovery, which has its own setting and audit entry.
  if (name === "turnLimits") requireTurnLimitKeys(value, rule.allowed);
  if (rule.field === undefined) return value;
  return isDynamicRecord(value) && rule.field in value ? value : ({ [rule.field]: value } satisfies DynamicRecord);
}

function requireTurnLimitKeys(value: unknown, allowed: string): void {
  if (!isDynamicRecord(value) || Object.keys(value).some((key) => key !== "turnLimit" && key !== "agentTaskLimit"))
    throw refused("turnLimits", allowed);
}

// The parser drops an unknown provider without a word, so the change would look saved.
function requireKnownProviders(value: unknown, allowed: string): void {
  const known = (item: unknown) =>
    isDynamicRecord(item) && CONTEXT_COMPACTION_SIZE_PROVIDERS.some((provider) => provider === item.provider);
  if (!Array.isArray(value) || !value.every(known)) throw refused("contextCompactionSizes", allowed);
}

/** What `set` sends: JSON, or else the text itself. */
type Parsed = string | number | boolean | null | object;

function parsed(text: string): Parsed {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function switchValue(name: string, text: string): boolean {
  const value = parsed(text);
  if (value === "on") return true;
  if (value === "off") return false;
  if (isBoolean(value)) return value;
  throw refused(name, SWITCH);
}

function refused(name: string, allowed: string): HttpError {
  return new HttpError(400, `That value is not allowed for ${name}. Allowed: ${allowed}.`);
}

// The repository address is left out: the CLI neither changes nor needs the backup target.
function backupSummary({ settings, state, error, pending, lastSyncedAt, lastCommit, fileCount }: ConfigSyncStatus) {
  return { enabled: settings.enabled, state, error, pending, lastSyncedAt, lastCommit, fileCount };
}

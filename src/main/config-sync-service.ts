import {
  type ConfigSyncError,
  type ConfigSyncSettings,
  type ConfigSyncState,
  type ConfigSyncStatus,
  DEFAULT_CONFIG_SYNC_SETTINGS,
  isConfigSyncError,
  parseConfigSyncSettings,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { ConfigSyncFailure, type ConfigSyncGitHub } from "./config-sync-github";
import { buildConfigSnapshot, type ConfigSnapshotSource } from "./config-sync-snapshot";
import { type ConfigSyncTarget, parseConfigSyncTarget } from "./config-sync-target";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

const logger = createOpenBotLogger("config-sync");

export const CONFIG_SYNC_CHECK_MS = 60_000;
export const CONFIG_SYNC_SETTLE_MS = 2 * 60_000;
export const CONFIG_SYNC_MAX_WAIT_MS = 15 * 60_000;
export const CONFIG_SYNC_MIN_GAP_MS = 10 * 60_000;
export const CONFIG_SYNC_RETRY_MS = 15 * 60_000;
export const CONFIG_SYNC_FAILURE_NOTICE_MS = 24 * 60 * 60_000;
export const CONFIG_SYNC_FAILURE_REPEAT_MS = 24 * 60 * 60_000;

export type ConfigSyncNotice =
  | { kind: "failed"; error: ConfigSyncError; failingSince: string; notifiedAt: string }
  | { kind: "recovered"; recoveredAt: string };

interface ConfigSyncSaved extends ConfigSyncSettings {
  repositoryId: number | null;
  lastHash: string | null;
  lastSyncedAt: string | null;
  lastCommit: string | null;
  fileCount: number | null;
  failingSince: string | null;
  lastFailureNotifiedAt: string | null;
  failureNotified: boolean;
}

const DEFAULT_SAVED: ConfigSyncSaved = {
  ...DEFAULT_CONFIG_SYNC_SETTINGS,
  repositoryId: null,
  lastHash: null,
  lastSyncedAt: null,
  lastCommit: null,
  fileCount: null,
  failingSince: null,
  lastFailureNotifiedAt: null,
  failureNotified: false,
};

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length < 200 ? value : null;
}

function nullableTimestamp(value: unknown): string | null {
  const text = nullableText(value);
  return text !== null && Number.isFinite(Date.parse(text)) ? text : null;
}

function decodeSaved(parsed: unknown): ConfigSyncSaved | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  let settings: ConfigSyncSettings;
  try {
    settings = parseConfigSyncSettings(parsed);
  } catch {
    return null;
  }
  const id = parsed.repositoryId;
  const count = parsed.fileCount;
  return {
    ...settings,
    repositoryId: typeof id === "number" && Number.isSafeInteger(id) ? id : null,
    lastHash: nullableText(parsed.lastHash),
    lastSyncedAt: nullableText(parsed.lastSyncedAt),
    lastCommit: nullableText(parsed.lastCommit),
    fileCount: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null,
    failingSince: nullableTimestamp(parsed.failingSince),
    lastFailureNotifiedAt: nullableTimestamp(parsed.lastFailureNotifiedAt),
    failureNotified: parsed.failureNotified === true,
  };
}

function sameTarget(left: ConfigSyncTarget | null, right: ConfigSyncTarget | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.fullName.toLowerCase() === right.fullName.toLowerCase() &&
    left.folder === right.folder &&
    left.branch === right.branch
  );
}

export interface ConfigSyncServiceOptions {
  path: string;
  source: ConfigSnapshotSource;
  github: ConfigSyncGitHub;
  installUrl: () => string | null;
  onNotice?: (notice: ConfigSyncNotice) => void;
  now?: () => number;
  checkIntervalMs?: number;
}

export class ConfigSyncService {
  readonly #store: PreferenceStore<ConfigSyncSaved>;
  readonly #source: ConfigSnapshotSource;
  readonly #github: ConfigSyncGitHub;
  readonly #installUrl: () => string | null;
  readonly #onNotice: ((notice: ConfigSyncNotice) => void) | undefined;
  readonly #now: () => number;
  readonly #checkIntervalMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #disposed = false;
  #running: Promise<void> | null = null;
  #runningGeneration = 0;
  #generation = 0;
  #error: ConfigSyncError | null = null;
  #syncing = false;
  #pendingHash: string | null = null;
  #pendingSince = 0;
  #firstPendingSince = 0;
  #lastAttemptAt = 0;
  #failedHash: string | null = null;
  #failedAt = 0;

  constructor(options: ConfigSyncServiceOptions) {
    this.#store = new PreferenceStore<ConfigSyncSaved>({
      path: options.path,
      defaultValue: DEFAULT_SAVED,
      decode: decodeSaved,
    });
    this.#source = options.source;
    this.#github = options.github;
    this.#installUrl = options.installUrl;
    this.#onNotice = options.onNotice;
    this.#now = options.now ?? Date.now;
    this.#checkIntervalMs = options.checkIntervalMs ?? CONFIG_SYNC_CHECK_MS;
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  start(): void {
    if (this.#disposed || this.#timer) return;
    this.#timer = setInterval(() => void this.#evaluate(false), this.#checkIntervalMs);
    this.#timer.unref?.();
    if (this.#store.get().enabled) void this.#evaluate(false);
  }

  dispose(): void {
    this.#disposed = true;
    this.#generation += 1;
    this.#syncing = false;
    this.#pendingHash = null;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  status(): ConfigSyncStatus {
    const saved = this.#store.get();
    const {
      repositoryId: _id,
      lastHash: _hash,
      lastSyncedAt,
      lastCommit,
      fileCount,
      failingSince: _failingSince,
      lastFailureNotifiedAt: _lastFailureNotifiedAt,
      failureNotified: _failureNotified,
      ...settings
    } = saved;
    let state: ConfigSyncState = "idle";
    if (!saved.enabled) state = "off";
    else if (this.#syncing) state = "syncing";
    else if (this.#error) state = "error";
    else if (this.#pendingHash !== null) state = "pending";
    return {
      settings,
      state,
      error: this.#error,
      pending: this.#pendingHash !== null,
      lastSyncedAt,
      lastCommit: lastCommit?.slice(0, 12) ?? null,
      fileCount,
      installUrl: this.#installUrl(),
    };
  }

  readonly update = Effect.fn("ConfigSync.update")((input: ConfigSyncSettings) =>
    Effect.gen({ self: this }, function* () {
      if (this.#disposed) return this.status();
      const settings = parseConfigSyncSettings(input);
      const target = parseConfigSyncTarget(settings);
      if (settings.enabled && !target)
        return yield* Effect.fail({ cause: new Error(sourceText("error.host.configSyncTarget")) });
      this.#generation += 1;
      this.#error = null;
      this.#pendingHash = null;
      this.#failedHash = null;
      this.#syncing = false;
      yield* this.#store.update((current) => {
        if (this.#disposed) return current;
        const retargeted = !sameTarget(parseConfigSyncTarget(current), target);
        return {
          ...current,
          ...settings,
          failingSince: null,
          lastFailureNotifiedAt: null,
          failureNotified: false,
          ...(retargeted
            ? { repositoryId: null, lastHash: null, lastSyncedAt: null, lastCommit: null, fileCount: null }
            : {}),
        };
      });
      if (!this.#disposed && settings.enabled) void this.#evaluate(false);
      return this.status();
    }),
  );

  readonly syncNow = Effect.fn("ConfigSync.syncNow")(() =>
    Effect.promise(async () => {
      if (this.#disposed) return this.status();
      await this.#evaluate(true);
      return this.status();
    }),
  );

  #evaluate(manual: boolean): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    const generation = this.#generation;
    const previous = this.#running;
    if (previous && !manual && this.#runningGeneration === generation) return previous;
    const run = (async () => {
      if (previous) await previous;
      if (this.#disposed || generation !== this.#generation) return;
      await this.#run(manual, generation);
    })();
    this.#running = run;
    this.#runningGeneration = generation;
    void run.finally(() => {
      if (this.#running === run) this.#running = null;
    });
    return run;
  }

  async #run(manual: boolean, generation: number): Promise<void> {
    const current = () => !this.#disposed && generation === this.#generation;
    if (!current()) return;
    const saved = this.#store.get();
    if (!saved.enabled) return;
    const target = parseConfigSyncTarget(saved);
    if (!target) {
      this.#error = "invalid-target";
      await this.#recordFailure("invalid-target", this.#now(), current);
      return;
    }
    try {
      const snapshot = await buildConfigSnapshot(this.#source);
      if (!current()) return;
      const now = this.#now();
      if (snapshot.blocked.length > 0) {
        logger.warn("A settings file looks like it holds a secret, so nothing was uploaded.", {
          files: snapshot.blocked,
        });
        this.#error = "blocked-secret";
        this.#pendingHash = null;
        await this.#recordFailure("blocked-secret", now, current);
        return;
      }
      if (!manual && snapshot.hash === saved.lastHash) {
        this.#pendingHash = null;
        this.#error = null;
        await this.#recordRecovery(now, current);
        return;
      }
      if (this.#pendingHash !== snapshot.hash) {
        if (this.#pendingHash === null) this.#firstPendingSince = now;
        this.#pendingHash = snapshot.hash;
        this.#pendingSince = now;
      }
      if (!manual) {
        if (this.#failedHash === snapshot.hash && now - this.#failedAt < CONFIG_SYNC_RETRY_MS) {
          if (this.#error !== null && this.#error !== "blocked-secret")
            await this.#recordFailure(this.#error, now, current);
          return;
        }
        const settled =
          now - this.#pendingSince >= CONFIG_SYNC_SETTLE_MS || now - this.#firstPendingSince >= CONFIG_SYNC_MAX_WAIT_MS;
        if (!settled || now - this.#lastAttemptAt < CONFIG_SYNC_MIN_GAP_MS) {
          if (this.#error !== null && this.#error !== "blocked-secret")
            await this.#recordFailure(this.#error, now, current);
          return;
        }
      }
      this.#syncing = true;
      this.#lastAttemptAt = now;
      try {
        const pushed = await this.#github.push(target, saved.repositoryId, snapshot, {
          current,
          pin: async (repositoryId) => {
            if (!current()) return;
            await Effect.runPromise(
              this.#store.update((state) => {
                if (!current() || !sameTarget(parseConfigSyncTarget(state), target)) return state;
                return { ...state, repositoryId };
              }),
            );
          },
        });
        if (!pushed || !current()) return;
        const completedAt = this.#now();
        const syncedAt = new Date(completedAt).toISOString();
        let applied = false;
        let wasNotified = false;
        await Effect.runPromise(
          this.#store.update((state) => {
            if (!current() || !sameTarget(parseConfigSyncTarget(state), target)) return state;
            applied = true;
            wasNotified = state.failureNotified;
            return {
              ...state,
              repositoryId: pushed.repositoryId,
              lastHash: snapshot.hash,
              lastSyncedAt: syncedAt,
              lastCommit: pushed.commit ?? state.lastCommit,
              fileCount: pushed.fileCount,
              failingSince: null,
              lastFailureNotifiedAt: null,
              failureNotified: false,
            };
          }),
        );
        if (!applied || !current()) return;
        this.#error = null;
        this.#pendingHash = null;
        this.#failedHash = null;
        if (wasNotified) this.#emitNotice({ kind: "recovered", recoveredAt: syncedAt });
        logger.info(pushed.commit ? "Settings were committed." : "Settings were already up to date.");
      } finally {
        if (current()) this.#syncing = false;
      }
    } catch (error) {
      if (!current()) return;
      const code = error instanceof ConfigSyncFailure && isConfigSyncError(error.code) ? error.code : "failed";
      const failedAt = this.#now();
      this.#error = code;
      this.#failedAt = failedAt;
      this.#failedHash = this.#pendingHash;
      logger.warn("The settings upload did not finish.", { code });
      await this.#recordFailure(code, failedAt, current);
    }
  }

  async #recordFailure(code: ConfigSyncError, now: number, current: () => boolean): Promise<void> {
    if (!current()) return;
    let notice: ConfigSyncNotice | null = null;
    await Effect.runPromise(
      this.#store.update((state) => {
        if (!current() || !state.enabled) return state;
        const nowIso = new Date(now).toISOString();
        const failingSince = state.failingSince ?? nowIso;
        const failedMs = now - Date.parse(failingSince);
        const sinceLastNotice =
          state.lastFailureNotifiedAt === null
            ? Number.POSITIVE_INFINITY
            : now - Date.parse(state.lastFailureNotifiedAt);
        const shouldNotify =
          failedMs >= CONFIG_SYNC_FAILURE_NOTICE_MS && sinceLastNotice >= CONFIG_SYNC_FAILURE_REPEAT_MS;
        if (!shouldNotify && state.failingSince !== null) return state;
        if (shouldNotify) {
          notice = { kind: "failed", error: code, failingSince, notifiedAt: nowIso };
          return { ...state, failingSince, lastFailureNotifiedAt: nowIso, failureNotified: true };
        }
        return { ...state, failingSince };
      }),
    );
    if (notice && current()) this.#emitNotice(notice);
  }

  async #recordRecovery(now: number, current: () => boolean): Promise<void> {
    if (!current()) return;
    let wasNotified = false;
    let changed = false;
    const recoveredAt = new Date(now).toISOString();
    await Effect.runPromise(
      this.#store.update((state) => {
        if (!current()) return state;
        if (state.failingSince === null && state.lastFailureNotifiedAt === null && !state.failureNotified) return state;
        changed = true;
        wasNotified = state.failureNotified;
        return { ...state, failingSince: null, lastFailureNotifiedAt: null, failureNotified: false };
      }),
    );
    if (changed && wasNotified && current()) this.#emitNotice({ kind: "recovered", recoveredAt });
  }

  #emitNotice(notice: ConfigSyncNotice): void {
    try {
      this.#onNotice?.(notice);
    } catch (error) {
      logger.warn("The settings backup notification could not be sent.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

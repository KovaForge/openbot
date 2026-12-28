import type { CliSettingsAccess } from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Result, Semaphore } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import { readPreferenceFile, writePreferenceFile } from "./preference-file";

const logger = createOpenBotLogger("cli-settings");

function decodeCliSettings(parsed: unknown): CliSettingsAccess {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return { enabled: false };
  if (!Object.hasOwn(parsed, "enabled")) return { enabled: true };
  return isBoolean(parsed.enabled) ? { enabled: parsed.enabled } : { enabled: false };
}

export class CliSettingsPreferenceStore {
  readonly #path: string;
  readonly #listeners = new Set<() => void>();
  readonly #writes = Semaphore.makeUnsafe(1);
  #value: CliSettingsAccess = { enabled: true };

  constructor(path: string) {
    this.#path = path;
  }

  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const loaded = yield* Effect.result(readPreferenceFile(this.#path, decodeCliSettings));
      if (Result.isSuccess(loaded)) {
        this.#value = loaded.success;
        return;
      }
      if (isMissingFileError(loaded.failure.cause)) {
        this.#value = { enabled: true };
        return;
      }
      this.#value = { enabled: false };
      logger.warn("Could not read command line settings; keeping it off.", loaded.failure.cause);
    });
  }

  get(): CliSettingsAccess {
    return { enabled: this.#value.enabled };
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly set = Effect.fn("CliSettingsPreference.set")((settings: CliSettingsAccess) => {
    const value = { enabled: settings.enabled };
    return this.#writes.withPermit(
      Effect.uninterruptible(
        writePreferenceFile(this.#path, { version: 1, ...value }).pipe(
          Effect.map(() => {
            this.#value = value;
            for (const listener of this.#listeners) listener();
            return this.get();
          }),
        ),
      ),
    );
  });
}

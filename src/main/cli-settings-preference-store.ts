import type { CliSettingsAccess } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export class CliSettingsPreferenceStore {
  readonly #store: PreferenceStore<CliSettingsAccess>;
  readonly #listeners = new Set<() => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore<CliSettingsAccess>({
      path,
      defaultValue: { enabled: false },
      decode: (parsed) =>
        isDynamicRecord(parsed) && parsed.version === 1 ? { enabled: parsed.enabled === true } : null,
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): CliSettingsAccess {
    return { enabled: this.#store.get().enabled };
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly set = Effect.fn("CliSettingsPreference.set")((settings: CliSettingsAccess) =>
    this.#store.set({ enabled: settings.enabled }).pipe(
      Effect.map(() => {
        for (const listener of this.#listeners) listener();
        return this.get();
      }),
    ),
  );
}

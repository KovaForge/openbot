import { DEFAULT_FREE_RESET_MODE_SETTINGS, type FreeResetModeSettings } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

export class FreeResetModePreferenceStore {
  readonly #store: PreferenceStore<FreeResetModeSettings>;
  readonly #listeners = new Set<(settings: FreeResetModeSettings) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore<FreeResetModeSettings>({
      path,
      defaultValue: { ...DEFAULT_FREE_RESET_MODE_SETTINGS },
      decode: (parsed) =>
        isDynamicRecord(parsed) && parsed.version === 1
          ? {
              overrideMixedModelFamilies:
                typeof parsed.overrideMixedModelFamilies === "boolean"
                  ? parsed.overrideMixedModelFamilies
                  : DEFAULT_FREE_RESET_MODE_SETTINGS.overrideMixedModelFamilies,
              autoScheduleCrossModelReview:
                typeof parsed.autoScheduleCrossModelReview === "boolean"
                  ? parsed.autoScheduleCrossModelReview
                  : DEFAULT_FREE_RESET_MODE_SETTINGS.autoScheduleCrossModelReview,
            }
          : null,
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): FreeResetModeSettings {
    return { ...this.#store.get() };
  }

  overrideMixedModelFamilies(): boolean {
    return this.#store.get().overrideMixedModelFamilies;
  }

  autoScheduleCrossModelReview(): boolean {
    return this.#store.get().autoScheduleCrossModelReview;
  }

  readonly set = Effect.fn("FreeResetModePreference.set")((input: FreeResetModeSettings) =>
    this.#store
      .update(() => ({
        overrideMixedModelFamilies: input.overrideMixedModelFamilies,
        autoScheduleCrossModelReview: input.autoScheduleCrossModelReview,
      }))
      .pipe(
        Effect.map(() => {
          const saved = this.get();
          for (const listener of this.#listeners) listener(saved);
          return saved;
        }),
      ),
  );

  onChange(listener: (settings: FreeResetModeSettings) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

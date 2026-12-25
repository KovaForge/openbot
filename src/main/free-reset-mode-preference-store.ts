import {
  DEFAULT_FREE_RESET_MODE_SETTINGS,
  FREE_RESET_MODE_EXCLUDED_AGENTS_MAX,
  type FreeResetModeSettings,
  parseFreeResetModeExcludedAgentIds,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

function decodeStoredExcludedAgentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= FREE_RESET_MODE_EXCLUDED_AGENTS_MAX) break;
  }
  return result;
}

export class FreeResetModePreferenceStore {
  readonly #store: PreferenceStore<FreeResetModeSettings>;
  readonly #listeners = new Set<(settings: FreeResetModeSettings) => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore<FreeResetModeSettings>({
      path,
      defaultValue: { ...DEFAULT_FREE_RESET_MODE_SETTINGS, excludedAgentIds: [] },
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
              excludedAgentIds: decodeStoredExcludedAgentIds(parsed.excludedAgentIds),
            }
          : null,
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): FreeResetModeSettings {
    const current = this.#store.get();
    return { ...current, excludedAgentIds: [...current.excludedAgentIds] };
  }

  overrideMixedModelFamilies(): boolean {
    return this.#store.get().overrideMixedModelFamilies;
  }

  autoScheduleCrossModelReview(): boolean {
    return this.#store.get().autoScheduleCrossModelReview;
  }

  excludedAgentIds(): string[] {
    return [...this.#store.get().excludedAgentIds];
  }

  readonly set = Effect.fn("FreeResetModePreference.set")((input: FreeResetModeSettings) =>
    this.#store
      .update(() => ({
        overrideMixedModelFamilies: input.overrideMixedModelFamilies,
        autoScheduleCrossModelReview: input.autoScheduleCrossModelReview,
        excludedAgentIds: parseFreeResetModeExcludedAgentIds(input.excludedAgentIds),
      }))
      .pipe(
        Effect.map(() => {
          const saved = this.get();
          for (const listener of this.#listeners) listener(saved);
          return saved;
        }),
      ),
  );

  readonly setExcludedAgentIds = Effect.fn("FreeResetModePreference.setExcludedAgentIds")(
    (agentIds: readonly string[]) =>
      this.#store
        .update((current) => ({
          overrideMixedModelFamilies: current.overrideMixedModelFamilies,
          autoScheduleCrossModelReview: current.autoScheduleCrossModelReview,
          excludedAgentIds: parseFreeResetModeExcludedAgentIds(agentIds),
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

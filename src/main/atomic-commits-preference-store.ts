import { type AtomicCommitSettings, parseAtomicCommitOwners } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { type PreferenceFileFailure, PreferenceStore } from "./preference-file";

interface StoredAtomicCommits {
  owners: string[];
  configured: boolean;
}

function storedOwners(value: unknown): string[] {
  try {
    return parseAtomicCommitOwners(value);
  } catch {
    return [];
  }
}

export class AtomicCommitsPreferenceStore {
  readonly #store: PreferenceStore<StoredAtomicCommits>;
  readonly #listeners = new Set<() => void>();

  constructor(path: string) {
    this.#store = new PreferenceStore<StoredAtomicCommits>({
      path,
      defaultValue: { owners: [], configured: false },
      decode: (parsed) =>
        isDynamicRecord(parsed) && parsed.version === 1
          ? { owners: storedOwners(parsed.owners), configured: true }
          : null,
    });
  }

  load(): Effect.Effect<void, PreferenceFileFailure> {
    return this.#store.load();
  }

  get(): AtomicCommitSettings {
    return { owners: [...this.#store.get().owners] };
  }

  /** `null` until somebody sets the list: an agent that never had the rule needs no note about it. */
  ruleOwners(): string[] | null {
    return this.#store.get().configured ? this.get().owners : null;
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly set = Effect.fn("AtomicCommitsPreference.set")((settings: AtomicCommitSettings) =>
    Effect.suspend(() => {
      const before = this.get().owners.join(",");
      return this.#store.set({ owners: parseAtomicCommitOwners(settings.owners), configured: true }).pipe(
        Effect.map(() => {
          if (this.get().owners.join(",") !== before) for (const listener of this.#listeners) listener();
          return this.get();
        }),
      );
    }),
  );
}

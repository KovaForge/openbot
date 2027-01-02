import { DEFAULT_SIDE_THREADS, type SideThreadsSetting } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { createEnabledPreferenceStore, type PreferenceStore } from "./preference-file";

type SideThreadsPreferenceStore = PreferenceStore<SideThreadsSetting>;

export function createSideThreadsPreferenceStore(path: string): SideThreadsPreferenceStore {
  return createEnabledPreferenceStore(path, DEFAULT_SIDE_THREADS);
}

export type SideThreadsControl = ReturnType<typeof sideThreadsControl>;

export function sideThreadsControl(store: SideThreadsPreferenceStore) {
  return {
    get: () => store.get(),
    set: Effect.fn("SideThreads.set")(function* (enabled: boolean) {
      return yield* store.set({ enabled });
    }),
  };
}

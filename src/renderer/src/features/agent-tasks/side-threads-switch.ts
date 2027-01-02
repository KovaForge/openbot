import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { createEffect, createSignal, untrack } from "solid-js";

export type HostSideThreadsCalls = Pick<OpenBotDesktopApi["hostAdmin"], "getSideThreads" | "setSideThreads">;

const [turnedOff, setTurnedOff] = createSignal<ReadonlySet<string>>(new Set());

function show(serverId: string, enabled: boolean) {
  if (untrack(turnedOff).has(serverId) !== enabled) return;
  setTurnedOff((current) => {
    const next = new Set(current);
    if (enabled) next.delete(serverId);
    else next.add(serverId);
    return next;
  });
}

export function sideThreadsOn(serverId: string): boolean {
  return !turnedOff().has(serverId);
}

export function watchSideThreads(
  serverId: () => string | undefined,
  calls: () => HostSideThreadsCalls = () => window.openbot.hostAdmin,
) {
  createEffect(serverId, (id) => {
    if (id === undefined) return;
    let current = true;
    const read = () => {
      calls()
        .getSideThreads(id)
        .then(
          ({ enabled }) => {
            if (current) show(id, enabled);
          },
          () => undefined,
        );
    };
    read();
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  });
}

export function sideThreadsCalls(
  calls: () => HostSideThreadsCalls = () => window.openbot.hostAdmin,
): HostSideThreadsCalls {
  return {
    async getSideThreads(serverId) {
      const saved = await calls().getSideThreads(serverId);
      show(serverId, saved.enabled);
      return saved;
    },
    async setSideThreads(enabled, serverId) {
      const saved = await calls().setSideThreads(enabled, serverId);
      show(serverId, saved.enabled);
      return saved;
    },
  };
}

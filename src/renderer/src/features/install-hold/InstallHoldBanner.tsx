import type { InstallHoldStatus } from "@openbot/contracts/ipc";
import { InstallHoldNotice } from "@openbot/ui/features/install-hold/InstallHoldNotice";
import { createEffect, createSignal, Show } from "solid-js";

const POLL_MS = 10_000;

export function InstallHoldBanner(props: { serverId: string | undefined }) {
  const [hold, setHold] = createSignal<InstallHoldStatus["hold"]>(null);
  const [busy, setBusy] = createSignal(false);

  createEffect(
    () => props.serverId,
    (serverId) => {
      setHold(null);
      if (serverId === undefined) return;
      let current = true;
      // A server that is offline, or a member who is no admin, gets no line.
      const read = () =>
        window.openbot.hostAdmin.getInstallHold(serverId).then(
          (status) => current && setHold(status.hold),
          () => current && setHold(null),
        );
      void read();
      const timer = setInterval(() => void read(), POLL_MS);
      return () => {
        current = false;
        clearInterval(timer);
      };
    },
  );

  function cancel(serverId: string): void {
    setBusy(true);
    void window.openbot.hostAdmin
      .cancelInstallHold(serverId)
      .then((status) => setHold(status.hold))
      .finally(() => setBusy(false));
  }

  return (
    <Show when={hold()}>
      {(current) => (
        <InstallHoldNotice
          until={current().until}
          version={current().version}
          busy={busy()}
          onCancel={() => props.serverId !== undefined && cancel(props.serverId)}
        />
      )}
    </Show>
  );
}

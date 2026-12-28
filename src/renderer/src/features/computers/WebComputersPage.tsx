import type { TeamComputersSnapshot } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { ComputersPanel } from "@openbot/ui/features/computers/ComputersPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, untrack } from "solid-js";

export function WebComputersPage(props: {
  serverId: string;
  hostName: string;
  load: (serverId: string) => Promise<TeamComputersSnapshot>;
  onBack: () => void;
}) {
  const { t, errorMessage } = useText();
  const [snapshot, setSnapshot] = createSignal<TeamComputersSnapshot | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let generation = 0;

  function fetchComputers(serverId: string) {
    const current = ++generation;
    setLoading(true);
    setError(null);
    props.load(serverId).then(
      (next) => {
        if (current !== generation) return;
        setSnapshot(next);
        setLoading(false);
      },
      (cause: unknown) => {
        if (current !== generation) return;
        setError(errorMessage(cause, t("computers.page.loadFailed")));
        setLoading(false);
      },
    );
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      setSnapshot(null);
      untrack(() => fetchComputers(serverId));
    },
  );

  return (
    <section class="agent-usage computers-page" aria-label={t("computers.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={t("computers.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
      >
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={loading()}
          onClick={() => fetchComputers(props.serverId)}
        >
          {t("computers.page.refresh")}
        </Button>
      </PageHeader>
      <div class="agent-usage-body computers-body">
        <ComputersPanel
          snapshot={snapshot()}
          currentComputerId={null}
          loading={loading()}
          error={error()}
          onRetry={() => fetchComputers(props.serverId)}
        />
      </div>
    </section>
  );
}

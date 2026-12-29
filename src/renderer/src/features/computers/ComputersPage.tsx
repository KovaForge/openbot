import { LOCAL_SERVER_ID, type SetComputerSharingPolicyInput, type TeamComputersView } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { ComputersPanel } from "@openbot/ui/features/computers/ComputersPanel";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createEffect, createSignal, untrack } from "solid-js";
import { useServerSettings } from "../servers/server-settings";
import { createPageHeaderFrame } from "../window/page-header-frame";

export function ComputersPage(props: { serverId: string; hostName: string; onBack: () => void }) {
  const { t, errorMessage } = useText();
  const { openServerSettings } = useServerSettings();
  const [view, setView] = createSignal<TeamComputersView | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [policyBusy, setPolicyBusy] = createSignal(false);
  const [policyError, setPolicyError] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const headerFrame = createPageHeaderFrame();
  let generation = 0;
  let policyGeneration = 0;

  function load(serverId: string) {
    const current = ++generation;
    setLoading(true);
    setError(null);
    setPolicyError(null);
    window.openbot.agent.getComputers(serverId).then(
      (next) => {
        if (current !== generation) return;
        setView(next);
        setLoading(false);
      },
      (cause: unknown) => {
        if (current !== generation) return;
        setError(errorMessage(cause, t("computers.page.loadFailed")));
        setLoading(false);
      },
    );
  }

  function updatePolicy(input: SetComputerSharingPolicyInput) {
    const serverId = props.serverId;
    const currentPolicy = ++policyGeneration;
    setPolicyBusy(true);
    setPolicyError(null);
    window.openbot.agent.setComputerSharingPolicy(input, serverId).then(
      () => {
        if (currentPolicy !== policyGeneration) return;
        setPolicyBusy(false);
        load(serverId);
      },
      (cause: unknown) => {
        if (currentPolicy !== policyGeneration) return;
        setPolicyBusy(false);
        setPolicyError(errorMessage(cause, t("computers.policy.updateFailed")));
      },
    );
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      policyGeneration += 1;
      setPolicyBusy(false);
      setPolicyError(null);
      setView(null);
      untrack(() => load(serverId));
    },
  );

  return (
    <section class="agent-usage computers-page" aria-label={t("computers.page.label")}>
      <PageHeader
        class="agent-usage-header"
        title={t("computers.page.title")}
        hostName={props.hostName}
        onBack={props.onBack}
        frame={headerFrame()}
      >
        <Button variant="outline" size="sm" type="button" disabled={loading()} onClick={() => load(props.serverId)}>
          {t("computers.page.refresh")}
        </Button>
      </PageHeader>
      <div class="agent-usage-body computers-body">
        <ComputersPanel
          snapshot={view()?.snapshot ?? null}
          currentComputerId={view()?.currentComputerId ?? null}
          loading={loading()}
          error={error()}
          onRetry={() => load(props.serverId)}
          policyBusy={policyBusy()}
          policyError={policyError()}
          onUpdatePolicy={view()?.canEditPolicy ? updatePolicy : undefined}
          onOpenSharingSettings={
            props.serverId !== LOCAL_SERVER_ID
              ? (trigger) => openServerSettings(props.serverId, trigger, "general")
              : undefined
          }
        />
      </div>
    </section>
  );
}

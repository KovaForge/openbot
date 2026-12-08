import { ProviderLogo } from "@openbot/brand";
import { isAgentProvider } from "@openbot/contracts/ipc";
import { For, Show } from "solid-js";
import { REASONING_LABEL } from "../../components/ProviderModelPicker";
import { useText } from "../../text";
import { AccountUsageWindowList } from "../account/AccountUsageDetails";
import { AgentAvatar } from "../agents/AgentAvatar";
import { type TeamMemberRow, type TeamModelLine, type TeamSummary, teamSummary } from "./team-rows";

function ModelMark(props: { provider: string }) {
  const validProvider = () => (isAgentProvider(props.provider) ? props.provider : null);
  return (
    <Show when={validProvider()} fallback={<span class="account-usage-provider-logo" aria-hidden="true" />}>
      {(provider) => <ProviderLogo provider={provider()} class="account-usage-provider-logo" />}
    </Show>
  );
}

function ModelQuota(props: { line: TeamModelLine; now: number }) {
  const text = useText();
  const { t } = text;
  const meta = () =>
    [props.line.providerName, props.line.accountName, props.line.effort ? t(REASONING_LABEL[props.line.effort]) : null]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
  const fallback = (): { meta: string; value: string } => {
    switch (props.line.quota.kind) {
      case "apiKey":
        return { meta: t("team.quota.apiKey"), value: t("account.usage.value.notReported") };
      case "notReported":
        return { meta: t("account.usage.providerNotReported"), value: t("account.usage.value.notReported") };
      case "readFailed":
        return { meta: t("account.usage.readFailed"), value: t("account.usage.value.unavailable") };
      default:
        return { meta: t("account.usage.notReported"), value: t("account.usage.value.unavailable") };
    }
  };
  return (
    <li class="account-usage-provider team-model">
      <ModelMark provider={props.line.provider} />
      <span class="account-usage-provider-copy">
        <strong class="account-usage-provider-name">{props.line.modelName}</strong>
        <span class="account-usage-provider-meta">{meta()}</span>
      </span>
      <Show
        when={props.line.quota.kind === "windows" ? props.line.quota : null}
        fallback={
          <>
            <strong class="account-usage-provider-remaining">{fallback().value}</strong>
            <span class="account-usage-provider-meta team-model-note">{fallback().meta}</span>
          </>
        }
      >
        {(quota) => (
          <>
            <strong class="account-usage-provider-remaining" data-usage-tone={quota().tone}>
              {t("account.usage.window.remaining", { percent: text.format.percent(quota().remainingPercent / 100) })}
            </strong>
            <AccountUsageWindowList windows={quota().windows} now={props.now} />
          </>
        )}
      </Show>
    </li>
  );
}

function StatePill(props: { row: TeamMemberRow }) {
  const { t } = useText();
  const label = () => {
    const state = props.row.state;
    switch (state.kind) {
      case "limited":
        return state.resetsAtLabel
          ? t("team.state.limitedUntil", { time: state.resetsAtLabel })
          : t("team.state.limited");
      case "onBackup":
        return t("team.state.onBackup");
      case "working":
        return t("team.state.working");
      default:
        return t("team.state.idle");
    }
  };
  return (
    <span class="team-state" data-state={props.row.state.kind}>
      {label()}
    </span>
  );
}

function MemberCard(props: { row: TeamMemberRow; now: number }) {
  const { t } = useText();
  const mood = () => (props.row.working ? "working" : "idle");
  const backupState = () => (props.row.state.kind === "onBackup" ? props.row.state : null);
  return (
    <li class="team-member" aria-label={props.row.agent.name} data-state={props.row.state.kind}>
      <header class="team-member-header">
        <AgentAvatar agent={props.row.agent} mood={mood()} class="team-member-avatar" />
        <span class="team-member-identity">
          <h2 class="team-member-name">{props.row.agent.name}</h2>
          <Show when={props.row.agent.title}>
            <span class="team-member-title">{props.row.agent.title}</span>
          </Show>
        </span>
        <StatePill row={props.row} />
      </header>
      <ul class="account-usage-providers team-member-models">
        <ModelQuota line={props.row.current} now={props.now} />
      </ul>
      <Show when={backupState()}>
        {(state) => <p class="team-member-note">{t("team.model.returnsTo", { model: state().returnsTo.modelName })}</p>}
      </Show>
      <Show when={props.row.next}>
        {(next) => <p class="team-member-note">{t("team.model.next", { model: next().modelName })}</p>}
      </Show>
      <Show when={props.row.backups}>
        {(backups) => (
          <section class="team-member-backups">
            <h3 class="team-member-backups-title">
              {backups().length === 0
                ? t("team.backups.none")
                : props.row.automaticBackups
                  ? t("team.backups.automatic")
                  : t("team.backups.asks")}
            </h3>
            <Show when={backups().length > 0}>
              <ol class="account-usage-providers team-member-models">
                <For each={backups()}>{(line) => <ModelQuota line={line} now={props.now} />}</For>
              </ol>
            </Show>
          </section>
        )}
      </Show>
    </li>
  );
}

function SummaryBar(props: { summary: TeamSummary }) {
  const { t, format } = useText();
  const items = () => [
    { key: "members", label: t("team.summary.members"), value: props.summary.members },
    { key: "working", label: t("team.summary.working"), value: props.summary.working },
    { key: "onBackup", label: t("team.summary.onBackup"), value: props.summary.onBackup },
    { key: "limited", label: t("team.summary.limited"), value: props.summary.limited },
    { key: "lowQuota", label: t("team.summary.lowQuota"), value: props.summary.lowQuota },
  ];
  return (
    <ul class="team-summary" aria-label={t("team.summary.label")}>
      <For each={items()}>
        {(item) => (
          <li
            class="team-summary-item"
            aria-label={`${format.number(item.value)} ${item.label}`}
            data-summary={item.key}
            data-zero={item.value === 0 ? "" : undefined}
          >
            <strong class="team-summary-value">{format.number(item.value)}</strong>
            <span class="team-summary-label">{item.label}</span>
          </li>
        )}
      </For>
    </ul>
  );
}

export function TeamPanel(props: { rows: readonly TeamMemberRow[]; now: number }) {
  const { t } = useText();
  return (
    <Show when={props.rows.length > 0} fallback={<p class="team-empty">{t("team.page.empty")}</p>}>
      <SummaryBar summary={teamSummary(props.rows)} />
      <ul class="team-members">
        <For each={props.rows} keyed={(row) => row.agent.id}>
          {(row) => <MemberCard row={row()} now={props.now} />}
        </For>
      </ul>
    </Show>
  );
}

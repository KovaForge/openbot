import { ProviderLogo } from "@openbot/brand";
import { isAgentProvider } from "@openbot/contracts/ipc";
import { Show } from "solid-js";
import { REASONING_LABEL } from "../../components/ProviderModelPicker";
import { useText } from "../../text";
import { AccountUsageWindowList } from "../account/AccountUsageDetails";
import type { TeamMemberRow, TeamModelLine } from "./team-rows";

function ModelMark(props: { provider: string }) {
  const validProvider = () => (isAgentProvider(props.provider) ? props.provider : null);
  return (
    <Show when={validProvider()} fallback={<span class="account-usage-provider-logo" aria-hidden="true" />}>
      {(provider) => <ProviderLogo provider={provider()} class="account-usage-provider-logo" />}
    </Show>
  );
}

export function ModelQuota(props: { line: TeamModelLine; now: number }) {
  const text = useText();
  const { t } = text;
  const meta = () =>
    [props.line.providerName, props.line.accountName, props.line.effort ? t(REASONING_LABEL[props.line.effort]) : null]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
  const fallback = (): { meta: string; value: string } => {
    switch (props.line.quota.kind) {
      case "apiKey":
        return { meta: t("teamPage.quota.apiKey"), value: t("teamPage.quota.notReported") };
      case "notReported":
        return { meta: t("teamPage.quota.providerNotReported"), value: t("teamPage.quota.notReported") };
      case "readFailed":
        return { meta: t("account.usage.readFailed"), value: t("teamPage.quota.unavailable") };
      default:
        return { meta: t("account.usage.notReported"), value: t("teamPage.quota.unavailable") };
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

export function StatePill(props: { row: TeamMemberRow }) {
  const { t } = useText();
  const label = () => {
    const state = props.row.state;
    switch (state.kind) {
      case "limited":
        return state.resetsAtLabel
          ? t("teamPage.state.limitedUntil", { time: state.resetsAtLabel })
          : t("teamPage.state.limited");
      case "onBackup":
        return t("teamPage.state.onBackup");
      case "working":
        return t("teamPage.state.working");
      default:
        return t("teamPage.state.idle");
    }
  };
  return (
    <span class="team-state" data-state={props.row.state.kind} title={label()}>
      {label()}
    </span>
  );
}

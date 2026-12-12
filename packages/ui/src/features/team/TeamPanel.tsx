import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { TeamChart } from "./TeamChart";
import { TeamChartEditor } from "./TeamChartEditor";
import { ModelQuota, StatePill } from "./TeamMemberParts";
import { hasTeamChartLinks, type TeamChartSource } from "./team-chart";
import { type TeamMemberRow, type TeamSummary, teamSummary } from "./team-rows";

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

function MemberList(props: { rows: readonly TeamMemberRow[]; now: number }) {
  return (
    <ul class="team-members">
      <For each={props.rows} keyed={(row) => row.agent.id}>
        {(row) => <MemberCard row={row()} now={props.now} />}
      </For>
    </ul>
  );
}

export function TeamPanel(props: { rows: readonly TeamMemberRow[]; now: number; chart?: TeamChartSource }) {
  const { t } = useText();
  const [editing, setEditing] = createSignal(false);
  const editorId = createUniqueId();
  let editButton: HTMLButtonElement | undefined;
  const ready = createMemo(() => (props.chart?.kind === "ready" ? props.chart : null));
  const failed = createMemo(() => (props.chart?.kind === "failed" ? props.chart : null));
  createEffect(ready, (chart) => {
    if (!chart?.canEdit) setEditing(false);
  });
  const rows = createMemo(() => {
    const chart = ready();
    if (!chart) return props.rows;
    const visible = new Set(chart.lines.map((line) => line.agentId));
    return props.rows.filter((row) => visible.has(row.agent.id));
  });
  const linked = createMemo(() => {
    const chart = ready();
    return chart !== null && hasTeamChartLinks(rows(), chart.lines);
  });
  const closeEditor = () => {
    setEditing(false);
    queueMicrotask(() => editButton?.focus());
  };
  return (
    <Show when={rows().length > 0} fallback={<p class="team-empty">{t("team.page.empty")}</p>}>
      <SummaryBar summary={teamSummary(rows())} />
      <Show when={ready()}>
        {(chart) => (
          <div class="team-chart-toolbar">
            <fieldset class="team-chart-views" aria-label={t("team.chart.view.label")}>
              <Button
                type="button"
                size="sm"
                variant={chart().view === "chart" ? "secondary" : "outline"}
                aria-pressed={chart().view === "chart" ? "true" : "false"}
                onClick={() => chart().setView("chart")}
              >
                {t("team.chart.view.chart")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={chart().view === "list" ? "secondary" : "outline"}
                aria-pressed={chart().view === "list" ? "true" : "false"}
                onClick={() => chart().setView("list")}
              >
                {t("team.chart.view.list")}
              </Button>
            </fieldset>
            <Show when={chart().canEdit}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-expanded={editing() ? "true" : "false"}
                aria-controls={editing() ? editorId : undefined}
                ref={(element: HTMLButtonElement) => {
                  editButton = element;
                }}
                onClick={() => setEditing(true)}
              >
                {t("team.chart.edit")}
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={failed()}>
        {(chart) => (
          <div class="team-chart-toolbar">
            <p class="team-chart-note" role="status">
              {t("team.chart.loadFailed")}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => chart().retry()}>
              {t("team.chart.retry")}
            </Button>
          </div>
        )}
      </Show>
      <Show
        when={editing() && ready()?.canEdit ? ready() : null}
        fallback={
          <Show
            when={linked() && ready()?.view === "chart" ? ready() : null}
            fallback={
              <>
                <Show when={ready()?.view === "chart" && !linked()}>
                  <p class="team-chart-note" role="status">
                    {ready()?.canEdit ? t("team.chart.noLinesEdit") : t("team.chart.noLines")}
                  </p>
                </Show>
                <MemberList rows={rows()} now={props.now} />
              </>
            }
          >
            {(chart) => <TeamChart rows={rows()} chart={chart()} now={props.now} />}
          </Show>
        }
      >
        {(chart) => (
          <TeamChartEditor
            id={editorId}
            rows={rows()}
            lines={chart().lines}
            save={chart().save}
            onClose={closeEditor}
          />
        )}
      </Show>
    </Show>
  );
}

import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import { ChevronDown } from "../../icons";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { StatePill } from "./TeamMemberParts";
import { buildTeamChart, type TeamChartNode, type TeamChartSource } from "./team-chart";
import type { TeamMemberRow } from "./team-rows";

type ReadyChart = Extract<TeamChartSource, { kind: "ready" }>;

const INDENT_STEPS = 2;

function ChartCard(props: {
  node: TeamChartNode;
  folded: boolean;
  branchId: string;
  onFold: (button: HTMLButtonElement) => void;
}) {
  const { t, format } = useText();
  const row = (): TeamMemberRow => props.node.row;
  const count = () => props.node.reports.length;
  const quota = () => {
    const q = row().current.quota;
    return q.kind === "windows" ? q : null;
  };
  const returnsTo = () => {
    const s = row().state;
    return s.kind === "onBackup" ? s.returnsTo.modelName : null;
  };
  const backupNames = () => (row().backups ?? []).map((line) => line.modelName);
  const backupChain = () => backupNames().join(" → ");
  return (
    <div class="team-chart-card" data-state={row().state.kind}>
      <div class="team-member-header">
        <AgentAvatar agent={row().agent} mood={row().working ? "working" : "idle"} class="team-member-avatar" />
        <span class="team-member-identity">
          <h3 class="team-member-name" title={row().agent.name}>
            {row().agent.name}
          </h3>
          <span class="team-member-title" title={row().agent.title || undefined}>
            {row().agent.title || t("teamPage.chart.titleNotSet")}
          </span>
        </span>
      </div>
      <Show when={props.node.managerName}>
        {(name) => {
          const text = () =>
            t(props.node.dotted ? "teamPage.chart.dottedLineTo" : "teamPage.chart.reportsTo", { name: name() });
          return (
            <span class="team-chart-reports-to" data-dotted={props.node.dotted ? "" : undefined} title={text()}>
              {text()}
            </span>
          );
        }}
      </Show>
      <div class="team-chart-models">
        <div class="team-chart-model-row">
          <span class="team-chart-model-active" title={`${row().current.modelName} (${row().current.providerName})`}>
            {row().current.modelName}
          </span>
          <Show when={quota()}>
            {(item) => (
              <span class="team-chart-model-quota" data-usage-tone={item().tone}>
                {format.number(Math.round(item().remainingPercent))}%
              </span>
            )}
          </Show>
        </div>
        <Show when={returnsTo()}>
          {(model) => (
            <span class="team-chart-model-return" title={t("teamPage.model.returnsTo", { model: model() })}>
              ↩ {model()}
            </span>
          )}
        </Show>
        <Show when={backupNames().length > 0}>
          <span class="team-chart-model-backups" title={backupChain()}>
            {backupChain()}
          </span>
        </Show>
      </div>
      <div class="team-chart-status">
        <StatePill row={row()} />
        <Show when={count() > 0}>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="team-chart-fold"
            aria-expanded={props.folded ? "false" : "true"}
            aria-controls={props.folded ? undefined : props.branchId}
            aria-label={t(props.folded ? "teamPage.chart.fold.show" : "teamPage.chart.fold.hide", {
              count: count(),
              name: row().agent.name,
            })}
            onClick={(event) => props.onFold(event.currentTarget)}
          >
            <span class="team-chart-count">{format.number(count())}</span>
            <span class="team-chart-reports">{t("teamPage.chart.reports", { count: count() })}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        </Show>
      </div>
    </div>
  );
}

function ChartNode(props: { node: TeamChartNode; folded: ReadonlySet<string>; toggle: (agentId: string) => void }) {
  const branchId = createUniqueId();
  const id = () => props.node.row.agent.id;
  const isFolded = () => props.folded.has(id());
  const branchStyle = () => {
    const dottedCount = props.node.reports.filter((report) => report.dotted).length;
    if (dottedCount === 0) return "solid";
    if (dottedCount === props.node.reports.length) return "dotted";
    return "mixed";
  };
  let branch: HTMLUListElement | undefined;
  const fold = (button: HTMLButtonElement) => {
    const holdsFocus = branch?.contains(document.activeElement) ?? false;
    props.toggle(id());
    if (holdsFocus) button.focus();
  };
  return (
    <li
      class="team-chart-node"
      aria-label={props.node.row.agent.name}
      style={{ "--team-columns": String(props.node.columns) }}
      data-indent={Math.min(props.node.depth, INDENT_STEPS)}
      data-dotted={props.node.dotted ? "" : undefined}
    >
      <ChartCard node={props.node} folded={isFolded()} branchId={branchId} onFold={fold} />
      <Show when={props.node.reports.length > 0 && !isFolded()}>
        <ul class="team-chart-branch" id={branchId} ref={branch} data-branch-style={branchStyle()}>
          <For each={props.node.reports} keyed={(report) => report.row.agent.id}>
            {(report) => <ChartNode node={report()} folded={props.folded} toggle={props.toggle} />}
          </For>
        </ul>
      </Show>
    </li>
  );
}

export function TeamChart(props: { rows: readonly TeamMemberRow[]; chart: ReadyChart }) {
  const { t } = useText();
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  const tree = createMemo(() => buildTeamChart(props.rows, props.chart.lines, folded()));
  const toggle = (agentId: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(agentId)) next.add(agentId);
      return next;
    });
  const unplacedId = createUniqueId();
  return (
    <>
      <Show when={tree().tops.length > 0}>
        <ul class="team-chart" aria-label={t("teamPage.chart.label")}>
          <For each={tree().tops} keyed={(node) => node.row.agent.id}>
            {(node) => <ChartNode node={node()} folded={folded()} toggle={toggle} />}
          </For>
        </ul>
      </Show>
      <Show when={tree().unplaced.length > 0}>
        <section class="team-chart-unplaced" aria-labelledby={unplacedId}>
          <h2 class="team-chart-unplaced-title" id={unplacedId}>
            {t("teamPage.chart.unplaced")}
          </h2>
          <ul class="team-chart">
            <For each={tree().unplaced} keyed={(node) => node.row.agent.id}>
              {(node) => <ChartNode node={node()} folded={folded()} toggle={toggle} />}
            </For>
          </ul>
        </section>
      </Show>
    </>
  );
}

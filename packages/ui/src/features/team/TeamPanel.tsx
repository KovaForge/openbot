import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import { NativeSelect } from "../../form";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { TeamChart } from "./TeamChart";
import { TeamChartEditor } from "./TeamChartEditor";
import { ModelQuota, StatePill } from "./TeamMemberParts";
import { hasTeamChartLinks, orderTeamRows, type TeamChartSource, type TeamListSort } from "./team-chart";
import { type TeamMemberRow, type TeamSummary, teamSummary } from "./team-rows";

type TeamListColumns = "auto" | 2 | 3 | 4;

const LIST_SORT_STORAGE_KEY = "openbot:team-list-sort";
const LIST_COLUMNS_STORAGE_KEY = "openbot:team-list-columns";
const LIST_SORT_OPTIONS: readonly TeamListSort[] = ["hierarchy", "name", "status", "model"];
const LIST_COLUMN_OPTIONS: readonly TeamListColumns[] = ["auto", 2, 3, 4];

function readListSort(): TeamListSort {
  try {
    const saved = window.localStorage.getItem(LIST_SORT_STORAGE_KEY);
    if (saved === "hierarchy" || saved === "name" || saved === "status" || saved === "model") return saved;
  } catch {
    // Ignore storage errors
  }
  return "hierarchy";
}

function readListColumns(): TeamListColumns {
  try {
    const saved = window.localStorage.getItem(LIST_COLUMNS_STORAGE_KEY);
    if (saved === "auto") return "auto";
    if (saved === "2") return 2;
    if (saved === "3") return 3;
    if (saved === "4") return 4;
  } catch {
    // Ignore storage errors
  }
  return 4;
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
        {(state) => (
          <p class="team-member-note">{t("teamPage.model.returnsTo", { model: state().returnsTo.modelName })}</p>
        )}
      </Show>
      <Show when={props.row.next}>
        {(next) => <p class="team-member-note">{t("teamPage.model.next", { model: next().modelName })}</p>}
      </Show>
      <Show when={props.row.backups}>
        {(backups) => (
          <section class="team-member-backups">
            <h3 class="team-member-backups-title">
              {backups().length === 0
                ? t("teamPage.backups.none")
                : props.row.automaticBackups
                  ? t("teamPage.backups.automatic")
                  : t("teamPage.backups.asks")}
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
    { key: "members", label: t("teamPage.summary.members"), value: props.summary.members },
    { key: "working", label: t("teamPage.summary.working"), value: props.summary.working },
    { key: "onBackup", label: t("teamPage.summary.onBackup"), value: props.summary.onBackup },
    { key: "limited", label: t("teamPage.summary.limited"), value: props.summary.limited },
    { key: "lowQuota", label: t("teamPage.summary.lowQuota"), value: props.summary.lowQuota },
  ];
  return (
    <ul class="team-summary" aria-label={t("teamPage.summary.label")}>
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

function MemberList(props: { rows: readonly TeamMemberRow[]; now: number; columns: TeamListColumns }) {
  return (
    <ul
      class="team-members"
      data-columns={String(props.columns)}
      style={props.columns === "auto" ? undefined : { "--team-list-columns": String(props.columns) }}
    >
      <For each={props.rows} keyed={(row) => row.agent.id}>
        {(row) => <MemberCard row={row()} now={props.now} />}
      </For>
    </ul>
  );
}

export function TeamPanel(props: { rows: readonly TeamMemberRow[]; now: number; chart?: TeamChartSource }) {
  const { t, format } = useText();
  const [editing, setEditing] = createSignal(false);
  const [listSort, setListSortSignal] = createSignal<TeamListSort>(readListSort());
  const [listColumns, setListColumnsSignal] = createSignal<TeamListColumns>(readListColumns());
  const editorId = createUniqueId();
  const sortId = createUniqueId();
  let editButton: HTMLButtonElement | undefined;
  const ready = createMemo(() => (props.chart?.kind === "ready" ? props.chart : null));
  const failed = createMemo(() => (props.chart?.kind === "failed" ? props.chart : null));
  createEffect(ready, (chart) => {
    if (!chart?.canEdit) setEditing(false);
  });
  const setListSort = (next: TeamListSort) => {
    setListSortSignal(next);
    try {
      window.localStorage.setItem(LIST_SORT_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };
  const setListColumns = (next: TeamListColumns) => {
    setListColumnsSignal(next);
    try {
      window.localStorage.setItem(LIST_COLUMNS_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  };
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
  const showingChart = createMemo(() => !editing() && linked() && ready()?.view === "chart");
  const showingList = createMemo(() => !editing() && !showingChart());
  const orderedRows = createMemo(() => orderTeamRows(rows(), listSort(), ready()?.lines));
  const sortLabel = (sort: TeamListSort) => {
    switch (sort) {
      case "hierarchy":
        return t("teamPage.list.sort.hierarchy");
      case "name":
        return t("teamPage.list.sort.name");
      case "status":
        return t("teamPage.list.sort.status");
      case "model":
        return t("teamPage.list.sort.model");
    }
  };
  const closeEditor = () => {
    setEditing(false);
    queueMicrotask(() => editButton?.focus());
  };
  return (
    <Show when={rows().length > 0} fallback={<p class="team-empty">{t("teamPage.page.empty")}</p>}>
      <SummaryBar summary={teamSummary(rows())} />
      <Show when={ready()}>
        {(chart) => (
          <div class="team-chart-toolbar">
            <fieldset class="team-chart-views" aria-label={t("teamPage.chart.view.label")}>
              <Button
                type="button"
                size="sm"
                variant={chart().view === "chart" ? "secondary" : "outline"}
                aria-pressed={chart().view === "chart" ? "true" : "false"}
                onClick={() => chart().setView("chart")}
              >
                {t("teamPage.chart.view.chart")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={chart().view === "list" ? "secondary" : "outline"}
                aria-pressed={chart().view === "list" ? "true" : "false"}
                onClick={() => chart().setView("list")}
              >
                {t("teamPage.chart.view.list")}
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
                {t("teamPage.chart.edit")}
              </Button>
            </Show>
            <Show when={showingList()}>
              <div class="team-list-controls">
                <label class="team-list-control" for={sortId}>
                  <span class="team-list-control-label">{t("teamPage.list.sort.label")}</span>
                  <NativeSelect
                    id={sortId}
                    size="sm"
                    class="team-list-sort"
                    aria-label={t("teamPage.list.sort.label")}
                    value={listSort()}
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      if (next === "hierarchy" || next === "name" || next === "status" || next === "model") {
                        setListSort(next);
                      }
                    }}
                  >
                    <For each={LIST_SORT_OPTIONS}>{(opt) => <option value={opt}>{sortLabel(opt)}</option>}</For>
                  </NativeSelect>
                </label>
                <fieldset class="team-chart-views team-list-columns" aria-label={t("teamPage.list.columns.label")}>
                  <For each={LIST_COLUMN_OPTIONS}>
                    {(col) => (
                      <Button
                        type="button"
                        size="sm"
                        variant={listColumns() === col ? "secondary" : "outline"}
                        aria-pressed={listColumns() === col ? "true" : "false"}
                        onClick={() => setListColumns(col)}
                      >
                        {col === "auto" ? t("teamPage.list.columns.auto") : format.number(col)}
                      </Button>
                    )}
                  </For>
                </fieldset>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <Show when={!ready() && showingList()}>
        <div class="team-chart-toolbar">
          <div class="team-list-controls">
            <label class="team-list-control" for={sortId}>
              <span class="team-list-control-label">{t("teamPage.list.sort.label")}</span>
              <NativeSelect
                id={sortId}
                size="sm"
                class="team-list-sort"
                aria-label={t("teamPage.list.sort.label")}
                value={listSort()}
                onChange={(event) => {
                  const next = event.currentTarget.value;
                  if (next === "hierarchy" || next === "name" || next === "status" || next === "model") {
                    setListSort(next);
                  }
                }}
              >
                <For each={LIST_SORT_OPTIONS}>{(opt) => <option value={opt}>{sortLabel(opt)}</option>}</For>
              </NativeSelect>
            </label>
            <fieldset class="team-chart-views team-list-columns" aria-label={t("teamPage.list.columns.label")}>
              <For each={LIST_COLUMN_OPTIONS}>
                {(col) => (
                  <Button
                    type="button"
                    size="sm"
                    variant={listColumns() === col ? "secondary" : "outline"}
                    aria-pressed={listColumns() === col ? "true" : "false"}
                    onClick={() => setListColumns(col)}
                  >
                    {col === "auto" ? t("teamPage.list.columns.auto") : format.number(col)}
                  </Button>
                )}
              </For>
            </fieldset>
          </div>
        </div>
      </Show>
      <Show when={failed()}>
        {(chart) => (
          <div class="team-chart-toolbar">
            <p class="team-chart-note" role="status">
              {t("teamPage.chart.loadFailed")}
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => chart().retry()}>
              {t("teamPage.chart.retry")}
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
                    {ready()?.canEdit ? t("teamPage.chart.noLinesEdit") : t("teamPage.chart.noLines")}
                  </p>
                </Show>
                <MemberList rows={orderedRows()} now={props.now} columns={listColumns()} />
              </>
            }
          >
            {(chart) => <TeamChart rows={rows()} chart={chart()} />}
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

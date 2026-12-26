import {
  type AgentPlacement,
  type AgentReportingChange,
  type AgentReportingLine,
  samePlacement,
} from "@openbot/contracts/ipc";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { Button } from "../../button";
import { NativeSelect } from "../../form";
import { useText } from "../../text";
import {
  changedPlacements,
  placementMap,
  placementOf,
  reportsUnder,
  sortedRows,
  type TeamChartSaveResult,
} from "./team-chart";
import type { TeamMemberRow } from "./team-rows";

type Placements = ReadonlyMap<string, AgentPlacement>;

const UNDER_PREFIX = "under:";
const DOTTED_PREFIX = "dotted:";

function optionValue(placement: AgentPlacement): string {
  if (placement.kind !== "under") return placement.kind;
  return placement.style === "dotted"
    ? `${DOTTED_PREFIX}${placement.managerId}`
    : `${UNDER_PREFIX}${placement.managerId}`;
}

function placementFromValue(value: string): AgentPlacement {
  if (value === "top") return { kind: "top" };
  if (value.startsWith(DOTTED_PREFIX))
    return { kind: "under", managerId: value.slice(DOTTED_PREFIX.length), style: "dotted" };
  if (value.startsWith(UNDER_PREFIX)) return { kind: "under", managerId: value.slice(UNDER_PREFIX.length) };
  return { kind: "unplaced" };
}

export function TeamChartEditor(props: {
  id: string;
  rows: readonly TeamMemberRow[];
  lines: readonly AgentReportingLine[];
  save: (changes: AgentReportingChange[]) => Promise<TeamChartSaveResult>;
  onClose: () => void;
}) {
  const { t } = useText();
  const [base, setBase] = createSignal<Placements>(untrack(() => placementMap(props.lines)));
  const [draft, setDraft] = createSignal<Placements>(untrack(base));
  const [saving, setSaving] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [conflict, setConflict] = createSignal<Placements | null>(null);
  const people = createMemo(() => {
    const known = new Set(base().keys());
    return sortedRows(props.rows).filter((row) => known.has(row.agent.id));
  });
  const ids = createMemo(() => people().map((row) => row.agent.id));
  const changes = createMemo(() => changedPlacements(base(), draft(), ids()));
  const nameOf = (agentId: string) => props.rows.find((row) => row.agent.id === agentId)?.agent.name ?? "";
  const label = (placement: AgentPlacement) => {
    if (placement.kind === "top") return t("teamPage.chart.place.top");
    if (placement.kind === "under") {
      const name = nameOf(placement.managerId);
      return placement.style === "dotted"
        ? t("teamPage.chart.place.dotted", { name })
        : t("teamPage.chart.place.under", { name });
    }
    return t("teamPage.chart.place.unplaced");
  };
  const managersFor = (agentId: string) => {
    const blocked = reportsUnder(draft(), agentId);
    return people().filter((row) => row.agent.id !== agentId && !blocked.has(row.agent.id));
  };
  const choose = (agentId: string, value: string) => {
    const next = new Map(draft());
    next.set(agentId, placementFromValue(value));
    setDraft(next);
    setFailed(false);
  };
  const submit = async () => {
    if (saving() || changes().length === 0) return;
    setSaving(true);
    setFailed(false);
    const result = await props.save(changes());
    setSaving(false);
    if (result.status === "saved") props.onClose();
    else if (result.status === "conflict") setConflict(placementMap(result.lines));
    else setFailed(true);
  };
  const restart = () => {
    const current = conflict();
    if (!current) return;
    setBase(current);
    setDraft(current);
    setConflict(null);
  };
  let firstPicker: HTMLSelectElement | undefined;
  let restartButton: HTMLButtonElement | undefined;
  createEffect(
    () => conflict() !== null,
    (inConflict) => {
      if (inConflict) restartButton?.focus();
      else firstPicker?.focus();
    },
  );
  return (
    <fieldset
      id={props.id}
      class="team-chart-editor"
      aria-label={t("teamPage.chart.editor.label")}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        props.onClose();
      }}
    >
      <h2 class="team-chart-editor-title">{t("teamPage.chart.editor.title")}</h2>
      <Show
        when={conflict()}
        fallback={
          <>
            <ul class="team-chart-editor-rows" aria-label={t("teamPage.chart.editor.rows")}>
              <For each={people()} keyed={(row) => row.agent.id}>
                {(row, index) => (
                  <li class="team-chart-editor-row">
                    <span class="team-chart-editor-name">{row().agent.name}</span>
                    <NativeSelect
                      class="team-chart-editor-picker"
                      aria-label={t("teamPage.chart.editor.picker", { name: row().agent.name })}
                      disabled={saving()}
                      ref={(element: HTMLSelectElement) => {
                        if (index() === 0) firstPicker = element;
                      }}
                      onChange={(event) => choose(row().agent.id, event.currentTarget.value)}
                    >
                      <option value="top" selected={placementOf(draft(), row().agent.id).kind === "top"}>
                        {t("teamPage.chart.place.top")}
                      </option>
                      <For each={managersFor(row().agent.id)} keyed={(manager) => manager.agent.id}>
                        {(manager) => (
                          <option
                            value={optionValue({ kind: "under", managerId: manager().agent.id })}
                            selected={samePlacement(placementOf(draft(), row().agent.id), {
                              kind: "under",
                              managerId: manager().agent.id,
                            })}
                          >
                            {t("teamPage.chart.place.under", { name: manager().agent.name })}
                          </option>
                        )}
                      </For>
                      <For each={managersFor(row().agent.id)} keyed={(manager) => `dotted-${manager.agent.id}`}>
                        {(manager) => (
                          <option
                            value={optionValue({ kind: "under", managerId: manager().agent.id, style: "dotted" })}
                            selected={samePlacement(placementOf(draft(), row().agent.id), {
                              kind: "under",
                              managerId: manager().agent.id,
                              style: "dotted",
                            })}
                          >
                            {t("teamPage.chart.place.dotted", { name: manager().agent.name })}
                          </option>
                        )}
                      </For>
                      <option value="unplaced" selected={placementOf(draft(), row().agent.id).kind === "unplaced"}>
                        {t("teamPage.chart.place.unplaced")}
                      </option>
                    </NativeSelect>
                  </li>
                )}
              </For>
            </ul>
            <section class="team-chart-preview" aria-label={t("teamPage.chart.preview.title")}>
              <h3 class="team-chart-preview-title">{t("teamPage.chart.preview.title")}</h3>
              <Show
                when={changes().length > 0}
                fallback={<p class="team-chart-note">{t("teamPage.chart.preview.none")}</p>}
              >
                <ul class="team-chart-preview-rows">
                  <For each={changes()} keyed={(change) => change.agentId}>
                    {(change) => (
                      <li class="team-chart-preview-row">
                        {t("teamPage.chart.preview.row", {
                          name: nameOf(change().agentId),
                          from: label(change().expected),
                          to: label(change().next),
                        })}
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </section>
            <Show when={failed()}>
              <p class="team-chart-note" role="alert" data-tone="error">
                {t("teamPage.chart.saveFailed")}
              </p>
            </Show>
            <div class="team-chart-editor-actions">
              <Button type="button" disabled={saving() || changes().length === 0} onClick={() => void submit()}>
                {saving() ? t("teamPage.chart.saving") : t("teamPage.chart.save")}
              </Button>
              <Button type="button" variant="outline" onClick={props.onClose}>
                {t("teamPage.chart.cancel")}
              </Button>
            </div>
          </>
        }
      >
        {(current) => (
          <>
            <section class="team-chart-conflict" role="alert" aria-label={t("teamPage.chart.conflict.title")}>
              <h3 class="team-chart-preview-title">{t("teamPage.chart.conflict.title")}</h3>
              <ul class="team-chart-preview-rows">
                <For each={changes()} keyed={(change) => change.agentId}>
                  {(change) => (
                    <li class="team-chart-preview-row">
                      {t("teamPage.chart.conflict.row", {
                        name: nameOf(change().agentId),
                        current: label(placementOf(current(), change().agentId)),
                        proposed: label(change().next),
                      })}
                    </li>
                  )}
                </For>
              </ul>
            </section>
            <div class="team-chart-editor-actions">
              <Button type="button" ref={restartButton} onClick={restart}>
                {t("teamPage.chart.conflict.restart")}
              </Button>
              <Button type="button" variant="outline" onClick={props.onClose}>
                {t("teamPage.chart.cancel")}
              </Button>
            </div>
          </>
        )}
      </Show>
    </fieldset>
  );
}

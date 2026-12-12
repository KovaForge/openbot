import type { TeamChartView } from "@openbot/ui/features/team/team-chart";
import { createSignal } from "solid-js";

const TEAM_VIEW_STORAGE_KEY = "openbot:team-view";

function readTeamView(): TeamChartView {
  try {
    return window.localStorage.getItem(TEAM_VIEW_STORAGE_KEY) === "list" ? "list" : "chart";
  } catch {
    return "chart";
  }
}

const [teamView, setTeamViewSignal] = createSignal<TeamChartView>(readTeamView());

export function useTeamView(): () => TeamChartView {
  return teamView;
}

export function setTeamView(view: TeamChartView): void {
  try {
    window.localStorage.setItem(TEAM_VIEW_STORAGE_KEY, view);
  } catch {
    setTeamViewSignal(view);
    return;
  }
  setTeamViewSignal(view);
}

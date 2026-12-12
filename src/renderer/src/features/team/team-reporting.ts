import type {
  AgentReportingChange,
  AgentReportingLine,
  AgentReportingLines,
  AgentReportingResult,
  ServerSummary,
} from "@openbot/contracts/ipc";
import { AGENT_REPORTING_CAPABILITY } from "@openbot/contracts/team-protocol/agent-reporting-v1";
import type { TeamChartSaveResult, TeamChartSource } from "@openbot/ui/features/team/team-chart";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { createScopeGuard } from "../../scope-lifetime";
import { serverCanAdminister, serverSupportsCapability } from "../servers/server-capabilities";
import { setTeamView, useTeamView } from "./team-chart-view";

export interface TeamReportingSource {
  server: () => ServerSummary | undefined;
  agentIds: () => readonly string[];
  read: (serverId: string | undefined) => Promise<AgentReportingLines>;
  save: (changes: AgentReportingChange[], serverId: string | undefined) => Promise<AgentReportingResult>;
}

type Loaded =
  | { serverId: string; status: "ready"; lines: readonly AgentReportingLine[] }
  | { serverId: string; status: "failed" };

const LOCAL_KEY = "local";

function sameLines(left: readonly AgentReportingLine[], right: readonly AgentReportingLine[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function createTeamReporting(source: TeamReportingSource): () => TeamChartSource {
  const [loaded, setLoaded] = createSignal<Loaded | null>(null);
  const [reload, setReload] = createSignal(0);
  const view = useTeamView();
  const isCurrent = createScopeGuard();
  const target = createMemo(() => {
    const server = source.server();
    if (!server) return null;
    if (server.kind === "local") return { key: LOCAL_KEY, serverId: undefined };
    if (server.state !== "online" || !serverSupportsCapability(server, AGENT_REPORTING_CAPABILITY)) return null;
    return { key: server.id, serverId: server.id };
  });
  const requestKey = createMemo(() => {
    const current = target();
    if (!current) return null;
    const server = source.server();
    return JSON.stringify([
      current.key,
      server?.connectionSequence ?? 0,
      server?.role,
      source.agentIds().toSorted(),
      reload(),
    ]);
  });
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  const load = (serverId: string | undefined, targetKey: string) => {
    const request = ++generation;
    void source.read(serverId).then(
      (result) => {
        if (!isCurrent() || request !== generation) return;
        const previous = untrack(loaded);
        if (previous?.status === "ready" && previous.serverId === targetKey && sameLines(previous.lines, result.lines))
          return;
        setLoaded({ serverId: targetKey, status: "ready", lines: result.lines });
      },
      () => {
        if (!isCurrent() || request !== generation) return;
        setLoaded({ serverId: targetKey, status: "failed" });
      },
    );
  };
  createEffect(requestKey, (key) => {
    const current = untrack(target);
    if (!key || !current) return;
    load(current.serverId, current.key);
  });
  const onFocus = () => {
    const current = untrack(target);
    if (current) load(current.serverId, current.key);
  };
  window.addEventListener("focus", onFocus);
  onCleanup(() => window.removeEventListener("focus", onFocus));
  const save = async (changes: AgentReportingChange[]): Promise<TeamChartSaveResult> => {
    const current = untrack(target);
    if (!current) return { status: "failed" };
    try {
      const result = await source.save(changes, current.serverId);
      if (isCurrent() && untrack(target)?.key === current.key) {
        setLoaded({ serverId: current.key, status: "ready", lines: result.lines });
        generation++;
      }
      return result;
    } catch {
      return { status: "failed" };
    }
  };
  return createMemo((): TeamChartSource => {
    const current = target();
    if (!current) return { kind: "unavailable" };
    const value = loaded();
    if (value?.serverId !== current.key) return { kind: "loading" };
    if (value.status === "failed") return { kind: "failed", retry: () => setReload((count) => count + 1) };
    const server = source.server();
    return {
      kind: "ready",
      lines: value.lines,
      canEdit: serverCanAdminister(server, AGENT_REPORTING_CAPABILITY),
      view: view(),
      setView: setTeamView,
      save,
    };
  });
}

import type { AgentBackupModelSettings, ServerSummary } from "@openbot/contracts/ipc";
import { AGENT_BACKUP_MODELS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-backup-models-v1";
import type { AgentProfile } from "@openbot/ui/data";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { createScopeGuard } from "../../scope-lifetime";
import { serverCanAdminister } from "../servers/server-capabilities";

type ReadBackups = (agentId: string, serverId: string) => Promise<AgentBackupModelSettings>;

interface LoadedBackups {
  serverId: string;
  byAgent: ReadonlyMap<string, AgentBackupModelSettings>;
}

export interface TeamBackupsSource {
  server: () => ServerSummary | undefined;
  agents: () => readonly AgentProfile[];
  read: ReadBackups;
}

const NO_AGENTS: ReadonlySet<string> = new Set();

export function createTeamBackups(source: TeamBackupsSource) {
  const [loaded, setLoaded] = createSignal<LoadedBackups | null>(null);
  const isCurrent = createScopeGuard();
  const readable = createMemo(() => {
    const server = source.server();
    if (server?.kind !== "remote" || server.state !== "online") return null;
    return serverCanAdminister(server, AGENT_BACKUP_MODELS_CAPABILITY) ? server : null;
  });
  const requestKey = createMemo(() => {
    const server = readable();
    if (!server) return null;
    const agents = source
      .agents()
      .map((agent) => [
        agent.id,
        agent.updatedAt ?? "",
        agent.provider,
        agent.model,
        agent.reasoningEffort ?? "",
        agent.providerAccountId ?? "",
      ]);
    return JSON.stringify([server.id, server.connectionSequence ?? 0, agents]);
  });
  let generation = 0;
  onCleanup(() => {
    generation++;
  });
  createEffect(requestKey, (key) => {
    const request = ++generation;
    const server = untrack(readable);
    if (!key || !server) return;
    const serverId = server.id;
    const agents = untrack(source.agents);
    void Promise.allSettled(agents.map((agent) => source.read(agent.id, serverId))).then((results) => {
      if (!isCurrent() || request !== generation) return;
      const byAgent = new Map<string, AgentBackupModelSettings>();
      results.forEach((result, index) => {
        const agent = agents[index];
        if (agent && result.status === "fulfilled") byAgent.set(agent.id, result.value);
      });
      setLoaded({ serverId, byAgent });
    });
  });
  const current = createMemo(() => {
    const server = source.server();
    if (server?.kind !== "remote" || !serverCanAdminister(server, AGENT_BACKUP_MODELS_CAPABILITY)) return null;
    const value = loaded();
    return value?.serverId === server.id ? value.byAgent : null;
  });
  const agents = createMemo((): AgentProfile[] => {
    const byAgent = current();
    return source.agents().map((agent) => {
      const settings = byAgent?.get(agent.id);
      if (!settings) return agent;
      const { backupModels: _backupModels, usageLimitReturn: _usageLimitReturn, ...rest } = agent;
      return {
        ...rest,
        ...(settings.backupModels ? { backupModels: settings.backupModels } : {}),
        ...(settings.usageLimitReturn ? { usageLimitReturn: settings.usageLimitReturn } : {}),
      };
    });
  });
  const unknown = createMemo((): ReadonlySet<string> => {
    if (source.server()?.kind !== "remote") return NO_AGENTS;
    const byAgent = current();
    return new Set(
      source
        .agents()
        .map((agent) => agent.id)
        .filter((id) => !byAgent?.has(id)),
    );
  });
  return { agents, unknown };
}

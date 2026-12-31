import {
  decodeApprovalsInboxListResponse,
  decodeChannelPage,
  decodeChannelSideThreads,
  decodeChannelSummaries,
  IPC_ENDPOINTS,
  isAccountUsage,
} from "@openbot/contracts/ipc";
import { ipcRenderer } from "electron";
import { decodeAccountUsageFromMain, decodeAgentRuntimeSnapshot, decodeAgents } from "./agent-decoding";
import { decodeAgentSyncChangedEvent, decodeScopedAgentEvent } from "./agent-event-decoding";
import type { DecisionBridge } from "./blood-mission-decisions";
import type { MissionBridge } from "./blood-mission-feed";

export function missionBridge(serverId: string): MissionBridge {
  const endpoints = IPC_ENDPOINTS.agent;
  const scope = { serverId, payload: null };
  return {
    readAgents: () => ipcRenderer.invoke(endpoints.listAgents.channel, scope).then(decodeAgents),
    readChannels: async () => {
      const channels = await ipcRenderer.invoke(endpoints.listChannels.channel, scope).then(decodeChannelSummaries);
      const active = channels.filter((channel) => !channel.archived);
      const parentIds = new Set(active.map((channel) => channel.id));
      const threads = await ipcRenderer
        .invoke(endpoints.listChannelThreads.channel, scope)
        .then(decodeChannelSideThreads)
        .catch(() => []);
      return [
        ...active,
        ...threads
          .filter((thread) => !thread.archived && parentIds.has(thread.parentChannelId))
          .map((thread) => ({ ...thread, name: thread.title })),
      ];
    },
    readChannel: (channelId) =>
      ipcRenderer.invoke(endpoints.readChannel.channel, { serverId, payload: { channelId } }).then(decodeChannelPage),
    readRuntime: () => ipcRenderer.invoke(endpoints.getRuntimeSnapshot.channel, scope).then(decodeAgentRuntimeSnapshot),
    readUsage: () =>
      ipcRenderer.invoke(endpoints.getUsage.channel, { serverId, payload: null }).then(decodeAccountUsageFromMain),
    onEvent: (listener) => {
      function receive(_event: unknown, value: unknown): void {
        let decoded: ReturnType<typeof decodeScopedAgentEvent>;
        try {
          decoded = decodeScopedAgentEvent(value);
        } catch {
          return;
        }
        if (decoded.serverId !== serverId) return;
        if (decoded.event.type === "usage-changed" && !isAccountUsage(decoded.event.usage)) return;
        listener(decoded);
      }
      ipcRenderer.on(endpoints.scopedEvent.channel, receive);
      return () => ipcRenderer.removeListener(endpoints.scopedEvent.channel, receive);
    },
    onRosterChange: (listener) => {
      function receive(_event: unknown, value: unknown): void {
        let decoded: ReturnType<typeof decodeAgentSyncChangedEvent>;
        try {
          decoded = decodeAgentSyncChangedEvent(value);
        } catch {
          return;
        }
        if (decoded.serverId === serverId) listener(decoded.serverId, decoded.name);
      }
      ipcRenderer.on(endpoints.syncChanged.channel, receive);
      return () => ipcRenderer.removeListener(endpoints.syncChanged.channel, receive);
    },
  };
}

export function decisionBridge(serverId: string): DecisionBridge {
  const base = missionBridge(serverId);
  const endpoints = IPC_ENDPOINTS.agent;
  return {
    readRuntime: base.readRuntime,
    readInbox: () =>
      ipcRenderer
        .invoke(endpoints.listApprovalsInbox.channel, { serverId, payload: null })
        .then((value: unknown) => decodeApprovalsInboxListResponse(value).items),
    onEvent: base.onEvent,
    onInboxChange: (listener) => base.onRosterChange((_server, _name) => listener()),
  };
}

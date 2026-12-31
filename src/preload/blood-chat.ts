import type { BloodChatApi } from "@openbot/contracts/blood-chat";
import { IPC_ENDPOINTS, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { contextBridge, ipcRenderer } from "electron";
import { decodeScopedAgentEvent } from "./agent-event-decoding";
import { allowedEvent } from "./blood-chat-events";
import { missionBridge } from "./blood-mission-bridge";
import { subscribeMissionState } from "./blood-mission-feed";
import { decodeConversationPageFromMain, decodeReadState, decodeReceipt } from "./conversation-decoding";

const query = new URLSearchParams(window.location.search);
const serverId = query.get("server") ?? LOCAL_SERVER_ID;
const agentId = query.get("agent") ?? "";
let stopMissionState: (() => void) | undefined;

const api: BloodChatApi = {
  agentId,
  serverId,
  readPage: (anchor, limit) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.agent.readConversationPage.channel, { serverId, payload: { agentId, anchor, limit } })
      .then(decodeConversationPageFromMain),
  send: (text, clientMessageId) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.agent.sendMessage.channel, { serverId, payload: { agentId, text, clientMessageId } })
      .then(decodeReceipt),
  markRead: (throughMessageId) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.agent.markConversationRead.channel, {
        serverId,
        payload: { agentId, throughMessageId },
      })
      .then(decodeReadState),
  onEvent: (listener) => {
    ipcRenderer.on(IPC_ENDPOINTS.agent.scopedEvent.channel, (_event, value: unknown) => {
      const scoped = decodeScopedAgentEvent(value);
      if (scoped.serverId === serverId && allowedEvent(scoped.event, agentId)) listener(scoped.event);
    });
  },
  onMissionState: (listener) => {
    stopMissionState?.();
    const stop = subscribeMissionState(missionBridge(serverId), serverId, agentId, listener);
    stopMissionState = stop;
    return () => {
      if (stopMissionState !== stop) return;
      stop();
      stopMissionState = undefined;
    };
  },
};

contextBridge.exposeInMainWorld("bloodChat", api);

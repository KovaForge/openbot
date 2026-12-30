import type { BloodChatApi } from "@openbot/contracts/blood-chat";
import { type AgentEvent, IPC_ENDPOINTS, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { contextBridge, ipcRenderer } from "electron";
import { decodeScopedAgentEvent } from "./agent-event-decoding";
import { decodeConversationPageFromMain, decodeReadState, decodeReceipt } from "./conversation-decoding";

const query = new URLSearchParams(window.location.search);
const serverId = query.get("server") ?? LOCAL_SERVER_ID;
const agentId = query.get("agent") ?? "";

function eventAgentId(event: AgentEvent): string | null {
  if ("agentId" in event) return event.agentId ?? null;
  if (event.type === "conversation") return event.snapshot.agentId;
  if (event.type === "conversation-page") return event.page.agentId;
  if (event.type === "approval") return event.approval.agentId;
  if (event.type === "browser-takeover-requested") return event.request.agentId;
  return null;
}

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
      if (scoped.serverId === serverId && eventAgentId(scoped.event) === agentId) listener(scoped.event);
    });
  },
};

contextBridge.exposeInMainWorld("bloodChat", api);

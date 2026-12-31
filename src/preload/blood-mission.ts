import {
  BLOOD_OUTCOMES_CHANNEL,
  type BloodDecision,
  type BloodMissionApi,
  type BloodMissionState,
} from "@openbot/contracts/blood-chat";
import { decodeChannel, decodeChannelPage, IPC_ENDPOINTS, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { contextBridge, ipcRenderer } from "electron";
import { decodeScopedAgentEvent } from "./agent-event-decoding";
import { missionPageEvent } from "./blood-chat-events";
import { decisionBridge, missionBridge } from "./blood-mission-bridge";
import { subscribeDecisions } from "./blood-mission-decisions";
import { subscribeMissionState } from "./blood-mission-feed";
import { decodeConversationPageFromMain, decodeReadState, decodeReceipt } from "./conversation-decoding";
import { decodeServers } from "./team-decoding";

// Blood Mode is on unless the user switched it off. Marking the root before the page parses
// keeps the other look from ever painting.
if (window.localStorage.getItem("openbot:blood-mission:blood") === "off") {
  const mark = new MutationObserver(() => {
    if (!document.documentElement) return;
    document.documentElement.setAttribute("data-plain", "");
    mark.disconnect();
  });
  mark.observe(document, { childList: true });
}

const query = new URLSearchParams(window.location.search);
const serverId = query.get("server") ?? LOCAL_SERVER_ID;
const agent = IPC_ENDPOINTS.agent;

function invoke<Result>(channel: string, payload: object, decode: (value: unknown) => Result): Promise<Result> {
  return ipcRenderer.invoke(channel, { serverId, payload }).then(decode);
}

let decisionListener: ((decisions: BloodDecision[]) => void) | undefined;
let stopDecisions: (() => void) | undefined;

function ignore(): void {}

function startDecisions(): void {
  stopDecisions?.();
  stopDecisions = decisionListener && subscribeDecisions(decisionBridge(serverId), decisionListener);
}

let stateListener: ((state: BloodMissionState) => void) | undefined;
let stopFeed: (() => void) | undefined;

/** The feed reads a complete snapshot when it starts, so a reconnect restarts it. */
function startFeed(): void {
  stopFeed?.();
  stopFeed = stateListener && subscribeMissionState(missionBridge(serverId), serverId, "", stateListener);
}

const api: BloodMissionApi = {
  agentId: query.get("agent") ?? "",
  onDecisions: (listener) => {
    decisionListener = listener;
    startDecisions();
  },
  respondApproval: (requestId, decision) => invoke(agent.respondToApproval.channel, { requestId, decision }, ignore),
  respondPrompt: (requestId, answers) => invoke(agent.respondToPrompt.channel, { requestId, answers }, ignore),
  resolveInbox: (id, status) => invoke(agent.resolveApprovalInboxItem.channel, { id, status }, ignore),
  readOutcomes: () => ipcRenderer.invoke(BLOOD_OUTCOMES_CHANNEL),
  serverId,
  onState: (listener) => {
    stateListener = listener;
    startFeed();
  },
  onConnection: (listener) => {
    let connected: boolean | undefined;
    let pushed = false;
    const apply = (value: unknown) => {
      const server = decodeServers(value).find((item) => item.id === serverId);
      const next = server?.state === "online";
      if (next === connected) return;
      const reconnected = connected === false && next;
      connected = next;
      if (reconnected) {
        startFeed();
        startDecisions();
      }
      listener(next);
    };
    ipcRenderer.on(IPC_ENDPOINTS.servers.event.channel, (_event, value: unknown) => {
      pushed = true;
      apply(value);
    });
    void ipcRenderer.invoke(IPC_ENDPOINTS.servers.list.channel).then((value: unknown) => {
      if (!pushed) apply(value);
    });
  },
  onEvent: (listener) => {
    ipcRenderer.on(agent.scopedEvent.channel, (_event, value: unknown) => {
      const scoped = decodeScopedAgentEvent(value);
      if (scoped.serverId === serverId && missionPageEvent(scoped.event)) listener(scoped.event);
    });
  },
  readDirect: (agentId, anchor, limit) =>
    invoke(agent.readConversationPage.channel, { agentId, anchor, limit }, decodeConversationPageFromMain),
  sendDirect: (agentId, text, clientMessageId) =>
    invoke(agent.sendMessage.channel, { agentId, text, clientMessageId }, decodeReceipt),
  markDirectRead: (agentId, throughMessageId) =>
    invoke(agent.markConversationRead.channel, { agentId, throughMessageId }, decodeReadState),
  readChannel: (channelId, beforeSequence) =>
    invoke(agent.readChannel.channel, { channelId, beforeSequence }, decodeChannelPage),
  sendChannel: (channelId, text, operationId) =>
    invoke(
      agent.channelCommand.channel,
      {
        type: "send",
        operationId,
        channelId,
        text,
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      },
      decodeChannel,
    ).then(() => undefined),
  markChannelRead: (channelId, throughSequence, operationId) =>
    invoke(agent.channelCommand.channel, { type: "read", operationId, channelId, throughSequence }, decodeChannel).then(
      () => undefined,
    ),
};

contextBridge.exposeInMainWorld("bloodMission", api);

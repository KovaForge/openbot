import {
  BLOOD_OUTCOMES_CHANNEL,
  type BloodDecision,
  type BloodMissionApi,
  type BloodMissionState,
} from "@openbot/contracts/blood-chat";
import {
  decodeChannel,
  decodeChannelPage,
  decodeChannelSideThreads,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { contextBridge, ipcRenderer } from "electron";
import { decodeAgentModels } from "./agent-decoding";
import { decodeScopedAgentEvent } from "./agent-event-decoding";
import { missionPageEvent } from "./blood-chat-events";
import { decisionBridge, missionBridge } from "./blood-mission-bridge";
import { subscribeDecisions } from "./blood-mission-decisions";
import { subscribeMissionState } from "./blood-mission-feed";
import {
  decodeAgentTasks,
  decodeAttachments,
  decodeConversationPageFromMain,
  decodeConversationSearchPageFromMain,
  decodeReadState,
  decodeReceipt,
  decodeTaskConversation,
} from "./conversation-decoding";
import { decodeServers, decodeTeamMembers } from "./team-decoding";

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
  interrupt: (agentId, turnId) => invoke(agent.interrupt.channel, { agentId, turnId }, ignore),
  stopChannelTask: (channelId, taskId, operationId) =>
    invoke(
      agent.channelCommand.channel,
      { type: "stop", operationId, channelId, taskId, recipientAgentId: null },
      ignore,
    ),
  chooseAttachments: () =>
    invoke(IPC_ENDPOINTS.agentAttachments.chooseAttachments.channel, { filter: "all" }, decodeAttachments),
  importAttachments: (files) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.agentAttachments.importAttachmentData.channel, { serverId, payload: files })
      .then(decodeAttachments),
  discardAttachment: (id) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.agentAttachments.discardDraftAttachment.channel, { serverId, payload: id })
      .then(ignore),
  openAttachment: (attachmentId, name) =>
    invoke(IPC_ENDPOINTS.agentAttachments.openAttachment.channel, { attachmentId, action: "open", name }, ignore),
  transcribe: (audio) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.voice.transcribe.channel, { audio })
      .then((value: unknown) => (isDynamicRecord(value) && isString(value.text) ? value.text : "")),
  listModels: () => ipcRenderer.invoke(agent.listModels.channel, { serverId, payload: null }).then(decodeAgentModels),
  setModel: (agentId, model, effort) =>
    invoke(
      agent.updateAgent.channel,
      { agentId, provider: model.provider, model: model.id, reasoningEffort: effort },
      ignore,
    ),
  listTasks: (agentId) =>
    ipcRenderer
      .invoke(agent.listTasks.channel, { serverId, payload: agentId })
      .then((value: unknown) => decodeAgentTasks(value).tasks),
  readTask: (agentId, taskId) => invoke(agent.readTask.channel, { agentId, taskId }, decodeTaskConversation),
  listSideThreads: () =>
    ipcRenderer.invoke(agent.listChannelThreads.channel, { serverId, payload: null }).then(decodeChannelSideThreads),
  search: (text, agentId) =>
    invoke(
      agent.searchConversationMessages.channel,
      { query: text, limit: 30, ...(agentId ? { agentId } : {}) },
      decodeConversationSearchPageFromMain,
    ),
  openUrl: (url) => ipcRenderer.invoke(IPC_ENDPOINTS.app.openUrl.channel, url).then(ignore),
  serverId,
  onState: (listener) => {
    stateListener = listener;
    startFeed();
  },
  reader: async () => {
    const server = decodeServers(await ipcRenderer.invoke(IPC_ENDPOINTS.servers.list.channel)).find(
      (item) => item.id === serverId,
    );
    const onOwnComputer = server?.kind === "local" || server?.thisComputer === true;
    if (server?.memberId || serverId !== LOCAL_SERVER_ID) return { memberId: server?.memberId ?? null, onOwnComputer };
    const members = decodeTeamMembers(await ipcRenderer.invoke(IPC_ENDPOINTS.host.listMembers.channel));
    return { memberId: members.find((member) => member.role === "owner")?.id ?? null, onOwnComputer };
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
  sendDirect: (agentId, text, clientMessageId, extra) =>
    invoke(agent.sendMessage.channel, { agentId, text, clientMessageId, ...extra }, decodeReceipt),
  markDirectRead: (agentId, throughMessageId) =>
    invoke(agent.markConversationRead.channel, { agentId, throughMessageId }, decodeReadState),
  readChannel: (channelId, beforeSequence) =>
    invoke(agent.readChannel.channel, { channelId, beforeSequence }, decodeChannelPage),
  sendChannel: (channelId, text, operationId, attachmentDraftIds = []) =>
    invoke(
      agent.channelCommand.channel,
      {
        type: "send",
        operationId,
        channelId,
        text,
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds,
      },
      decodeChannel,
    ).then(() => undefined),
  markChannelRead: (channelId, throughSequence, operationId) =>
    invoke(agent.channelCommand.channel, { type: "read", operationId, channelId, throughSequence }, decodeChannel).then(
      () => undefined,
    ),
};

contextBridge.exposeInMainWorld("bloodMission", api);

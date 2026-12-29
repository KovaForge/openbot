import type { ServerSummary } from "@openbot/contracts/ipc";
import { conversationModesSource } from "./conversation-modes-source";

export function desktopConversationModes(server: ServerSummary | undefined) {
  return conversationModesSource({
    server,
    readFreeReset: (serverId) => window.openbot.hostAdmin.getFreeResetMode(serverId),
    readChannelFamilies: (channelId) => window.openbot.agent.channelModelFamilies(channelId, server?.id),
    onEvent: (listener) => window.openbot.agent.onEvent(listener),
  });
}

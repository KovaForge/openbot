import type { ChannelModelFamilyStatus, FreeResetModeStatus, ServerSummary } from "@openbot/contracts/ipc";
import { serverCanAdminister, serverSupportsCapability } from "../servers/server-capabilities";
import type { ConversationModesSource } from "./conversation-types";

const MODE_EVENTS: ReadonlySet<string> = new Set([
  "free-reset-mode-changed",
  "channels-changed",
  "agents-changed",
  "status",
  "usage-limit-reached",
  "provider-accounts-changed",
]);

export function conversationModesSource(options: {
  server: ServerSummary | undefined;
  readFreeReset: (serverId: string) => Promise<FreeResetModeStatus>;
  readChannelFamilies: ((channelId: string) => Promise<ChannelModelFamilyStatus>) | undefined;
  onEvent: (listener: (event: { type: string }) => void) => () => void;
}): ConversationModesSource | undefined {
  const { server, readFreeReset, readChannelFamilies, onEvent } = options;
  if (!server) return undefined;
  const readsFreeReset = serverCanAdminister(server, "free-reset-mode-v1");
  const readsFamilies = serverSupportsCapability(server, "channel-model-families-status-v1");
  return {
    key: `${server.id}:${readsFreeReset}:${readsFamilies}`,
    freeReset: async () => (readsFreeReset ? readFreeReset(server.id) : null),
    channelFamilies: async (channelId) =>
      readsFamilies && readChannelFamilies ? readChannelFamilies(channelId) : null,
    subscribe: (changed) =>
      onEvent((event) => {
        if (MODE_EVENTS.has(event.type)) changed();
      }),
  };
}

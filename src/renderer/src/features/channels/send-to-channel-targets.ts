import type { SendToChannelTargets } from "../conversation/send-to-channel";
import type { ChannelsController } from "./channels-controller";

export function sendToChannelTargets(
  channels: ChannelsController,
  onSent: (channelId: string) => void,
): SendToChannelTargets | undefined {
  if (!channels.supported()) return;
  const open = channels.state.channels.filter((channel) => !channel.archived);
  if (open.length === 0) return;
  return {
    channels: open.map((channel) => ({ id: channel.id, name: channel.name })),
    onSend: async (channelId, text, operationId) => {
      await channels.send({
        type: "send",
        operationId,
        channelId,
        text,
        recipientAgentId: null,
        replyToMessageId: null,
        attachmentDraftIds: [],
      });
      onSent(channelId);
    },
  };
}

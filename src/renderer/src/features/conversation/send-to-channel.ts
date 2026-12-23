export interface SendToChannelTargets {
  channels: { id: string; name: string }[];
  onSend: (channelId: string, text: string, operationId: string) => Promise<void>;
}

export interface SendToChannelRequest {
  channelId: string;
  channelName: string;
  text: string;
}

export function forwardedMessageText(note: string, message: string): string {
  return [note.trim(), message.trim()].filter(Boolean).join("\n\n");
}

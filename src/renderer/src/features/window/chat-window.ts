import type { ChannelWindowTarget, ChatWindowTarget } from "@openbot/contracts/ipc";

export function readAgentWindowTarget(search: string, window: "chat" | "game"): ChatWindowTarget | null {
  const query = new URLSearchParams(search);
  const serverId = query.get("server");
  const agentId = query.get("agent");
  if (query.get("window") !== window || !serverId || !agentId) return null;
  return { serverId, agentId };
}

export function readChannelWindowTarget(search: string): ChannelWindowTarget | null {
  const query = new URLSearchParams(search);
  const serverId = query.get("server");
  const channelId = query.get("channel");
  if (query.get("window") !== "channel" || !serverId || !channelId) return null;
  return { serverId, channelId };
}

export function readServerWindowTarget(search: string, window: "email" | "dashboard"): { serverId: string } | null {
  const query = new URLSearchParams(search);
  const serverId = query.get("server");
  if (query.get("window") !== window || !serverId) return null;
  return { serverId };
}

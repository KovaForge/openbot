import type { ServerSummary } from "@openbot/contracts/ipc";

export interface BloodConnectionUpdate {
  online: boolean;
  reconnected: boolean;
}

export type BloodServerConnection = Pick<ServerSummary, "id" | "state" | "connectionSequence">;

export function createBloodConnectionTracker(serverId: string) {
  let connected: boolean | undefined;
  let sequence: number | undefined;

  return (servers: readonly BloodServerConnection[]): BloodConnectionUpdate | null => {
    const server = servers.find((item) => item.id === serverId);
    const online = server?.state === "online";
    const nextSequence = online ? (server?.connectionSequence ?? 0) : undefined;
    const reconnected =
      online &&
      (connected === false || (sequence !== undefined && nextSequence !== undefined && nextSequence !== sequence));
    if (online === connected && !reconnected) return null;
    connected = online;
    if (nextSequence !== undefined) sequence = nextSequence;
    return { online, reconnected };
  };
}

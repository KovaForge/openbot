import { isEmailAddress } from "@openbot/contracts/ipc";
import type { ClientComputerInfo } from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  TEAM_COMPUTERS_LIMITS,
  type TeamComputersSnapshot,
  type TeamServerComputer,
  type TeamServerComputerPlatform,
  type TeamSharedComputer,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import type { SeenClientComputer } from "./client-computer-seen-store";
import { machineHashesMatch } from "./machine-identity";
import type { ParsedTailscaleStatus } from "./tailscale-status";

export interface TeamComputersViewer {
  memberId: string;
  isOwner: boolean;
}

export interface TeamComputersMember {
  id: string;
  serverDisplayName?: string | null;
  name?: string | null;
  username: string;
}

export interface TeamComputersDependencies {
  onlineComputers(): { memberId: string; computer: ClientComputerInfo; machineHash?: string | null }[];
  seenComputers(): SeenClientComputer[];
  listMembers(): readonly TeamComputersMember[];
  serverName(): string;
  serverPlatform(): NodeJS.Platform;
  serverComputerId(): string | null;
  serverMachineHash?(): string | null | Promise<string | null>;
  readTailscale(): Promise<ParsedTailscaleStatus | null>;
}

function serverPlatformFor(platform: NodeJS.Platform): TeamServerComputerPlatform {
  if (platform === "linux" || platform === "win32" || platform === "darwin") return platform;
  return "other";
}

function isEmailLike(value: string): boolean {
  return isEmailAddress(value);
}

function safeMemberLabel(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || isEmailLike(trimmed)) return null;
  return trimmed.slice(0, TEAM_COMPUTERS_LIMITS.memberName);
}

function memberDisplayName(members: Map<string, TeamComputersMember>, memberId: string): string {
  const member = members.get(memberId);
  return (
    safeMemberLabel(member?.serverDisplayName) ??
    safeMemberLabel(member?.name) ??
    safeMemberLabel(member?.username) ??
    ""
  );
}

function entryKey(memberId: string, computerId: string): string {
  return JSON.stringify([memberId, computerId]);
}

function sanitizeComputerName(name: string): string {
  return name.slice(0, TEAM_COMPUTERS_LIMITS.name);
}

function preferServerEntry(left: TeamSharedComputer, right: TeamSharedComputer): number {
  if (left.isOwn !== right.isOwn) return left.isOwn ? -1 : 1;
  if (left.online !== right.online) return left.online ? -1 : 1;
  return 0;
}

export class TeamComputersService {
  readonly #deps: TeamComputersDependencies;

  constructor(deps: TeamComputersDependencies) {
    this.#deps = deps;
  }

  async read(viewer: TeamComputersViewer): Promise<TeamComputersSnapshot> {
    const members = new Map(this.#deps.listMembers().map((member) => [member.id, member]));
    const serverComputerId = this.#deps.serverComputerId();
    const serverMachineHash = this.#deps.serverMachineHash ? await this.#deps.serverMachineHash() : null;
    const entries = new Map<string, { entry: TeamSharedComputer; isServer: boolean }>();

    for (const { memberId, computer, machineHash } of this.#deps.onlineComputers()) {
      if (!viewer.isOwner && memberId !== viewer.memberId) continue;
      const isOwn = memberId === viewer.memberId;
      const isServer = Boolean(
        (serverComputerId && computer.id === serverComputerId) || machineHashesMatch(machineHash, serverMachineHash),
      );
      entries.set(entryKey(memberId, computer.id), {
        isServer,
        entry: {
          id: computer.id,
          memberId,
          memberName: memberDisplayName(members, memberId),
          name: sanitizeComputerName(computer.name),
          platform: computer.platform,
          online: true,
          lastSeenAt: null,
          access: computer.access,
          isOwn,
          ...(isOwn ? { computerUse: computer.computerUse === true } : {}),
        },
      });
    }

    for (const seen of this.#deps.seenComputers()) {
      if (!viewer.isOwner && seen.memberId !== viewer.memberId) continue;
      if (!members.has(seen.memberId)) continue;
      const key = entryKey(seen.memberId, seen.computerId);
      if (entries.has(key)) continue;
      const isOwn = seen.memberId === viewer.memberId;
      const isServer = Boolean(
        (serverComputerId && seen.computerId === serverComputerId) || seen.isServerMachine === true,
      );
      entries.set(key, {
        isServer,
        entry: {
          id: seen.computerId,
          memberId: seen.memberId,
          memberName: memberDisplayName(members, seen.memberId),
          name: sanitizeComputerName(seen.name),
          platform: seen.platform,
          online: false,
          lastSeenAt: seen.lastSeenAt,
          access: seen.access,
          isOwn,
          ...(isOwn && typeof seen.computerUse === "boolean" ? { computerUse: seen.computerUse } : {}),
        },
      });
    }

    const tailscale = viewer.isOwner ? await this.#deps.readTailscale() : null;
    const server: TeamServerComputer = {
      name: sanitizeComputerName(this.#deps.serverName()),
      platform: serverPlatformFor(this.#deps.serverPlatform()),
      online: true,
      sharedComputerId: null,
      ...(tailscale?.self ? { tailscaleName: tailscale.self.name } : {}),
      ...(tailscale?.self?.address ? { tailscaleIp: tailscale.self.address } : {}),
    };

    const serverMatches: TeamSharedComputer[] = [];
    const shared: TeamSharedComputer[] = [];
    for (const { entry, isServer } of entries.values()) {
      if (isServer) {
        serverMatches.push(entry);
        continue;
      }
      shared.push(entry);
    }

    serverMatches.sort(preferServerEntry);
    const mergedServer = serverMatches[0];
    if (mergedServer) {
      server.sharedComputerId = mergedServer.id;
      server.sharedOnline = mergedServer.online;
      server.lastSeenAt = mergedServer.lastSeenAt;
      server.name = mergedServer.name;
      server.platform = mergedServer.platform;
      server.memberId = mergedServer.memberId;
      server.memberName = mergedServer.memberName;
      server.access = mergedServer.access;
      server.isOwn = mergedServer.isOwn;
      if (mergedServer.isOwn && mergedServer.computerUse !== undefined) server.computerUse = mergedServer.computerUse;
    }

    shared.sort((left, right) => {
      if (left.online !== right.online) return left.online ? -1 : 1;
      if (left.isOwn !== right.isOwn) return left.isOwn ? -1 : 1;
      return left.name.localeCompare(right.name);
    });

    const trimmedShared = shared.slice(0, TEAM_COMPUTERS_LIMITS.shared);
    if (!viewer.isOwner || !tailscale || tailscale.peers.length === 0) {
      return { server, shared: trimmedShared };
    }
    return {
      server,
      shared: trimmedShared,
      network: tailscale.peers.slice(0, TEAM_COMPUTERS_LIMITS.network),
    };
  }
}

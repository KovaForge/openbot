import { isEmailAddress } from "@openbot/contracts/ipc";
import type { ClientComputerInfo } from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  type SetComputerSharingPolicyInput,
  TEAM_COMPUTERS_LIMITS,
  type TeamComputerAgentOption,
  type TeamComputerPlatform,
  type TeamComputersSnapshot,
  type TeamComputerUsageEntry,
  type TeamNetworkDevice,
  type TeamServerComputer,
  type TeamServerComputerPlatform,
  type TeamSharedComputer,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import type { SeenClientComputer } from "./client-computer-seen-store";
import { machineHashesMatch } from "./machine-identity";
import type { ParsedTailscaleStatus, TailscaleNodeIdentity } from "./tailscale-status";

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

export interface TeamComputersPolicyHooks {
  shareWithOwner(ownerMemberId: string, computerId: string): boolean;
  continueAgentIds?(ownerMemberId: string, computerId: string): string[];
  availableAgents?(memberId: string): TeamComputerAgentOption[];
  setShareWithOwner(ownerMemberId: string, computerId: string, shareWithOwner: boolean): void;
  setPolicy?(
    ownerMemberId: string,
    computerId: string,
    shareWithOwner: boolean,
    continueAgentIds?: readonly string[],
  ): void;
  recentUsage(ownerMemberId: string, computerId: string): TeamComputerUsageEntry[];
}

export interface TeamComputersDependencies {
  onlineComputers(): {
    memberId: string;
    computer: ClientComputerInfo;
    machineHash?: string | null;
    hostName?: string | null;
    tailscaleIps?: readonly string[];
  }[];
  seenComputers(): SeenClientComputer[];
  listMembers(): readonly TeamComputersMember[];
  serverName(): string;
  serverPlatform(): NodeJS.Platform;
  serverComputerId(): string | null;
  serverMachineHash?(): string | null | Promise<string | null>;
  readTailscale(): Promise<ParsedTailscaleStatus | null>;
  policy?: TeamComputersPolicyHooks;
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

function preferServerEntry(left: { entry: TeamSharedComputer }, right: { entry: TeamSharedComputer }): number {
  if (left.entry.isOwn !== right.entry.isOwn) return left.entry.isOwn ? -1 : 1;
  if (left.entry.online !== right.entry.online) return left.entry.online ? -1 : 1;
  return 0;
}

const GENERIC_HOSTNAMES = new Set(["", "localhost", "localhost.localdomain"]);
const TAILSCALE_DOMAIN_RE = /\.tail[0-9a-z-]*\.ts\.net$/iu;
const LOCAL_DOMAIN_RE = /(?:\.ts\.net|\.local|\.lan|\.home\.arpa)$/iu;

function normalizeMatchHostname(value: string | null | undefined): string | null {
  if (!value) return null;
  let normalized = value.trim().toLowerCase().replace(/\.+$/u, "");
  if (!normalized || GENERIC_HOSTNAMES.has(normalized)) return null;
  if (TAILSCALE_DOMAIN_RE.test(normalized)) {
    normalized = normalized.replace(TAILSCALE_DOMAIN_RE, "");
  } else if (LOCAL_DOMAIN_RE.test(normalized)) {
    normalized = normalized.replace(LOCAL_DOMAIN_RE, "");
  } else if (!/\s/u.test(normalized) && normalized.includes(".")) {
    normalized = normalized.split(".")[0] ?? "";
  }
  normalized = normalized.replace(/\.+$/u, "").trim();
  if (!normalized || GENERIC_HOSTNAMES.has(normalized)) return null;
  return normalized;
}

function normalizeIpKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/u, "");
  return normalized || null;
}

function platformsCompatible(peerPlatform: TeamComputerPlatform, targetPlatform: TeamServerComputerPlatform): boolean {
  return peerPlatform === "other" || peerPlatform === targetPlatform;
}

interface PeerMatchCandidate {
  peer: TeamNetworkDevice;
  ips: Set<string>;
  names: Set<string>;
}

function buildPeerCandidate(peer: TeamNetworkDevice, identity: TailscaleNodeIdentity | undefined): PeerMatchCandidate {
  const ips = new Set<string>();
  for (const rawIp of [...(identity?.ips ?? []), peer.address]) {
    const key = normalizeIpKey(rawIp);
    if (key) ips.add(key);
  }
  const names = new Set<string>();
  for (const rawName of [identity?.hostName, identity?.dnsName, peer.name]) {
    const key = normalizeMatchHostname(rawName);
    if (key) names.add(key);
  }
  return { peer, ips, names };
}

function preferPeerMatch(
  left: PeerMatchCandidate,
  right: PeerMatchCandidate,
  targetPlatform: TeamServerComputerPlatform,
): number {
  if (left.peer.online !== right.peer.online) return left.peer.online ? -1 : 1;
  const leftExact = left.peer.platform === targetPlatform;
  const rightExact = right.peer.platform === targetPlatform;
  if (leftExact !== rightExact) return leftExact ? -1 : 1;
  return 0;
}

function findMatchingPeer(
  candidates: readonly PeerMatchCandidate[],
  target: {
    platform: TeamServerComputerPlatform;
    ips: readonly (string | null | undefined)[];
    hostNames: readonly (string | null | undefined)[];
    displayName: string;
  },
): TeamNetworkDevice | null {
  const targetIps = new Set<string>();
  for (const rawIp of target.ips) {
    const key = normalizeIpKey(rawIp);
    if (key) targetIps.add(key);
  }
  if (targetIps.size > 0) {
    const ipMatches = candidates
      .filter((candidate) => [...targetIps].some((ip) => candidate.ips.has(ip)))
      .sort((left, right) => preferPeerMatch(left, right, target.platform));
    if (ipMatches[0]) return ipMatches[0].peer;
  }
  const hostKeys = new Set<string>();
  for (const rawHost of target.hostNames) {
    const key = normalizeMatchHostname(rawHost);
    if (key) hostKeys.add(key);
  }
  if (hostKeys.size > 0) {
    const hostMatches = candidates
      .filter(
        (candidate) =>
          platformsCompatible(candidate.peer.platform, target.platform) &&
          [...hostKeys].some((key) => candidate.names.has(key)),
      )
      .sort((left, right) => preferPeerMatch(left, right, target.platform));
    if (hostMatches[0]) return hostMatches[0].peer;
  }
  const nameKey = normalizeMatchHostname(target.displayName);
  if (nameKey) {
    const nameMatches = candidates
      .filter(
        (candidate) => platformsCompatible(candidate.peer.platform, target.platform) && candidate.names.has(nameKey),
      )
      .sort((left, right) => preferPeerMatch(left, right, target.platform));
    if (nameMatches[0]) return nameMatches[0].peer;
  }
  return null;
}

interface InternalComputerEntry {
  entry: TeamSharedComputer;
  isServer: boolean;
  hostName: string | null;
  tailscaleIps: readonly string[];
}

export class TeamComputersService {
  readonly #deps: TeamComputersDependencies;

  constructor(deps: TeamComputersDependencies) {
    this.#deps = deps;
  }

  hasComputer(memberId: string, computerId: string): boolean {
    if (this.#deps.onlineComputers().some((entry) => entry.memberId === memberId && entry.computer.id === computerId))
      return true;
    return this.#deps.seenComputers().some((entry) => entry.memberId === memberId && entry.computerId === computerId);
  }

  setPolicy(viewer: TeamComputersViewer, input: SetComputerSharingPolicyInput): boolean {
    if (!this.#deps.policy || !this.hasComputer(viewer.memberId, input.computerId)) return false;
    if (this.#deps.policy.setPolicy) {
      const allowedAgents = this.#deps.policy.availableAgents
        ? new Set(this.#deps.policy.availableAgents(viewer.memberId).map((agent) => agent.id))
        : null;
      const filteredAgents =
        input.continueAgentIds === undefined
          ? undefined
          : allowedAgents
            ? input.continueAgentIds.filter((id) => allowedAgents.has(id))
            : input.continueAgentIds;
      this.#deps.policy.setPolicy(viewer.memberId, input.computerId, input.shareWithOwner, filteredAgents);
      return true;
    }
    this.#deps.policy.setShareWithOwner(viewer.memberId, input.computerId, input.shareWithOwner);
    return true;
  }

  async read(viewer: TeamComputersViewer): Promise<TeamComputersSnapshot> {
    const members = new Map(this.#deps.listMembers().map((member) => [member.id, member]));
    const serverComputerId = this.#deps.serverComputerId();
    const serverMachineHash = this.#deps.serverMachineHash ? await this.#deps.serverMachineHash() : null;
    const entries = new Map<string, InternalComputerEntry>();

    for (const { memberId, computer, machineHash, hostName, tailscaleIps } of this.#deps.onlineComputers()) {
      if (!viewer.isOwner && memberId !== viewer.memberId) continue;
      const isOwn = memberId === viewer.memberId;
      const isServer = Boolean(
        (serverComputerId && computer.id === serverComputerId) || machineHashesMatch(machineHash, serverMachineHash),
      );
      entries.set(entryKey(memberId, computer.id), {
        isServer,
        hostName: hostName ?? null,
        tailscaleIps: tailscaleIps ?? [],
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
          ...(isOwn && this.#deps.policy
            ? {
                ...(viewer.isOwner ? {} : { shareWithOwner: this.#deps.policy.shareWithOwner(memberId, computer.id) }),
                ...(this.#deps.policy.continueAgentIds
                  ? { continueAgentIds: this.#deps.policy.continueAgentIds(memberId, computer.id) }
                  : {}),
                recentUsage: this.#deps.policy.recentUsage(memberId, computer.id),
              }
            : {}),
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
        hostName: seen.hostName ?? null,
        tailscaleIps: seen.tailscaleIps ?? [],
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
          ...(isOwn && this.#deps.policy
            ? {
                ...(viewer.isOwner
                  ? {}
                  : { shareWithOwner: this.#deps.policy.shareWithOwner(seen.memberId, seen.computerId) }),
                ...(this.#deps.policy.continueAgentIds
                  ? { continueAgentIds: this.#deps.policy.continueAgentIds(seen.memberId, seen.computerId) }
                  : {}),
                recentUsage: this.#deps.policy.recentUsage(seen.memberId, seen.computerId),
              }
            : {}),
        },
      });
    }

    const tailscale = viewer.isOwner ? await this.#deps.readTailscale() : null;
    const rawServerName = this.#deps.serverName();
    const server: TeamServerComputer = {
      name: sanitizeComputerName(rawServerName),
      platform: serverPlatformFor(this.#deps.serverPlatform()),
      online: true,
      sharedComputerId: null,
      ...(tailscale?.self ? { tailscaleName: tailscale.self.name } : {}),
      ...(tailscale?.self?.address ? { tailscaleIp: tailscale.self.address } : {}),
    };

    const serverMatches: InternalComputerEntry[] = [];
    const shared: InternalComputerEntry[] = [];
    for (const item of entries.values()) {
      if (item.isServer) {
        serverMatches.push(item);
        continue;
      }
      shared.push(item);
    }

    serverMatches.sort(preferServerEntry);
    const mergedServerItem = serverMatches[0];
    const mergedServer = mergedServerItem?.entry;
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
      if (mergedServer.isOwn && mergedServer.shareWithOwner !== undefined)
        server.shareWithOwner = mergedServer.shareWithOwner;
      if (mergedServer.isOwn && mergedServer.continueAgentIds !== undefined)
        server.continueAgentIds = mergedServer.continueAgentIds;
      if (mergedServer.isOwn && mergedServer.recentUsage !== undefined) server.recentUsage = mergedServer.recentUsage;
    }

    shared.sort((left, right) => {
      if (left.entry.online !== right.entry.online) return left.entry.online ? -1 : 1;
      if (left.entry.isOwn !== right.entry.isOwn) return left.entry.isOwn ? -1 : 1;
      return left.entry.name.localeCompare(right.entry.name);
    });

    const trimmedShared = shared.slice(0, TEAM_COMPUTERS_LIMITS.shared);
    const peerCandidates =
      viewer.isOwner && tailscale
        ? tailscale.peers.map((peer) => buildPeerCandidate(peer, tailscale.peerIdentities?.get(peer.id)))
        : [];
    const matchedPeerIds = new Set<string>();
    const mergedShared: TeamSharedComputer[] = trimmedShared.map((item) => {
      if (!viewer.isOwner || !tailscale) return item.entry;
      const peer = findMatchingPeer(peerCandidates, {
        platform: item.entry.platform,
        ips: item.tailscaleIps,
        hostNames: [item.hostName],
        displayName: item.entry.name,
      });
      if (!peer) return item.entry;
      matchedPeerIds.add(peer.id);
      return {
        ...item.entry,
        tailscaleName: peer.name,
        ...(peer.address ? { tailscaleIp: peer.address } : {}),
      };
    });

    if (viewer.isOwner && tailscale) {
      const serverPeer = findMatchingPeer(peerCandidates, {
        platform: server.platform,
        ips: [
          ...(tailscale.selfIdentity?.ips ?? []),
          tailscale.self?.address,
          ...(mergedServerItem?.tailscaleIps ?? []),
        ],
        hostNames: [
          rawServerName,
          tailscale.selfIdentity?.hostName,
          tailscale.selfIdentity?.dnsName,
          tailscale.self?.name,
          mergedServerItem?.hostName,
        ],
        displayName: server.name,
      });
      if (serverPeer) {
        matchedPeerIds.add(serverPeer.id);
        if (!server.tailscaleName) server.tailscaleName = serverPeer.name;
        if (!server.tailscaleIp && serverPeer.address) server.tailscaleIp = serverPeer.address;
      }
    }

    const availableAgents = this.#deps.policy?.availableAgents
      ? this.#deps.policy.availableAgents(viewer.memberId).slice(0, TEAM_COMPUTERS_LIMITS.continueAgents)
      : undefined;
    const base = {
      server,
      shared: mergedShared,
      ...(availableAgents ? { availableAgents } : {}),
    };
    if (!viewer.isOwner || !tailscale) {
      return base;
    }
    const remainingPeers = tailscale.peers.filter((peer) => !matchedPeerIds.has(peer.id));
    if (remainingPeers.length === 0) {
      return base;
    }
    return {
      ...base,
      network: remainingPeers.slice(0, TEAM_COMPUTERS_LIMITS.network),
    };
  }
}

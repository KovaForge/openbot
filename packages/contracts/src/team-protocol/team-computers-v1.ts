import { isBoolean, isDynamicRecord, isOneOf, isString } from "../runtime-values";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  empty,
  fields,
  identifier,
  list,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";
import { CLIENT_COMPUTER_ACCESS, CLIENT_COMPUTER_LIMITS, type ClientComputerAccess } from "./client-computer-v1";

export const TEAM_COMPUTERS_CAPABILITY = "team-computers-v1";
export const TEAM_COMPUTER_SHARING_POLICY_CAPABILITY = "team-computer-sharing-policy-v1";

export const TEAM_COMPUTERS_ROUTES = {
  read: "/v1/team/computers",
  setPolicy: "/v1/team/computers/policy",
} as const;

export const TEAM_COMPUTER_PLATFORMS = ["linux", "win32", "darwin", "ios", "android", "other"] as const;
export type TeamComputerPlatform = (typeof TEAM_COMPUTER_PLATFORMS)[number];

export const TEAM_SHARED_COMPUTER_PLATFORMS = ["linux", "win32", "darwin"] as const;
export type TeamSharedComputerPlatform = (typeof TEAM_SHARED_COMPUTER_PLATFORMS)[number];

export const TEAM_SERVER_COMPUTER_PLATFORMS = ["linux", "win32", "darwin", "other"] as const;
export type TeamServerComputerPlatform = (typeof TEAM_SERVER_COMPUTER_PLATFORMS)[number];

export const TEAM_COMPUTER_USE_VIAS = ["direct", "owner", "teammate-reply", "wait", "routine", "background"] as const;
export type TeamComputerUseVia = (typeof TEAM_COMPUTER_USE_VIAS)[number];

export const TEAM_COMPUTERS_LIMITS = {
  shared: 200,
  network: 500,
  name: CLIENT_COMPUTER_LIMITS.name,
  memberName: 200,
  timestamp: 40,
  address: 100,
  usage: 20,
  action: 40,
  continueAgents: 100,
} as const;

export interface TeamComputerAgentOption {
  id: string;
  name: string;
}

export interface TeamComputerUsageEntry {
  at: string;
  requesterMemberId: string;
  requesterName: string;
  agentId: string;
  agentName: string;
  action: string;
  via: TeamComputerUseVia;
  channel?: boolean;
}

export interface SetComputerSharingPolicyInput {
  computerId: string;
  shareWithOwner: boolean;
  continueAgentIds?: string[];
}

export interface TeamSharedComputer {
  id: string;
  memberId: string;
  memberName: string;
  name: string;
  platform: TeamSharedComputerPlatform;
  online: boolean;
  lastSeenAt: string | null;
  access: ClientComputerAccess;
  isOwn: boolean;
  computerUse?: boolean;
  shareWithOwner?: boolean;
  continueAgentIds?: string[];
  recentUsage?: TeamComputerUsageEntry[];
  tailscaleName?: string;
  tailscaleIp?: string;
}

export interface TeamServerComputer {
  name: string;
  platform: TeamServerComputerPlatform;
  online: true;
  sharedComputerId: string | null;
  sharedOnline?: boolean;
  lastSeenAt?: string | null;
  tailscaleName?: string;
  tailscaleIp?: string;
  memberId?: string;
  memberName?: string;
  access?: ClientComputerAccess;
  isOwn?: boolean;
  computerUse?: boolean;
  shareWithOwner?: boolean;
  continueAgentIds?: string[];
  recentUsage?: TeamComputerUsageEntry[];
}

export interface TeamNetworkDevice {
  id: string;
  name: string;
  platform: TeamComputerPlatform;
  online: boolean;
  lastSeenAt: string | null;
  address: string | null;
}

export interface TeamComputersSnapshot {
  server: TeamServerComputer;
  shared: TeamSharedComputer[];
  network?: TeamNetworkDevice[];
  availableAgents?: TeamComputerAgentOption[];
}

export interface TeamComputersView {
  snapshot: TeamComputersSnapshot;
  currentComputerId: string | null;
  canEditPolicy?: boolean;
}

const computerUsageEntryDecoder: AdminDecoder = fields(
  {
    at: string(TEAM_COMPUTERS_LIMITS.timestamp),
    requesterMemberId: identifier,
    requesterName: string(TEAM_COMPUTERS_LIMITS.memberName),
    agentId: identifier,
    agentName: string(TEAM_COMPUTERS_LIMITS.memberName),
    action: string(TEAM_COMPUTERS_LIMITS.action),
    via: oneOf(...TEAM_COMPUTER_USE_VIAS),
  },
  { channel: boolean },
);

const computerAgentOptionDecoder: AdminDecoder = fields({
  id: identifier,
  name: string(TEAM_COMPUTERS_LIMITS.memberName),
});

export const setComputerSharingPolicyWireDecoder: AdminDecoder = fields(
  {
    computerId: identifier,
    shareWithOwner: boolean,
  },
  {
    continueAgentIds: list(identifier, TEAM_COMPUTERS_LIMITS.continueAgents),
  },
);

const sharedComputerDecoder: AdminDecoder = fields(
  {
    id: identifier,
    memberId: identifier,
    memberName: string(TEAM_COMPUTERS_LIMITS.memberName),
    name: string(TEAM_COMPUTERS_LIMITS.name),
    platform: oneOf(...TEAM_SHARED_COMPUTER_PLATFORMS),
    online: boolean,
    lastSeenAt: nullable(string(TEAM_COMPUTERS_LIMITS.timestamp)),
    access: oneOf(...CLIENT_COMPUTER_ACCESS),
    isOwn: boolean,
  },
  {
    computerUse: boolean,
    shareWithOwner: boolean,
    continueAgentIds: list(identifier, TEAM_COMPUTERS_LIMITS.continueAgents),
    recentUsage: list(computerUsageEntryDecoder, TEAM_COMPUTERS_LIMITS.usage),
    tailscaleName: string(TEAM_COMPUTERS_LIMITS.name),
    tailscaleIp: string(TEAM_COMPUTERS_LIMITS.address),
  },
);

const trueOnly: AdminDecoder = (value) => {
  if (value !== true) throw new Error("Invalid server online state.");
  return true;
};

const serverComputerDecoder: AdminDecoder = fields(
  {
    name: string(TEAM_COMPUTERS_LIMITS.name),
    platform: oneOf(...TEAM_SERVER_COMPUTER_PLATFORMS),
    online: trueOnly,
    sharedComputerId: nullable(identifier),
  },
  {
    sharedOnline: boolean,
    lastSeenAt: nullable(string(TEAM_COMPUTERS_LIMITS.timestamp)),
    tailscaleName: string(TEAM_COMPUTERS_LIMITS.name),
    tailscaleIp: string(TEAM_COMPUTERS_LIMITS.address),
    memberId: identifier,
    memberName: string(TEAM_COMPUTERS_LIMITS.memberName),
    access: oneOf(...CLIENT_COMPUTER_ACCESS),
    isOwn: boolean,
    computerUse: boolean,
    shareWithOwner: boolean,
    continueAgentIds: list(identifier, TEAM_COMPUTERS_LIMITS.continueAgents),
    recentUsage: list(computerUsageEntryDecoder, TEAM_COMPUTERS_LIMITS.usage),
  },
);

const networkDeviceDecoder: AdminDecoder = fields({
  id: identifier,
  name: string(TEAM_COMPUTERS_LIMITS.name),
  platform: oneOf(...TEAM_COMPUTER_PLATFORMS),
  online: boolean,
  lastSeenAt: nullable(string(TEAM_COMPUTERS_LIMITS.timestamp)),
  address: nullable(string(TEAM_COMPUTERS_LIMITS.address)),
});

export const teamComputersSnapshotWireDecoder: AdminDecoder = fields(
  {
    server: serverComputerDecoder,
    shared: list(sharedComputerDecoder, TEAM_COMPUTERS_LIMITS.shared),
  },
  {
    network: list(networkDeviceDecoder, TEAM_COMPUTERS_LIMITS.network),
    availableAgents: list(computerAgentOptionDecoder, TEAM_COMPUTERS_LIMITS.continueAgents),
  },
);

function invalid(): never {
  throw new Error("Invalid team computer value.");
}

function readText(value: unknown, maximum: number, minimum = 0): string {
  return isString(value) && value.length >= minimum && value.length <= maximum ? value : invalid();
}

function readNullableText(value: unknown, maximum: number): string | null {
  return value === null ? null : readText(value, maximum);
}

function readBoolean(value: unknown): boolean {
  return isBoolean(value) ? value : invalid();
}

function decodeUsageEntry(value: unknown): TeamComputerUsageEntry {
  if (!isDynamicRecord(value) || !isOneOf(TEAM_COMPUTER_USE_VIAS, value.via)) return invalid();
  return {
    at: readText(value.at, TEAM_COMPUTERS_LIMITS.timestamp, 1),
    requesterMemberId: readText(value.requesterMemberId, 128, 1),
    requesterName: readText(value.requesterName, TEAM_COMPUTERS_LIMITS.memberName),
    agentId: readText(value.agentId, 128, 1),
    agentName: readText(value.agentName, TEAM_COMPUTERS_LIMITS.memberName),
    action: readText(value.action, TEAM_COMPUTERS_LIMITS.action, 1),
    via: value.via,
    ...(value.channel === true ? { channel: true } : {}),
  };
}

function decodeRecentUsage(value: unknown): TeamComputerUsageEntry[] {
  if (!Array.isArray(value) || value.length > TEAM_COMPUTERS_LIMITS.usage) return invalid();
  return value.map(decodeUsageEntry);
}

function decodeAgentIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > TEAM_COMPUTERS_LIMITS.continueAgents) return invalid();
  const ids = new Set<string>();
  for (const item of value) ids.add(readText(item, 128, 1));
  return [...ids];
}

function decodeAgentOptions(value: unknown): TeamComputerAgentOption[] {
  if (!Array.isArray(value) || value.length > TEAM_COMPUTERS_LIMITS.continueAgents) return invalid();
  return value.map((item) => {
    if (!isDynamicRecord(item)) return invalid();
    return {
      id: readText(item.id, 128, 1),
      name: readText(item.name, TEAM_COMPUTERS_LIMITS.memberName),
    };
  });
}

export function decodeSetComputerSharingPolicyInput(value: unknown): SetComputerSharingPolicyInput {
  if (!isDynamicRecord(value)) return invalid();
  return {
    computerId: readText(value.computerId, CLIENT_COMPUTER_LIMITS.computerId, 1),
    shareWithOwner: readBoolean(value.shareWithOwner),
    ...(value.continueAgentIds === undefined ? {} : { continueAgentIds: decodeAgentIds(value.continueAgentIds) }),
  };
}

function decodeSharedComputer(value: unknown): TeamSharedComputer {
  if (!isDynamicRecord(value)) return invalid();
  if (!isOneOf(TEAM_SHARED_COMPUTER_PLATFORMS, value.platform)) return invalid();
  if (!isOneOf(CLIENT_COMPUTER_ACCESS, value.access)) return invalid();
  return {
    id: readText(value.id, 128, 1),
    memberId: readText(value.memberId, 128, 1),
    memberName: readText(value.memberName, TEAM_COMPUTERS_LIMITS.memberName),
    name: readText(value.name, TEAM_COMPUTERS_LIMITS.name),
    platform: value.platform,
    online: readBoolean(value.online),
    lastSeenAt: readNullableText(value.lastSeenAt, TEAM_COMPUTERS_LIMITS.timestamp),
    access: value.access,
    isOwn: readBoolean(value.isOwn),
    ...(value.computerUse === undefined ? {} : { computerUse: readBoolean(value.computerUse) }),
    ...(value.shareWithOwner === undefined ? {} : { shareWithOwner: readBoolean(value.shareWithOwner) }),
    ...(value.continueAgentIds === undefined ? {} : { continueAgentIds: decodeAgentIds(value.continueAgentIds) }),
    ...(value.recentUsage === undefined ? {} : { recentUsage: decodeRecentUsage(value.recentUsage) }),
    ...(value.tailscaleName === undefined
      ? {}
      : { tailscaleName: readText(value.tailscaleName, TEAM_COMPUTERS_LIMITS.name) }),
    ...(value.tailscaleIp === undefined
      ? {}
      : { tailscaleIp: readText(value.tailscaleIp, TEAM_COMPUTERS_LIMITS.address) }),
  };
}

function decodeServerComputer(value: unknown): TeamServerComputer {
  if (!isDynamicRecord(value)) return invalid();
  if (!isOneOf(TEAM_SERVER_COMPUTER_PLATFORMS, value.platform)) return invalid();
  if (value.online !== true) return invalid();
  const sharedComputerId = value.sharedComputerId === null ? null : readText(value.sharedComputerId, 128, 1);
  if (value.access !== undefined && !isOneOf(CLIENT_COMPUTER_ACCESS, value.access)) return invalid();
  return {
    name: readText(value.name, TEAM_COMPUTERS_LIMITS.name),
    platform: value.platform,
    online: true,
    sharedComputerId,
    ...(value.sharedOnline === undefined ? {} : { sharedOnline: readBoolean(value.sharedOnline) }),
    ...(value.lastSeenAt === undefined
      ? {}
      : { lastSeenAt: readNullableText(value.lastSeenAt, TEAM_COMPUTERS_LIMITS.timestamp) }),
    ...(value.tailscaleName === undefined
      ? {}
      : { tailscaleName: readText(value.tailscaleName, TEAM_COMPUTERS_LIMITS.name) }),
    ...(value.tailscaleIp === undefined
      ? {}
      : { tailscaleIp: readText(value.tailscaleIp, TEAM_COMPUTERS_LIMITS.address) }),
    ...(value.memberId === undefined ? {} : { memberId: readText(value.memberId, 128, 1) }),
    ...(value.memberName === undefined
      ? {}
      : { memberName: readText(value.memberName, TEAM_COMPUTERS_LIMITS.memberName) }),
    ...(value.access === undefined ? {} : { access: value.access }),
    ...(value.isOwn === undefined ? {} : { isOwn: readBoolean(value.isOwn) }),
    ...(value.computerUse === undefined ? {} : { computerUse: readBoolean(value.computerUse) }),
    ...(value.shareWithOwner === undefined ? {} : { shareWithOwner: readBoolean(value.shareWithOwner) }),
    ...(value.continueAgentIds === undefined ? {} : { continueAgentIds: decodeAgentIds(value.continueAgentIds) }),
    ...(value.recentUsage === undefined ? {} : { recentUsage: decodeRecentUsage(value.recentUsage) }),
  };
}

function decodeNetworkDevice(value: unknown): TeamNetworkDevice {
  if (!isDynamicRecord(value)) return invalid();
  if (!isOneOf(TEAM_COMPUTER_PLATFORMS, value.platform)) return invalid();
  return {
    id: readText(value.id, 128, 1),
    name: readText(value.name, TEAM_COMPUTERS_LIMITS.name),
    platform: value.platform,
    online: readBoolean(value.online),
    lastSeenAt: readNullableText(value.lastSeenAt, TEAM_COMPUTERS_LIMITS.timestamp),
    address: readNullableText(value.address, TEAM_COMPUTERS_LIMITS.address),
  };
}

export function decodeTeamComputersSnapshot(value: unknown): TeamComputersSnapshot {
  if (!isDynamicRecord(value) || !Array.isArray(value.shared) || value.shared.length > TEAM_COMPUTERS_LIMITS.shared)
    return invalid();
  if (
    value.network !== undefined &&
    (!Array.isArray(value.network) || value.network.length > TEAM_COMPUTERS_LIMITS.network)
  )
    return invalid();
  return {
    server: decodeServerComputer(value.server),
    shared: value.shared.map(decodeSharedComputer),
    ...(value.network === undefined ? {} : { network: value.network.map(decodeNetworkDevice) }),
    ...(value.availableAgents === undefined ? {} : { availableAgents: decodeAgentOptions(value.availableAgents) }),
  };
}

export function decodeTeamComputersView(value: unknown): TeamComputersView {
  if (!isDynamicRecord(value)) throw new Error("Invalid computers view.");
  const currentComputerId = value.currentComputerId;
  if (
    currentComputerId !== null &&
    (!isString(currentComputerId) || !currentComputerId.length || currentComputerId.length > 128)
  )
    throw new Error("Invalid current computer identifier.");
  return {
    snapshot: decodeTeamComputersSnapshot(value.snapshot),
    currentComputerId,
    ...(value.canEditPolicy === undefined ? {} : { canEditPolicy: readBoolean(value.canEditPolicy) }),
  };
}

export const TEAM_COMPUTERS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [TEAM_COMPUTERS_ROUTES.read, adminRoute(empty, teamComputersSnapshotWireDecoder)],
  [TEAM_COMPUTERS_ROUTES.setPolicy, adminRoute(setComputerSharingPolicyWireDecoder, empty)],
]);

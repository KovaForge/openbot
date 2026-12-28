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

export const TEAM_COMPUTERS_ROUTES = {
  read: "/v1/team/computers",
} as const;

export const TEAM_COMPUTER_PLATFORMS = ["linux", "win32", "darwin", "ios", "android", "other"] as const;
export type TeamComputerPlatform = (typeof TEAM_COMPUTER_PLATFORMS)[number];

export const TEAM_SHARED_COMPUTER_PLATFORMS = ["linux", "win32", "darwin"] as const;
export type TeamSharedComputerPlatform = (typeof TEAM_SHARED_COMPUTER_PLATFORMS)[number];

export const TEAM_SERVER_COMPUTER_PLATFORMS = ["linux", "win32", "darwin", "other"] as const;
export type TeamServerComputerPlatform = (typeof TEAM_SERVER_COMPUTER_PLATFORMS)[number];

export const TEAM_COMPUTERS_LIMITS = {
  shared: 200,
  network: 500,
  name: CLIENT_COMPUTER_LIMITS.name,
  memberName: 200,
  timestamp: 40,
  address: 100,
} as const;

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
}

export interface TeamComputersView {
  snapshot: TeamComputersSnapshot;
  currentComputerId: string | null;
}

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
  };
}

export const TEAM_COMPUTERS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [TEAM_COMPUTERS_ROUTES.read, adminRoute(empty, teamComputersSnapshotWireDecoder)],
]);

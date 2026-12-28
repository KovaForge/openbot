import { execFile } from "node:child_process";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import {
  TEAM_COMPUTERS_LIMITS,
  type TeamComputerPlatform,
  type TeamNetworkDevice,
} from "@openbot/contracts/team-protocol/team-computers-v1";

const TAILSCALE_TIMEOUT_MS = 2_500;
const TAILSCALE_MAX_BUFFER = 2 * 1024 * 1024;
const TAILSCALE_CACHE_MS = 5_000;

export interface ParsedTailscaleStatus {
  self: TeamNetworkDevice | null;
  peers: TeamNetworkDevice[];
}

function normalizePlatform(value: unknown): TeamComputerPlatform {
  if (!isString(value)) return "other";
  switch (value.trim().toLowerCase()) {
    case "linux":
      return "linux";
    case "windows":
    case "win32":
      return "win32";
    case "macos":
    case "darwin":
      return "darwin";
    case "ios":
      return "ios";
    case "android":
      return "android";
    default:
      return "other";
  }
}

function firstDnsLabel(dnsName: unknown): string | null {
  if (!isString(dnsName)) return null;
  const trimmed = dnsName.trim().replace(/\.+$/u, "");
  if (!trimmed) return null;
  const label = trimmed.split(".")[0]?.trim() ?? "";
  return label || null;
}

function normalizeName(node: DynamicRecord, id: string): string {
  const dnsLabel = firstDnsLabel(node.DNSName);
  if (dnsLabel && dnsLabel.toLowerCase() !== "localhost") return dnsLabel.slice(0, TEAM_COMPUTERS_LIMITS.name);
  const hostName = isString(node.HostName) ? node.HostName.trim() : "";
  if (hostName && hostName.toLowerCase() !== "localhost") return hostName.slice(0, TEAM_COMPUTERS_LIMITS.name);
  if (dnsLabel) return dnsLabel.slice(0, TEAM_COMPUTERS_LIMITS.name);
  if (hostName) return hostName.slice(0, TEAM_COMPUTERS_LIMITS.name);
  return id.slice(0, TEAM_COMPUTERS_LIMITS.name);
}

function normalizeLastSeen(online: boolean, value: unknown): string | null {
  if (online || !isString(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("0001-")) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return new Date(parsed).toISOString();
}

function normalizeAddress(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const ips = value.filter((item): item is string => isString(item) && item.trim().length > 0).map((ip) => ip.trim());
  const ipv4 = ips.find((ip) => ip.includes("."));
  const chosen = ipv4 ?? ips[0] ?? null;
  return chosen ? chosen.slice(0, TEAM_COMPUTERS_LIMITS.address) : null;
}

function parseNode(value: unknown, fallbackId: string): TeamNetworkDevice | null {
  if (!isDynamicRecord(value)) return null;
  const id = isString(value.ID) && value.ID.trim() ? value.ID.trim().slice(0, 128) : fallbackId.slice(0, 128);
  if (!id) return null;
  const online = value.Online === true;
  return {
    id,
    name: normalizeName(value, id),
    platform: normalizePlatform(value.OS),
    online,
    lastSeenAt: normalizeLastSeen(online, value.LastSeen),
    address: normalizeAddress(value.TailscaleIPs),
  };
}

export function parseTailscaleStatus(raw: string): ParsedTailscaleStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isDynamicRecord(parsed)) return null;
  if (parsed.BackendState !== "Running") return null;
  const self = parseNode(parsed.Self, "self");
  const selfId = self?.id ?? null;
  const peers: TeamNetworkDevice[] = [];
  if (isDynamicRecord(parsed.Peer)) {
    for (const [key, value] of Object.entries(parsed.Peer)) {
      if (peers.length >= TEAM_COMPUTERS_LIMITS.network) break;
      const peer = parseNode(value, key);
      if (!peer || (selfId && peer.id === selfId)) continue;
      peers.push(peer);
    }
  }
  peers.sort((left, right) => {
    if (left.online !== right.online) return left.online ? -1 : 1;
    return left.name.localeCompare(right.name);
  });
  return { self, peers };
}

export type TailscaleStatusReader = () => Promise<ParsedTailscaleStatus | null>;

export function createTailscaleStatusReader(options?: {
  timeoutMs?: number;
  cacheMs?: number;
  exec?: (
    file: string,
    args: readonly string[],
    opts: { timeout: number; maxBuffer: number; windowsHide: boolean },
  ) => Promise<string>;
}): TailscaleStatusReader {
  const timeoutMs = options?.timeoutMs ?? TAILSCALE_TIMEOUT_MS;
  const cacheMs = options?.cacheMs ?? TAILSCALE_CACHE_MS;
  const run =
    options?.exec ??
    ((file, args, opts) =>
      new Promise<string>((resolve, reject) => {
        execFile(file, [...args], { ...opts, shell: false, encoding: "utf8" }, (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        });
      }));
  let cached: { at: number; value: ParsedTailscaleStatus | null } | null = null;
  let inFlight: Promise<ParsedTailscaleStatus | null> | null = null;

  return async () => {
    const now = Date.now();
    if (cached && now - cached.at < cacheMs) return cached.value;
    if (inFlight) return inFlight;
    inFlight = run("tailscale", ["status", "--json"], {
      timeout: timeoutMs,
      maxBuffer: TAILSCALE_MAX_BUFFER,
      windowsHide: true,
    })
      .then((stdout) => parseTailscaleStatus(stdout))
      .catch(() => null)
      .then((value) => {
        cached = { at: Date.now(), value };
        inFlight = null;
        return value;
      });
    return inFlight;
  };
}

export const readTailscaleStatus = createTailscaleStatusReader();

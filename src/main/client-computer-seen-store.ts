import { isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import {
  CLIENT_COMPUTER_ACCESS,
  CLIENT_COMPUTER_LIMITS,
  CLIENT_COMPUTER_PLATFORMS,
  type ClientComputerAccess,
  type ClientComputerInfo,
  type ClientComputerPlatform,
  normalizeTailscaleIp,
} from "@openbot/contracts/team-protocol/client-computer-v1";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Result, Semaphore } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import { readPreferenceFile, writePreferenceFile } from "./preference-file";

export const CLIENT_COMPUTER_SEEN_FILE = "openbot-computers-seen-v1.json";
export const CLIENT_COMPUTER_SEEN_LIMIT = 200;
const ONLINE_WRITE_INTERVAL_MS = 5 * 60_000;
const TIMESTAMP_LIMIT = 40;

const logger = createOpenBotLogger("client-computer-seen");

export interface SeenClientComputer {
  memberId: string;
  computerId: string;
  name: string;
  platform: ClientComputerPlatform;
  access: ClientComputerAccess;
  lastSeenAt: string;
  computerUse?: boolean;
  isServerMachine?: true;
  hostName?: string;
  tailscaleIps?: string[];
}

function recordKey(memberId: string, computerId: string): string {
  return JSON.stringify([memberId, computerId]);
}

function validTimestamp(value: unknown): string | null {
  if (!isString(value) || value.length === 0 || value.length > TIMESTAMP_LIMIT) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : null;
}

function validHostName(value: unknown): string | undefined {
  if (!isString(value)) return undefined;
  const trimmed = value.trim();
  if (!trimmed.length || trimmed.length > CLIENT_COMPUTER_LIMITS.hostName || /[\0\p{Cc}\p{Cf}]/u.test(trimmed))
    return undefined;
  return trimmed;
}

function validTailscaleIps(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const normalized = new Set<string>();
  for (const item of value) {
    const ip = normalizeTailscaleIp(item);
    if (!ip) continue;
    normalized.add(ip);
    if (normalized.size >= CLIENT_COMPUTER_LIMITS.tailscaleIps) break;
  }
  return normalized.size > 0 ? [...normalized] : undefined;
}

function sameStringList(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  const leftList = left ?? [];
  const rightList = right ?? [];
  if (leftList.length !== rightList.length) return false;
  return leftList.every((item, index) => item === rightList[index]);
}

function decodeRecord(value: unknown): SeenClientComputer | null {
  if (!isDynamicRecord(value)) return null;
  if (!isString(value.memberId) || value.memberId.length === 0 || value.memberId.length > 128) return null;
  if (
    !isString(value.computerId) ||
    value.computerId.length === 0 ||
    value.computerId.length > CLIENT_COMPUTER_LIMITS.computerId
  )
    return null;
  if (!isString(value.name) || value.name.length === 0 || value.name.length > CLIENT_COMPUTER_LIMITS.name) return null;
  if (!isOneOf(CLIENT_COMPUTER_PLATFORMS, value.platform)) return null;
  if (!isOneOf(CLIENT_COMPUTER_ACCESS, value.access)) return null;
  const lastSeenAt = validTimestamp(value.lastSeenAt);
  if (!lastSeenAt) return null;
  const computerUse = typeof value.computerUse === "boolean" ? value.computerUse : undefined;
  const isServerMachine = value.isServerMachine === true ? true : undefined;
  const hostName = validHostName(value.hostName);
  const tailscaleIps = validTailscaleIps(value.tailscaleIps);
  return {
    memberId: value.memberId,
    computerId: value.computerId,
    name: value.name,
    platform: value.platform,
    access: value.access,
    lastSeenAt,
    ...(computerUse === undefined ? {} : { computerUse }),
    ...(isServerMachine === undefined ? {} : { isServerMachine }),
    ...(hostName === undefined ? {} : { hostName }),
    ...(tailscaleIps === undefined ? {} : { tailscaleIps }),
  };
}

function decodeFile(parsed: unknown): SeenClientComputer[] | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.records)) return null;
  const records: SeenClientComputer[] = [];
  for (const item of parsed.records.slice(0, CLIENT_COMPUTER_SEEN_LIMIT * 2)) {
    const decoded = decodeRecord(item);
    if (decoded) records.push(decoded);
  }
  return records;
}

function trimToLimit(records: Map<string, SeenClientComputer>): void {
  if (records.size <= CLIENT_COMPUTER_SEEN_LIMIT) return;
  const sorted = [...records.entries()].sort((left, right) => {
    const leftMs = Date.parse(left[1].lastSeenAt);
    const rightMs = Date.parse(right[1].lastSeenAt);
    return leftMs - rightMs;
  });
  for (let index = 0; index < sorted.length - CLIENT_COMPUTER_SEEN_LIMIT; index++) {
    const entry = sorted[index];
    if (entry) records.delete(entry[0]);
  }
}

export class ClientComputerSeenStore {
  readonly #path: string;
  #records = new Map<string, SeenClientComputer>();
  #writes = Semaphore.makeUnsafe(1);
  #dirty = false;

  constructor(path: string) {
    this.#path = path;
  }

  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const loaded = yield* Effect.result(readPreferenceFile(this.#path, decodeFile));
      if (Result.isSuccess(loaded)) {
        if (!loaded.success) {
          logger.warn("The seen computers file did not decode; it starts empty.");
          return;
        }
        const next = new Map<string, SeenClientComputer>();
        for (const record of loaded.success) next.set(recordKey(record.memberId, record.computerId), record);
        trimToLimit(next);
        this.#records = next;
        return;
      }
      if (!isMissingFileError(loaded.failure.cause))
        logger.warn("The seen computers file did not load; it starts empty.", toLogValue(loaded.failure));
    });
  }

  record(event: {
    memberId: string;
    computer: ClientComputerInfo;
    online: boolean;
    at: number;
    isServerMachine?: boolean;
    hostName?: string | null;
    tailscaleIps?: readonly string[];
  }): boolean {
    const key = recordKey(event.memberId, event.computer.id);
    const previous = this.#records.get(key);
    const computerUse = event.computer.computerUse === true;
    const isServerMachine = event.isServerMachine === true || (!event.online && previous?.isServerMachine === true);
    const hostName =
      event.hostName !== undefined ? validHostName(event.hostName) : !event.online ? previous?.hostName : undefined;
    const tailscaleIps =
      event.tailscaleIps !== undefined
        ? validTailscaleIps(event.tailscaleIps)
        : !event.online
          ? previous?.tailscaleIps
          : undefined;
    const next: SeenClientComputer = {
      memberId: event.memberId,
      computerId: event.computer.id,
      name: event.computer.name.slice(0, CLIENT_COMPUTER_LIMITS.name),
      platform: event.computer.platform,
      access: event.computer.access,
      lastSeenAt: new Date(event.at).toISOString(),
      computerUse,
      ...(isServerMachine ? { isServerMachine: true as const } : {}),
      ...(hostName ? { hostName } : {}),
      ...(tailscaleIps ? { tailscaleIps } : {}),
    };
    if (event.online && previous) {
      const sameMetadata =
        previous.name === next.name &&
        previous.platform === next.platform &&
        previous.access === next.access &&
        previous.computerUse === next.computerUse &&
        (previous.isServerMachine === true) === isServerMachine &&
        previous.hostName === next.hostName &&
        sameStringList(previous.tailscaleIps, next.tailscaleIps);
      const previousMs = Date.parse(previous.lastSeenAt);
      if (sameMetadata && Number.isFinite(previousMs) && event.at - previousMs < ONLINE_WRITE_INTERVAL_MS) return false;
    }
    this.#records.set(key, next);
    trimToLimit(this.#records);
    this.#dirty = true;
    return true;
  }

  list(): SeenClientComputer[] {
    return [...this.#records.values()]
      .map((record) => ({
        ...record,
        ...(record.tailscaleIps ? { tailscaleIps: [...record.tailscaleIps] } : {}),
      }))
      .sort((left, right) => Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt));
  }

  persist(): Effect.Effect<void> {
    return this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        if (!this.#dirty) return;
        this.#dirty = false;
        const payload = { version: 1, records: this.list() };
        const saved = yield* Effect.result(writePreferenceFile(this.#path, payload));
        if (Result.isFailure(saved)) {
          this.#dirty = true;
          logger.warn("The seen computers file could not be saved.", toLogValue(saved.failure));
        }
      }),
    );
  }
}

import { isBoolean, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { CLIENT_COMPUTER_LIMITS } from "@openbot/contracts/team-protocol/client-computer-v1";
import {
  TEAM_COMPUTER_USE_VIAS,
  TEAM_COMPUTERS_LIMITS,
  type TeamComputerUsageEntry,
  type TeamComputerUseVia,
} from "@openbot/contracts/team-protocol/team-computers-v1";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Result, Semaphore } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import { readPreferenceFile, writePreferenceFile } from "./preference-file";

export const CLIENT_COMPUTER_POLICY_FILE = "openbot-computer-sharing-v1.json";
export const CLIENT_COMPUTER_POLICY_LIMIT = 500;
export const CLIENT_COMPUTER_USAGE_STORED_LIMIT = 100;

const logger = createOpenBotLogger("client-computer-policy");

export interface ClientComputerPolicyRecord {
  ownerMemberId: string;
  computerId: string;
  shareWithOwner: boolean;
  continueAgentIds: string[];
  usage: TeamComputerUsageEntry[];
}

export interface ClientComputerUsageInput {
  ownerMemberId: string;
  computerId: string;
  requesterMemberId: string;
  requesterName: string;
  agentId: string;
  agentName: string;
  action: string;
  via: TeamComputerUseVia;
  channel?: boolean;
  at?: string;
}

function recordKey(ownerMemberId: string, computerId: string): string {
  return JSON.stringify([ownerMemberId, computerId]);
}

function validTimestamp(value: unknown): string | null {
  if (!isString(value) || value.length === 0 || value.length > TEAM_COMPUTERS_LIMITS.timestamp) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? new Date(parsed).toISOString() : null;
}

function decodeUsage(value: unknown): TeamComputerUsageEntry | null {
  if (!isDynamicRecord(value) || !isOneOf(TEAM_COMPUTER_USE_VIAS, value.via)) return null;
  const at = validTimestamp(value.at);
  if (!at) return null;
  if (
    !isString(value.requesterMemberId) ||
    value.requesterMemberId.length === 0 ||
    value.requesterMemberId.length > 128
  )
    return null;
  if (!isString(value.requesterName) || value.requesterName.length > TEAM_COMPUTERS_LIMITS.memberName) return null;
  if (!isString(value.agentId) || value.agentId.length === 0 || value.agentId.length > 128) return null;
  if (!isString(value.agentName) || value.agentName.length > TEAM_COMPUTERS_LIMITS.memberName) return null;
  if (!isString(value.action) || value.action.length === 0 || value.action.length > TEAM_COMPUTERS_LIMITS.action)
    return null;
  return {
    at,
    requesterMemberId: value.requesterMemberId,
    requesterName: value.requesterName,
    agentId: value.agentId,
    agentName: value.agentName,
    action: value.action,
    via: value.via,
    ...(value.channel === true ? { channel: true } : {}),
  };
}

function decodeRecord(value: unknown): ClientComputerPolicyRecord | null {
  if (!isDynamicRecord(value)) return null;
  if (!isString(value.ownerMemberId) || value.ownerMemberId.length === 0 || value.ownerMemberId.length > 128)
    return null;
  if (
    !isString(value.computerId) ||
    value.computerId.length === 0 ||
    value.computerId.length > CLIENT_COMPUTER_LIMITS.computerId
  )
    return null;
  if (!isBoolean(value.shareWithOwner)) return null;
  const continueIds = new Set<string>();
  if (Array.isArray(value.continueAgentIds)) {
    for (const item of value.continueAgentIds.slice(0, TEAM_COMPUTERS_LIMITS.continueAgents)) {
      if (isString(item) && item.length > 0 && item.length <= 128) continueIds.add(item);
    }
  }
  const usage: TeamComputerUsageEntry[] = [];
  if (Array.isArray(value.usage)) {
    for (const item of value.usage.slice(0, CLIENT_COMPUTER_USAGE_STORED_LIMIT)) {
      const decoded = decodeUsage(item);
      if (decoded) usage.push(decoded);
    }
  }
  return {
    ownerMemberId: value.ownerMemberId,
    computerId: value.computerId,
    shareWithOwner: value.shareWithOwner,
    continueAgentIds: [...continueIds],
    usage,
  };
}

function decodeFile(parsed: unknown): ClientComputerPolicyRecord[] | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.records)) return null;
  const records: ClientComputerPolicyRecord[] = [];
  for (const item of parsed.records.slice(0, CLIENT_COMPUTER_POLICY_LIMIT)) {
    const decoded = decodeRecord(item);
    if (decoded) records.push(decoded);
  }
  return records;
}

export class ClientComputerPolicyStore {
  readonly #path: string;
  #records = new Map<string, ClientComputerPolicyRecord>();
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
          logger.warn("The computer sharing policy file did not decode; it starts empty.");
          return;
        }
        const next = new Map<string, ClientComputerPolicyRecord>();
        for (const record of loaded.success) {
          next.set(recordKey(record.ownerMemberId, record.computerId), record);
        }
        this.#records = next;
        return;
      }
      if (!isMissingFileError(loaded.failure.cause))
        logger.warn("The computer sharing policy file did not load; it starts empty.", toLogValue(loaded.failure));
    });
  }

  shareWithOwner(ownerMemberId: string, computerId: string): boolean {
    return this.#records.get(recordKey(ownerMemberId, computerId))?.shareWithOwner === true;
  }

  continueAgentIds(ownerMemberId: string, computerId: string): string[] {
    return [...(this.#records.get(recordKey(ownerMemberId, computerId))?.continueAgentIds ?? [])];
  }

  canContinueWithAgent(ownerMemberId: string, computerId: string, agentId: string): boolean {
    return this.#records.get(recordKey(ownerMemberId, computerId))?.continueAgentIds.includes(agentId) === true;
  }

  hasContinueAgent(ownerMemberId: string, agentId: string): boolean {
    for (const record of this.#records.values()) {
      if (record.ownerMemberId === ownerMemberId && record.continueAgentIds.includes(agentId)) return true;
    }
    return false;
  }

  addContinueAgent(ownerMemberId: string, computerId: string, agentId: string): boolean {
    const current = this.continueAgentIds(ownerMemberId, computerId);
    if (current.includes(agentId)) return false;
    this.setPolicy(ownerMemberId, computerId, this.shareWithOwner(ownerMemberId, computerId), [agentId, ...current]);
    return true;
  }

  recentUsage(
    ownerMemberId: string,
    computerId: string,
    limit = TEAM_COMPUTERS_LIMITS.usage,
  ): TeamComputerUsageEntry[] {
    const record = this.#records.get(recordKey(ownerMemberId, computerId));
    if (!record) return [];
    return record.usage.slice(0, Math.max(0, limit)).map((entry) => ({ ...entry }));
  }

  setPolicy(
    ownerMemberId: string,
    computerId: string,
    shareWithOwner: boolean,
    continueAgentIds?: readonly string[],
  ): { shareRevoked: boolean; removedAgentIds: string[] } {
    const key = recordKey(ownerMemberId, computerId);
    const previous = this.#records.get(key);
    const prevShare = previous?.shareWithOwner ?? false;
    const prevAgents = previous?.continueAgentIds ?? [];
    const nextAgents =
      continueAgentIds === undefined
        ? prevAgents
        : [...new Set(continueAgentIds.filter((id) => id.length > 0 && id.length <= 128))].slice(
            0,
            TEAM_COMPUTERS_LIMITS.continueAgents,
          );
    const sameAgents = prevAgents.length === nextAgents.length && prevAgents.every((id) => nextAgents.includes(id));
    if (prevShare === shareWithOwner && sameAgents) return { shareRevoked: false, removedAgentIds: [] };
    const next: ClientComputerPolicyRecord = previous
      ? { ...previous, shareWithOwner, continueAgentIds: nextAgents }
      : { ownerMemberId, computerId, shareWithOwner, continueAgentIds: nextAgents, usage: [] };
    this.#records.set(key, next);
    this.#trim();
    this.#dirty = true;
    return {
      shareRevoked: prevShare && !shareWithOwner,
      removedAgentIds: prevAgents.filter((id) => !nextAgents.includes(id)),
    };
  }

  setShareWithOwner(ownerMemberId: string, computerId: string, shareWithOwner: boolean): boolean {
    const key = recordKey(ownerMemberId, computerId);
    const previous = this.#records.get(key);
    const changed = (previous?.shareWithOwner ?? false) !== shareWithOwner;
    if (!changed) return false;
    const next: ClientComputerPolicyRecord = previous
      ? { ...previous, shareWithOwner }
      : { ownerMemberId, computerId, shareWithOwner, continueAgentIds: [], usage: [] };
    this.#records.set(key, next);
    this.#trim();
    this.#dirty = true;
    return true;
  }

  recordUsage(input: ClientComputerUsageInput): void {
    const key = recordKey(input.ownerMemberId, input.computerId);
    const previous = this.#records.get(key);
    const entry: TeamComputerUsageEntry = {
      at: validTimestamp(input.at) ?? new Date().toISOString(),
      requesterMemberId: input.requesterMemberId.slice(0, 128),
      requesterName: input.requesterName.slice(0, TEAM_COMPUTERS_LIMITS.memberName),
      agentId: input.agentId.slice(0, 128),
      agentName: input.agentName.slice(0, TEAM_COMPUTERS_LIMITS.memberName),
      action: input.action.slice(0, TEAM_COMPUTERS_LIMITS.action),
      via: input.via,
      ...(input.channel === true ? { channel: true } : {}),
    };
    const next: ClientComputerPolicyRecord = previous
      ? { ...previous, usage: [entry, ...previous.usage].slice(0, CLIENT_COMPUTER_USAGE_STORED_LIMIT) }
      : {
          ownerMemberId: input.ownerMemberId,
          computerId: input.computerId,
          shareWithOwner: false,
          continueAgentIds: [],
          usage: [entry],
        };
    this.#records.set(key, next);
    this.#trim();
    this.#dirty = true;
  }

  #trim(): void {
    if (this.#records.size <= CLIENT_COMPUTER_POLICY_LIMIT) return;
    for (const [key, record] of this.#records) {
      if (this.#records.size <= CLIENT_COMPUTER_POLICY_LIMIT) break;
      if (!record.shareWithOwner && record.continueAgentIds.length === 0 && record.usage.length === 0)
        this.#records.delete(key);
    }
    for (const oldest of this.#records.keys()) {
      if (this.#records.size <= CLIENT_COMPUTER_POLICY_LIMIT) break;
      this.#records.delete(oldest);
    }
  }

  persist(): Effect.Effect<void> {
    return this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        if (!this.#dirty) return;
        this.#dirty = false;
        const payload = { version: 1, records: [...this.#records.values()] };
        const saved = yield* Effect.result(writePreferenceFile(this.#path, payload));
        if (Result.isFailure(saved)) {
          this.#dirty = true;
          logger.warn("The computer sharing policy file could not be saved.", toLogValue(saved.failure));
        }
      }),
    );
  }
}

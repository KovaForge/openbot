import { randomUUID } from "node:crypto";
import {
  APPROVAL_INBOX_KINDS,
  APPROVAL_INBOX_LIMITS,
  APPROVAL_INBOX_RESOLUTION_STATUSES,
  APPROVAL_INBOX_STATUSES,
  type ApprovalInboxItem,
  type ApprovalInboxKind,
  type ApprovalInboxResolutionStatus,
  type ApprovalInboxStatus,
  isSafeApprovalExternalUrl,
} from "@openbot/contracts/ipc-approvals-inbox";
import { isIdentifier } from "@openbot/contracts/ipc-bounded-values";
import { type DynamicRecord, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { Effect, Result, Semaphore } from "effect";
import { writeJsonFileAtomically } from "../atomic-json-file";
import { readVersionedJsonFile, type VersionedJsonFormat } from "../versioned-json-store";

export const APPROVALS_INBOX_FILE = "openbot-approvals-inbox-v1.json";

const STORED_VERSION = 1;
const logger = createOpenBotLogger("approvals-inbox");

interface StoredApprovalInboxItem extends ApprovalInboxItem {
  targetMemberId: string;
}

export interface PersistedApprovalsInbox {
  version: 1;
  items: StoredApprovalInboxItem[];
}

export interface ApprovalsInboxStore {
  load(): Effect.Effect<PersistedApprovalsInbox | null>;
  save(state: PersistedApprovalsInbox): Effect.Effect<void, unknown>;
}

export interface CreateApprovalInboxItemInput {
  targetMemberId: string;
  kind: ApprovalInboxKind;
  title: string;
  summary: string;
  recommendation?: string | null | undefined;
  externalUrl?: string | null | undefined;
  externalLabel?: string | null | undefined;
  dedupeKey?: string | null | undefined;
  sourceAgentId?: string | null | undefined;
  sourceChannelId?: string | null | undefined;
  sourceThreadId?: string | null | undefined;
  sourceLabel?: string | null | undefined;
}

export interface ResolveApprovalInboxTargetInput {
  id?: string | undefined;
  dedupeKey?: string | undefined;
  status: ApprovalInboxResolutionStatus;
  note?: string | null | undefined;
}

export interface DismissApprovalInboxTargetInput {
  id?: string | undefined;
  dedupeKey?: string | undefined;
}

export type ApprovalInboxStatusFilter = "pending" | "resolved" | "all";

export class ApprovalInboxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalInboxValidationError";
  }
}

export class ApprovalInboxNotFoundError extends Error {
  constructor(message = "Approval item not found.") {
    super(message);
    this.name = "ApprovalInboxNotFoundError";
  }
}

export class ApprovalInboxCapacityError extends Error {
  constructor(message = "The approvals inbox is full of pending items.") {
    super(message);
    this.name = "ApprovalInboxCapacityError";
  }
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    isString(value) &&
    value.length > 0 &&
    value.length <= APPROVAL_INBOX_LIMITS.timestamp &&
    Number.isFinite(Date.parse(value))
  );
}

function trimOptional(value: string | null | undefined, max: number, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isString(value)) throw new ApprovalInboxValidationError(`Invalid ${label}.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    throw new ApprovalInboxValidationError(`${label} must be at most ${max} characters.`);
  }
  return trimmed;
}

function trimRequired(value: string, max: number, label: string): string {
  if (!isString(value)) throw new ApprovalInboxValidationError(`Invalid ${label}.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new ApprovalInboxValidationError(`${label} is required.`);
  if (trimmed.length > max) {
    throw new ApprovalInboxValidationError(`${label} must be at most ${max} characters.`);
  }
  return trimmed;
}

function normalizeSummary(value: string): string {
  if (!isString(value)) throw new ApprovalInboxValidationError("Invalid summary.");
  const trimmed = value.trim();
  if (trimmed.length > APPROVAL_INBOX_LIMITS.summary) {
    throw new ApprovalInboxValidationError(`Summary must be at most ${APPROVAL_INBOX_LIMITS.summary} characters.`);
  }
  return trimmed;
}

function normalizeExternalUrl(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (!isString(value)) throw new ApprovalInboxValidationError("Invalid externalUrl.");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!isSafeApprovalExternalUrl(trimmed)) {
    throw new ApprovalInboxValidationError("externalUrl must be a valid http or https URL.");
  }
  return trimmed;
}

function normalizeNullableIdentifier(value: string | null | undefined, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isIdentifier(value)) throw new ApprovalInboxValidationError(`Invalid ${label}.`);
  return value;
}

function publicItem(stored: StoredApprovalInboxItem): ApprovalInboxItem {
  const { targetMemberId: _targetMemberId, ...item } = stored;
  return { ...item };
}

function decodeStoredItem(value: unknown): StoredApprovalInboxItem | null {
  if (!isDynamicRecord(value)) return null;
  if (!isIdentifier(value.targetMemberId)) return null;
  if (!isString(value.id) || value.id.length === 0 || value.id.length > APPROVAL_INBOX_LIMITS.id) return null;
  if (
    value.dedupeKey !== null &&
    (!isString(value.dedupeKey) || value.dedupeKey.length > APPROVAL_INBOX_LIMITS.dedupeKey)
  ) {
    return null;
  }
  if (!isOneOf(APPROVAL_INBOX_KINDS, value.kind)) return null;
  if (!isOneOf(APPROVAL_INBOX_STATUSES, value.status)) return null;
  if (!isString(value.title) || value.title.length === 0 || value.title.length > APPROVAL_INBOX_LIMITS.title) {
    return null;
  }
  if (!isString(value.summary) || value.summary.length > APPROVAL_INBOX_LIMITS.summary) return null;
  if (
    value.recommendation !== null &&
    (!isString(value.recommendation) || value.recommendation.length > APPROVAL_INBOX_LIMITS.recommendation)
  ) {
    return null;
  }
  if (value.externalUrl !== null && !isSafeApprovalExternalUrl(value.externalUrl)) return null;
  if (
    value.externalLabel !== null &&
    (!isString(value.externalLabel) || value.externalLabel.length > APPROVAL_INBOX_LIMITS.externalLabel)
  ) {
    return null;
  }
  if (value.sourceAgentId !== null && !isIdentifier(value.sourceAgentId)) return null;
  if (value.sourceChannelId !== null && !isIdentifier(value.sourceChannelId)) return null;
  if (value.sourceThreadId !== null && !isIdentifier(value.sourceThreadId)) return null;
  if (
    value.sourceLabel !== null &&
    (!isString(value.sourceLabel) || value.sourceLabel.length > APPROVAL_INBOX_LIMITS.sourceLabel)
  ) {
    return null;
  }
  if (
    value.resolutionNote !== null &&
    (!isString(value.resolutionNote) || value.resolutionNote.length > APPROVAL_INBOX_LIMITS.resolutionNote)
  ) {
    return null;
  }
  if (!isIsoTimestamp(value.createdAt) || !isIsoTimestamp(value.updatedAt)) return null;
  if (value.resolvedAt !== null && !isIsoTimestamp(value.resolvedAt)) return null;
  return {
    targetMemberId: value.targetMemberId,
    id: value.id,
    dedupeKey: value.dedupeKey,
    kind: value.kind,
    status: value.status,
    title: value.title,
    summary: value.summary,
    recommendation: value.recommendation,
    externalUrl: value.externalUrl,
    externalLabel: value.externalLabel,
    sourceAgentId: value.sourceAgentId,
    sourceChannelId: value.sourceChannelId,
    sourceThreadId: value.sourceThreadId,
    sourceLabel: value.sourceLabel,
    resolutionNote: value.resolutionNote,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    resolvedAt: value.resolvedAt,
  };
}

function compareDisplayOrder(left: ApprovalInboxItem, right: ApprovalInboxItem): number {
  const leftPending = left.status === "pending" ? 0 : 1;
  const rightPending = right.status === "pending" ? 0 : 1;
  if (leftPending !== rightPending) return leftPending - rightPending;
  const updatedDiff = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  if (updatedDiff !== 0) return updatedDiff;
  return Date.parse(right.createdAt) - Date.parse(left.createdAt);
}

function resolvedTimestamp(item: StoredApprovalInboxItem): number {
  return Date.parse(item.resolvedAt ?? item.updatedAt);
}

function pruneStoredItems(items: StoredApprovalInboxItem[]): StoredApprovalInboxItem[] {
  const pending: StoredApprovalInboxItem[] = [];
  const resolved: StoredApprovalInboxItem[] = [];
  for (const item of items) {
    if (item.status === "pending") pending.push(item);
    else resolved.push(item);
  }
  resolved.sort((left, right) => resolvedTimestamp(left) - resolvedTimestamp(right));
  const maxResolved = Math.max(
    0,
    Math.min(APPROVAL_INBOX_LIMITS.resolvedKeep, APPROVAL_INBOX_LIMITS.items - pending.length),
  );
  const keptResolved = resolved.length > maxResolved ? resolved.slice(resolved.length - maxResolved) : resolved;
  return [...pending, ...keptResolved];
}

function decodePersistedFile(file: DynamicRecord): PersistedApprovalsInbox {
  if (file.version !== STORED_VERSION || !Array.isArray(file.items)) {
    throw new Error("Invalid approvals inbox file.");
  }
  const items: StoredApprovalInboxItem[] = [];
  const seenIds = new Set<string>();
  for (const raw of file.items) {
    const decoded = decodeStoredItem(raw);
    if (!decoded || seenIds.has(decoded.id)) continue;
    seenIds.add(decoded.id);
    items.push(decoded);
  }
  return {
    version: STORED_VERSION,
    items: pruneStoredItems(items),
  };
}

const APPROVALS_INBOX_FORMAT: VersionedJsonFormat<PersistedApprovalsInbox> = {
  current: STORED_VERSION,
  releases: { [STORED_VERSION]: decodePersistedFile },
};

export function createApprovalsInboxFileStore(path: string): ApprovalsInboxStore {
  let writePath = path;
  return {
    load: () =>
      readVersionedJsonFile(path, APPROVALS_INBOX_FORMAT).pipe(
        Effect.map((loaded) => {
          writePath = loaded.writePath;
          return loaded.value;
        }),
      ),
    save: (state) => writeJsonFileAtomically(writePath, state, { createDirectory: true }),
  };
}

export interface ApprovalsInboxOptions {
  store?: ApprovalsInboxStore | undefined;
  changed?: ((memberId: string) => void) | undefined;
  now?: (() => number) | undefined;
}

export class ApprovalsInboxService {
  readonly #store: ApprovalsInboxStore | null;
  readonly #changed: (memberId: string) => void;
  readonly #now: () => number;
  readonly #writeLock = Semaphore.makeUnsafe(1);
  #items: StoredApprovalInboxItem[] = [];
  #restored: boolean;
  #dirty = false;

  constructor(options: ApprovalsInboxOptions = {}) {
    this.#store = options.store ?? null;
    this.#changed = options.changed ?? (() => undefined);
    this.#now = options.now ?? Date.now;
    this.#restored = this.#store === null;
  }

  restore(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (!this.#store) return;
      const loaded = yield* this.#store.load();
      if (loaded) {
        this.#items = loaded.items;
      }
      this.#restored = true;
      if (this.#dirty) yield* this.flush();
    });
  }

  flush(): Effect.Effect<void> {
    if (!this.#store) return Effect.void;
    const store = this.#store;
    return this.#writeLock.withPermit(
      Effect.gen({ self: this }, function* () {
        if (!this.#restored || !this.#dirty) return;
        this.#dirty = false;
        const snapshot: PersistedApprovalsInbox = {
          version: STORED_VERSION,
          items: this.#items.map((item) => ({ ...item })),
        };
        const saved = yield* Effect.result(store.save(snapshot));
        if (Result.isFailure(saved)) {
          this.#dirty = true;
          logger.warn("Approvals inbox could not be saved.", toLogValue(saved.failure));
        }
      }),
    );
  }

  list(memberId: string, filter: ApprovalInboxStatusFilter = "all"): ApprovalInboxItem[] {
    if (!isIdentifier(memberId)) return [];
    return this.#items
      .filter((item) => {
        if (item.targetMemberId !== memberId) return false;
        if (filter === "pending") return item.status === "pending";
        if (filter === "resolved") return item.status !== "pending";
        return true;
      })
      .map(publicItem)
      .sort(compareDisplayOrder);
  }

  readonly create = Effect.fn("ApprovalsInbox.create")(function* (
    this: ApprovalsInboxService,
    input: CreateApprovalInboxItemInput,
  ) {
    if (!isIdentifier(input.targetMemberId)) {
      return yield* Effect.fail(new ApprovalInboxValidationError("Invalid targetMemberId."));
    }
    if (!isOneOf(APPROVAL_INBOX_KINDS, input.kind)) {
      return yield* Effect.fail(new ApprovalInboxValidationError("Invalid approval kind."));
    }
    let title: string;
    let summary: string;
    let recommendation: string | null;
    let externalUrl: string | null;
    let externalLabel: string | null;
    let dedupeKey: string | null;
    let sourceAgentId: string | null;
    let sourceChannelId: string | null;
    let sourceThreadId: string | null;
    let sourceLabel: string | null;
    try {
      title = trimRequired(input.title, APPROVAL_INBOX_LIMITS.title, "Title");
      summary = normalizeSummary(input.summary);
      recommendation = trimOptional(input.recommendation, APPROVAL_INBOX_LIMITS.recommendation, "Recommendation");
      externalUrl = normalizeExternalUrl(input.externalUrl);
      externalLabel = trimOptional(input.externalLabel, APPROVAL_INBOX_LIMITS.externalLabel, "External label");
      dedupeKey = trimOptional(input.dedupeKey, APPROVAL_INBOX_LIMITS.dedupeKey, "Dedupe key");
      sourceAgentId = normalizeNullableIdentifier(input.sourceAgentId, "sourceAgentId");
      sourceChannelId = normalizeNullableIdentifier(input.sourceChannelId, "sourceChannelId");
      sourceThreadId = normalizeNullableIdentifier(input.sourceThreadId, "sourceThreadId");
      sourceLabel = trimOptional(input.sourceLabel, APPROVAL_INBOX_LIMITS.sourceLabel, "Source label");
    } catch (error) {
      if (error instanceof ApprovalInboxValidationError) return yield* Effect.fail(error);
      throw error;
    }
    const nowIso = new Date(this.#now()).toISOString();

    const existing = dedupeKey
      ? this.#items.find(
          (item) =>
            item.targetMemberId === input.targetMemberId && item.dedupeKey === dedupeKey && item.status === "pending",
        )
      : undefined;

    if (existing) {
      const unchanged =
        existing.kind === input.kind &&
        existing.title === title &&
        existing.summary === summary &&
        existing.recommendation === recommendation &&
        existing.externalUrl === externalUrl &&
        existing.externalLabel === externalLabel &&
        existing.sourceAgentId === sourceAgentId &&
        existing.sourceChannelId === sourceChannelId &&
        existing.sourceThreadId === sourceThreadId &&
        existing.sourceLabel === sourceLabel;
      if (unchanged) {
        return { item: publicItem(existing), upserted: true as const };
      }
      existing.kind = input.kind;
      existing.title = title;
      existing.summary = summary;
      existing.recommendation = recommendation;
      existing.externalUrl = externalUrl;
      existing.externalLabel = externalLabel;
      existing.sourceAgentId = sourceAgentId;
      existing.sourceChannelId = sourceChannelId;
      existing.sourceThreadId = sourceThreadId;
      existing.sourceLabel = sourceLabel;
      existing.updatedAt = nowIso;
      this.#dirty = true;
      yield* this.flush();
      this.#changed(input.targetMemberId);
      return { item: publicItem(existing), upserted: true as const };
    }

    const pendingCount = this.#items.reduce((count, item) => count + (item.status === "pending" ? 1 : 0), 0);
    if (pendingCount >= APPROVAL_INBOX_LIMITS.items) {
      return yield* Effect.fail(new ApprovalInboxCapacityError());
    }

    const created: StoredApprovalInboxItem = {
      targetMemberId: input.targetMemberId,
      id: randomUUID(),
      dedupeKey,
      kind: input.kind,
      status: "pending",
      title,
      summary,
      recommendation,
      externalUrl,
      externalLabel,
      sourceAgentId,
      sourceChannelId,
      sourceThreadId,
      sourceLabel,
      resolutionNote: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      resolvedAt: null,
    };
    this.#items = pruneStoredItems([...this.#items, created]);
    this.#dirty = true;
    yield* this.flush();
    this.#changed(input.targetMemberId);
    return { item: publicItem(created), upserted: false as const };
  });

  readonly resolve = Effect.fn("ApprovalsInbox.resolve")(function* (
    this: ApprovalsInboxService,
    memberId: string,
    input: ResolveApprovalInboxTargetInput,
  ) {
    if (!isIdentifier(memberId)) return yield* Effect.fail(new ApprovalInboxNotFoundError());
    if (!isOneOf(APPROVAL_INBOX_RESOLUTION_STATUSES, input.status)) {
      return yield* Effect.fail(new ApprovalInboxValidationError("Invalid resolution status."));
    }
    let id: string | null;
    let dedupeKey: string | null;
    let note: string | null;
    try {
      id = trimOptional(input.id, APPROVAL_INBOX_LIMITS.id, "ID");
      dedupeKey = trimOptional(input.dedupeKey, APPROVAL_INBOX_LIMITS.dedupeKey, "Dedupe key");
      if (!id && !dedupeKey) {
        return yield* Effect.fail(new ApprovalInboxValidationError("Provide id or dedupeKey."));
      }
      note = trimOptional(input.note, APPROVAL_INBOX_LIMITS.resolutionNote, "Note");
    } catch (error) {
      if (error instanceof ApprovalInboxValidationError) return yield* Effect.fail(error);
      throw error;
    }
    const target = this.#findOwnedTarget(memberId, id, dedupeKey);
    if (!target) return yield* Effect.fail(new ApprovalInboxNotFoundError());

    const nowIso = new Date(this.#now()).toISOString();
    target.status = input.status;
    target.resolutionNote = note;
    target.updatedAt = nowIso;
    target.resolvedAt = nowIso;
    this.#items = pruneStoredItems(this.#items);
    this.#dirty = true;
    yield* this.flush();
    this.#changed(memberId);
    return publicItem(target);
  });

  readonly dismiss = Effect.fn("ApprovalsInbox.dismiss")(function* (
    this: ApprovalsInboxService,
    memberId: string,
    targetInput: DismissApprovalInboxTargetInput,
  ) {
    if (!isIdentifier(memberId)) return yield* Effect.fail(new ApprovalInboxNotFoundError());
    let id: string | null;
    let dedupeKey: string | null;
    try {
      id = trimOptional(targetInput.id, APPROVAL_INBOX_LIMITS.id, "ID");
      dedupeKey = trimOptional(targetInput.dedupeKey, APPROVAL_INBOX_LIMITS.dedupeKey, "Dedupe key");
      if (!id && !dedupeKey) {
        return yield* Effect.fail(new ApprovalInboxValidationError("Provide id or dedupeKey."));
      }
    } catch (error) {
      if (error instanceof ApprovalInboxValidationError) return yield* Effect.fail(error);
      throw error;
    }
    const target = this.#items.find(
      (item) =>
        item.targetMemberId === memberId &&
        item.status === "pending" &&
        (id ? item.id === id : item.dedupeKey === dedupeKey),
    );
    if (!target) return yield* Effect.fail(new ApprovalInboxNotFoundError());
    this.#items = this.#items.filter((item) => item.id !== target.id);
    this.#dirty = true;
    yield* this.flush();
    this.#changed(memberId);
    return { dismissed: true as const, id: target.id };
  });

  #findOwnedTarget(memberId: string, id: string | null, dedupeKey: string | null): StoredApprovalInboxItem | undefined {
    if (id) {
      return this.#items.find((item) => item.targetMemberId === memberId && item.id === id);
    }
    if (!dedupeKey) return undefined;
    const pendingMatch = this.#items.find(
      (item) => item.targetMemberId === memberId && item.dedupeKey === dedupeKey && item.status === "pending",
    );
    if (pendingMatch) return pendingMatch;
    const resolvedMatches = this.#items
      .filter((item) => item.targetMemberId === memberId && item.dedupeKey === dedupeKey)
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
    return resolvedMatches[0];
  }
}

export function isApprovalInboxStatus(value: unknown): value is ApprovalInboxStatus {
  return isOneOf(APPROVAL_INBOX_STATUSES, value);
}

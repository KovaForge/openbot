import { INPUT_LIMITS } from "./input-limits";
import { isBoundedString, isFiniteNumber, isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isString } from "./runtime-values";

export type BoardCardStatus = "backlog" | "scheduled" | "ready" | "in_progress" | "needs_you" | "done" | "cancelled";

export type BoardNeedsYouKind = "approval" | "question" | "failure" | "channel_unavailable" | "stopped";

export interface BoardEvidenceLink {
  label: string;
  url: string;
}

export interface BoardCardSource {
  url: string;
  repo: string | null;
  number: number | null;
  action: string | null;
}

export interface BoardCardPart {
  taskId: string;
  agentId: string | null;
  state: string;
  error: string | null;
  needsYouKind: BoardNeedsYouKind | null;
}

export type BoardSafetyCheckVoidReason = "changed" | "source_changed" | "not_allowed";
export type BoardSafetyCheckHoldReason = "busy" | "load_unknown" | "quota_low" | "quota_unknown";

export interface BoardSafetyCheck {
  checkedByName: string;
  routineName: string;
  checkedAt: string;
  verdict: "pass";
  reason: string;
  voidedAt: string | null;
  voidReason: BoardSafetyCheckVoidReason | null;
  holdReason: BoardSafetyCheckHoldReason | null;
}

export const MAX_BOARD_SAFETY_REASON = 500;
export const MAX_BOARD_OUTSIDE_ROUTINES = 32;
export const MAX_BOARD_ROUTINE_OPTIONS = 500;

export interface BoardOutsideStartRoutine {
  id: string;
  name: string;
  agentName: string;
  hash: string;
  changed: boolean;
}

export interface BoardOutsideStartChoice {
  id: string;
  hash: string;
}

export interface BoardOutsideStartSettings {
  enabled: boolean;
  routineIds: string[];
  routines: BoardOutsideStartRoutine[];
}

export interface SetBoardOutsideStartInput {
  enabled: boolean;
  routines: BoardOutsideStartChoice[];
}

export interface BoardCard {
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  channelId: string;
  channelTitle: string | null;
  channelAccessible: boolean;
  startAt: string | null;
  dueAt: string | null;
  effectiveStartAt: string | null;
  tags: string[];
  rank: number;
  released: boolean;
  cancelledAt: string | null;
  completedAt: string | null;
  requestMessageId: string | null;
  submissionId: string | null;
  createdByPersonId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  status: BoardCardStatus;
  overdue: boolean;
  atRisk: boolean;
  waitingForQuota: boolean;
  quotaResetAt: string | null;
  quotaResetUnknown: boolean;
  needsYouKind: BoardNeedsYouKind | null;
  needsYouReason: string | null;
  assignedAgentIds: string[];
  lastUpdate: string | null;
  evidenceLinks: BoardEvidenceLink[];
  parts: BoardCardPart[];
  subtaskCount: number;
  completedSubtaskCount: number;
  inMyDay: boolean;
  myDayAddedAt: string | null;
  isRollup: boolean;
  canEdit: boolean;
  canStop: boolean;
  canRetry: boolean;
  source?: BoardCardSource;
  external?: boolean;
  safetyCheck?: BoardSafetyCheck;
}

export interface BoardSnapshot {
  revision: number;
  timeZone: string;
  overdueOutsideMyDayCount: number;
  cards: BoardCard[];
  doneTotalCount?: number;
  doneHasMore?: boolean;
  doneNextCursor?: string | null;
}

export interface ListBoardDonePageInput {
  after?: string | null;
  limit?: number;
}

export interface BoardDonePage {
  revision: number;
  cards: BoardCard[];
  totalCount: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface GetBoardCardDetailsInput {
  cardId: string;
}

export interface BoardCardDetails {
  card: BoardCard;
  subtasks: BoardCard[];
}

export interface CreateBoardCardInput {
  title: string;
  description: string;
  channelId?: string;
  startAt?: string | null;
  dueAt?: string | null;
  tags?: string[];
  released?: boolean;
  parentId?: string | null;
  addToMyDay?: boolean;
}

export interface UpdateBoardCardInput {
  cardId: string;
  title?: string;
  description?: string;
  channelId?: string;
  startAt?: string | null;
  dueAt?: string | null;
  tags?: string[];
  released?: boolean;
}

export interface ReorderBoardCardsInput {
  parentId: string | null;
  cardIds: string[];
}

export interface SetBoardCardMyDayInput {
  cardId: string;
  inMyDay: boolean;
}

export interface CancelBoardCardInput {
  cardId: string;
  confirmStopRunning?: boolean;
}

export interface BoardActiveSubtask {
  cardId: string;
  title: string;
  channelId: string;
}

export interface CancelBoardCardResult {
  cancelled: boolean;
  requiresConfirmation: boolean;
  activeSubtasks: BoardActiveSubtask[];
  snapshot: BoardSnapshot;
}

export interface StopBoardCardInput {
  cardId: string;
  taskId?: string;
}

export interface RetryBoardCardInput {
  cardId: string;
  taskId?: string;
}

export interface BoardChangedEvent {
  serverId: string;
  revision: number;
}

const BOARD_STATUSES = new Set<string>([
  "backlog",
  "scheduled",
  "ready",
  "in_progress",
  "needs_you",
  "done",
  "cancelled",
]);

const BOARD_NEEDS_YOU_KINDS = new Set<string>(["approval", "question", "failure", "channel_unavailable", "stopped"]);

export const MAX_BOARD_TITLE = 200;
export const MAX_BOARD_DESCRIPTION = 32_000;
export const MAX_BOARD_TAG = 64;
export const MAX_BOARD_TAGS = 20;
export const MAX_BOARD_CARDS = 2_000;
export const DEFAULT_BOARD_DONE_PAGE_LIMIT = 50;
export const MAX_BOARD_DONE_PAGE_LIMIT = 200;
const MAX_BOARD_SOURCE_URL = 2_048;
const MAX_BOARD_PARTS = 64;
const MAX_BOARD_EVIDENCE = 32;

function isBoardCardStatus(value: unknown): value is BoardCardStatus {
  return isString(value) && BOARD_STATUSES.has(value);
}

function isBoardNeedsYouKind(value: unknown): value is BoardNeedsYouKind {
  return isString(value) && BOARD_NEEDS_YOU_KINDS.has(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return isString(value) && value.length > 0 && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

function isBoundedStringArray(value: unknown, maxItems: number, maxLength: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((entry) => isBoundedString(entry, maxLength) && entry.length > 0)
  );
}

export function isBoardEvidenceLink(value: unknown): value is BoardEvidenceLink {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.label, 256) &&
    value.label.length > 0 &&
    isBoundedString(value.url, 2_048) &&
    value.url.length > 0
  );
}

function isBoardSourceUrl(value: unknown): value is string {
  if (!isBoundedString(value, MAX_BOARD_SOURCE_URL) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
}

export function isBoardCardSource(value: unknown): value is BoardCardSource {
  return (
    isDynamicRecord(value) &&
    isBoardSourceUrl(value.url) &&
    (value.repo === null || (isBoundedString(value.repo, 200) && /^[\w.-]+\/[\w.-]+$/u.test(value.repo))) &&
    (value.number === null ||
      (typeof value.number === "number" && Number.isSafeInteger(value.number) && value.number > 0)) &&
    (value.action === null || (isBoundedString(value.action, 64) && /^[a-z0-9][a-z0-9_-]*$/u.test(value.action)))
  );
}

export function isBoardCardPart(value: unknown): value is BoardCardPart {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.taskId, INPUT_LIMITS.identifier) &&
    value.taskId.length > 0 &&
    isNullableBoundedString(value.agentId, INPUT_LIMITS.identifier) &&
    isBoundedString(value.state, 64) &&
    isNullableBoundedString(value.error, 4_000) &&
    (value.needsYouKind === null || isBoardNeedsYouKind(value.needsYouKind))
  );
}

function isBoardSafetyCheck(value: unknown): value is BoardSafetyCheck {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.checkedByName, 256) &&
    isBoundedString(value.routineName, 256) &&
    isIsoTimestamp(value.checkedAt) &&
    value.verdict === "pass" &&
    isBoundedString(value.reason, MAX_BOARD_SAFETY_REASON) &&
    (value.voidedAt === null || isIsoTimestamp(value.voidedAt)) &&
    (value.voidReason === null ||
      value.voidReason === "changed" ||
      value.voidReason === "source_changed" ||
      value.voidReason === "not_allowed") &&
    (value.holdReason === null ||
      value.holdReason === "busy" ||
      value.holdReason === "load_unknown" ||
      value.holdReason === "quota_low" ||
      value.holdReason === "quota_unknown")
  );
}

function isRoutineIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_BOARD_OUTSIDE_ROUTINES &&
    value.every((id) => isBoundedString(id, INPUT_LIMITS.identifier) && id.length > 0)
  );
}

function isRoutineChoice(value: unknown): value is BoardOutsideStartChoice {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, INPUT_LIMITS.identifier) &&
    value.id.length > 0 &&
    isBoundedString(value.hash, INPUT_LIMITS.identifier) &&
    value.hash.length > 0
  );
}

export function isSetBoardOutsideStartInput(value: unknown): value is SetBoardOutsideStartInput {
  return (
    isDynamicRecord(value) &&
    typeof value.enabled === "boolean" &&
    Array.isArray(value.routines) &&
    value.routines.length <= MAX_BOARD_OUTSIDE_ROUTINES &&
    value.routines.every(isRoutineChoice)
  );
}

export function parseSetBoardOutsideStartInput(value: unknown): SetBoardOutsideStartInput {
  if (!isSetBoardOutsideStartInput(value)) throw new Error("Invalid outside card setting.");
  return { enabled: value.enabled, routines: value.routines.map(({ id, hash }) => ({ id, hash })) };
}

export function decodeBoardOutsideStartSettings(value: unknown): BoardOutsideStartSettings {
  if (
    isDynamicRecord(value) &&
    typeof value.enabled === "boolean" &&
    isRoutineIdList(value.routineIds) &&
    Array.isArray(value.routines) &&
    value.routines.length <= MAX_BOARD_ROUTINE_OPTIONS
  ) {
    const routines = value.routines.map((routine) => {
      if (
        !isDynamicRecord(routine) ||
        !isBoundedString(routine.id, INPUT_LIMITS.identifier) ||
        !isBoundedString(routine.name, 256) ||
        !isBoundedString(routine.agentName, 256) ||
        !isBoundedString(routine.hash, INPUT_LIMITS.identifier) ||
        typeof routine.changed !== "boolean"
      )
        throw new Error("Invalid outside card setting.");
      return {
        id: routine.id,
        name: routine.name,
        agentName: routine.agentName,
        hash: routine.hash,
        changed: routine.changed,
      };
    });
    return { enabled: value.enabled, routineIds: [...value.routineIds], routines };
  }
  throw new Error("Invalid outside card setting.");
}

export function decodeOptionalBoardOutsideStartSettings(value: unknown): BoardOutsideStartSettings | null {
  return value === null ? null : decodeBoardOutsideStartSettings(value);
}

export function isBoardCard(value: unknown): value is BoardCard {
  return (
    isDynamicRecord(value) &&
    (value.safetyCheck === undefined || isBoardSafetyCheck(value.safetyCheck)) &&
    isBoundedString(value.id, INPUT_LIMITS.identifier) &&
    value.id.length > 0 &&
    isNullableBoundedString(value.parentId, INPUT_LIMITS.identifier) &&
    isBoundedString(value.title, MAX_BOARD_TITLE) &&
    isBoundedString(value.description, MAX_BOARD_DESCRIPTION) &&
    isBoundedString(value.channelId, INPUT_LIMITS.identifier) &&
    value.channelId.length > 0 &&
    isNullableBoundedString(value.channelTitle, 256) &&
    typeof value.channelAccessible === "boolean" &&
    (value.startAt === null || isIsoTimestamp(value.startAt)) &&
    (value.dueAt === null || isIsoTimestamp(value.dueAt)) &&
    (value.effectiveStartAt === null || isIsoTimestamp(value.effectiveStartAt)) &&
    isBoundedStringArray(value.tags, MAX_BOARD_TAGS, MAX_BOARD_TAG) &&
    isFiniteNumber(value.rank) &&
    typeof value.released === "boolean" &&
    (value.cancelledAt === null || isIsoTimestamp(value.cancelledAt)) &&
    (value.completedAt === null || isIsoTimestamp(value.completedAt)) &&
    isNullableBoundedString(value.requestMessageId, INPUT_LIMITS.identifier) &&
    isNullableBoundedString(value.submissionId, INPUT_LIMITS.identifier) &&
    isBoundedString(value.createdByPersonId, INPUT_LIMITS.identifier) &&
    isBoundedString(value.createdByName, 256) &&
    isIsoTimestamp(value.createdAt) &&
    isIsoTimestamp(value.updatedAt) &&
    isBoardCardStatus(value.status) &&
    typeof value.overdue === "boolean" &&
    typeof value.atRisk === "boolean" &&
    typeof value.waitingForQuota === "boolean" &&
    (value.quotaResetAt === null || isIsoTimestamp(value.quotaResetAt)) &&
    typeof value.quotaResetUnknown === "boolean" &&
    (value.needsYouKind === null || isBoardNeedsYouKind(value.needsYouKind)) &&
    isNullableBoundedString(value.needsYouReason, 4_000) &&
    isBoundedStringArray(value.assignedAgentIds, 64, INPUT_LIMITS.identifier) &&
    isNullableBoundedString(value.lastUpdate, 4_000) &&
    Array.isArray(value.evidenceLinks) &&
    value.evidenceLinks.length <= MAX_BOARD_EVIDENCE &&
    value.evidenceLinks.every(isBoardEvidenceLink) &&
    Array.isArray(value.parts) &&
    value.parts.length <= MAX_BOARD_PARTS &&
    value.parts.every(isBoardCardPart) &&
    isFiniteNumber(value.subtaskCount) &&
    isFiniteNumber(value.completedSubtaskCount) &&
    typeof value.inMyDay === "boolean" &&
    (value.myDayAddedAt === null || isIsoTimestamp(value.myDayAddedAt)) &&
    typeof value.isRollup === "boolean" &&
    typeof value.canEdit === "boolean" &&
    typeof value.canStop === "boolean" &&
    typeof value.canRetry === "boolean" &&
    (value.source === undefined || isBoardCardSource(value.source)) &&
    (value.external === undefined || typeof value.external === "boolean")
  );
}

export function isBoardSnapshot(value: unknown): value is BoardSnapshot {
  return (
    isDynamicRecord(value) &&
    isFiniteNumber(value.revision) &&
    isBoundedString(value.timeZone, 128) &&
    value.timeZone.length > 0 &&
    isFiniteNumber(value.overdueOutsideMyDayCount) &&
    Array.isArray(value.cards) &&
    value.cards.length <= MAX_BOARD_CARDS &&
    value.cards.every(isBoardCard) &&
    (value.doneTotalCount === undefined || (isFiniteNumber(value.doneTotalCount) && value.doneTotalCount >= 0)) &&
    (value.doneHasMore === undefined || typeof value.doneHasMore === "boolean") &&
    (value.doneNextCursor === undefined || isNullableBoundedString(value.doneNextCursor, INPUT_LIMITS.identifier))
  );
}

export function decodeBoardSnapshot(value: unknown): BoardSnapshot {
  if (!isBoardSnapshot(value)) throw new Error("Invalid board snapshot.");
  return value;
}

export function isListBoardDonePageInput(value: unknown): value is ListBoardDonePageInput {
  if (!isDynamicRecord(value)) return false;
  if (value.after !== undefined && !isNullableBoundedString(value.after, INPUT_LIMITS.identifier)) return false;
  if (
    value.limit !== undefined &&
    (typeof value.limit !== "number" ||
      !Number.isSafeInteger(value.limit) ||
      value.limit < 1 ||
      value.limit > MAX_BOARD_DONE_PAGE_LIMIT)
  ) {
    return false;
  }
  return true;
}

export function parseListBoardDonePageInput(value: unknown): ListBoardDonePageInput {
  if (!isListBoardDonePageInput(value)) throw new Error("Invalid board done page input.");
  return value;
}

export function isBoardDonePage(value: unknown): value is BoardDonePage {
  return (
    isDynamicRecord(value) &&
    isFiniteNumber(value.revision) &&
    Array.isArray(value.cards) &&
    value.cards.length <= MAX_BOARD_CARDS &&
    value.cards.every(isBoardCard) &&
    isFiniteNumber(value.totalCount) &&
    value.totalCount >= 0 &&
    typeof value.hasMore === "boolean" &&
    isNullableBoundedString(value.nextCursor, INPUT_LIMITS.identifier)
  );
}

export function decodeBoardDonePage(value: unknown): BoardDonePage {
  if (!isBoardDonePage(value)) throw new Error("Invalid board done page.");
  return value;
}

export function isGetBoardCardDetailsInput(value: unknown): value is GetBoardCardDetailsInput {
  return isDynamicRecord(value) && isBoundedString(value.cardId, INPUT_LIMITS.identifier) && value.cardId.length > 0;
}

export function parseGetBoardCardDetailsInput(value: unknown): GetBoardCardDetailsInput {
  if (!isGetBoardCardDetailsInput(value)) throw new Error("Invalid board card details input.");
  return value;
}

export function isBoardCardDetails(value: unknown): value is BoardCardDetails {
  return (
    isDynamicRecord(value) &&
    isBoardCard(value.card) &&
    Array.isArray(value.subtasks) &&
    value.subtasks.length <= MAX_BOARD_CARDS &&
    value.subtasks.every(isBoardCard)
  );
}

export function decodeBoardCardDetails(value: unknown): BoardCardDetails {
  if (!isBoardCardDetails(value)) throw new Error("Invalid board card details.");
  return value;
}

export function decodeOptionalBoardCardDetails(value: unknown): BoardCardDetails | null {
  return value === null ? null : decodeBoardCardDetails(value);
}

export function decodeBoardCard(value: unknown): BoardCard {
  if (!isBoardCard(value)) throw new Error("Invalid board card.");
  return value;
}

export function isBoardActiveSubtask(value: unknown): value is BoardActiveSubtask {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.cardId, INPUT_LIMITS.identifier) &&
    value.cardId.length > 0 &&
    isBoundedString(value.title, MAX_BOARD_TITLE) &&
    isBoundedString(value.channelId, INPUT_LIMITS.identifier) &&
    value.channelId.length > 0
  );
}

export function isCancelBoardCardResult(value: unknown): value is CancelBoardCardResult {
  return (
    isDynamicRecord(value) &&
    typeof value.cancelled === "boolean" &&
    typeof value.requiresConfirmation === "boolean" &&
    Array.isArray(value.activeSubtasks) &&
    value.activeSubtasks.length <= MAX_BOARD_CARDS &&
    value.activeSubtasks.every(isBoardActiveSubtask) &&
    isBoardSnapshot(value.snapshot)
  );
}

export function decodeCancelBoardCardResult(value: unknown): CancelBoardCardResult {
  if (!isCancelBoardCardResult(value)) throw new Error("Invalid board cancel result.");
  return value;
}

export function isCreateBoardCardInput(value: unknown): value is CreateBoardCardInput {
  if (!isDynamicRecord(value)) return false;
  if (!isBoundedString(value.title, MAX_BOARD_TITLE) || value.title.trim().length === 0) return false;
  if (!isBoundedString(value.description, MAX_BOARD_DESCRIPTION)) return false;
  if (value.channelId !== undefined && (!isBoundedString(value.channelId, INPUT_LIMITS.identifier) || !value.channelId))
    return false;
  if (value.startAt !== undefined && value.startAt !== null && !isIsoTimestamp(value.startAt)) return false;
  if (value.dueAt !== undefined && value.dueAt !== null && !isIsoTimestamp(value.dueAt)) return false;
  if (value.tags !== undefined && !isBoundedStringArray(value.tags, MAX_BOARD_TAGS, MAX_BOARD_TAG)) return false;
  if (value.released !== undefined && typeof value.released !== "boolean") return false;
  if (value.parentId !== undefined && !isNullableBoundedString(value.parentId, INPUT_LIMITS.identifier)) return false;
  if (value.addToMyDay !== undefined && typeof value.addToMyDay !== "boolean") return false;
  return true;
}

export function parseCreateBoardCardInput(value: unknown): CreateBoardCardInput {
  if (!isCreateBoardCardInput(value)) throw new Error("Invalid board card create input.");
  return value;
}

export function isUpdateBoardCardInput(value: unknown): value is UpdateBoardCardInput {
  if (!isDynamicRecord(value)) return false;
  if (!isBoundedString(value.cardId, INPUT_LIMITS.identifier) || value.cardId.length === 0) return false;
  if (value.title !== undefined && (!isBoundedString(value.title, MAX_BOARD_TITLE) || value.title.trim().length === 0))
    return false;
  if (value.description !== undefined && !isBoundedString(value.description, MAX_BOARD_DESCRIPTION)) return false;
  if (value.channelId !== undefined && (!isBoundedString(value.channelId, INPUT_LIMITS.identifier) || !value.channelId))
    return false;
  if (value.startAt !== undefined && value.startAt !== null && !isIsoTimestamp(value.startAt)) return false;
  if (value.dueAt !== undefined && value.dueAt !== null && !isIsoTimestamp(value.dueAt)) return false;
  if (value.tags !== undefined && !isBoundedStringArray(value.tags, MAX_BOARD_TAGS, MAX_BOARD_TAG)) return false;
  if (value.released !== undefined && typeof value.released !== "boolean") return false;
  return true;
}

export function parseUpdateBoardCardInput(value: unknown): UpdateBoardCardInput {
  if (!isUpdateBoardCardInput(value)) throw new Error("Invalid board card update input.");
  return value;
}

export function isReorderBoardCardsInput(value: unknown): value is ReorderBoardCardsInput {
  return (
    isDynamicRecord(value) &&
    isNullableBoundedString(value.parentId, INPUT_LIMITS.identifier) &&
    isBoundedStringArray(value.cardIds, MAX_BOARD_CARDS, INPUT_LIMITS.identifier)
  );
}

export function parseReorderBoardCardsInput(value: unknown): ReorderBoardCardsInput {
  if (!isReorderBoardCardsInput(value)) throw new Error("Invalid board reorder input.");
  return value;
}

export function isSetBoardCardMyDayInput(value: unknown): value is SetBoardCardMyDayInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.cardId, INPUT_LIMITS.identifier) &&
    value.cardId.length > 0 &&
    typeof value.inMyDay === "boolean"
  );
}

export function parseSetBoardCardMyDayInput(value: unknown): SetBoardCardMyDayInput {
  if (!isSetBoardCardMyDayInput(value)) throw new Error("Invalid board My Day input.");
  return value;
}

export function isCancelBoardCardInput(value: unknown): value is CancelBoardCardInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.cardId, INPUT_LIMITS.identifier) &&
    value.cardId.length > 0 &&
    (value.confirmStopRunning === undefined || typeof value.confirmStopRunning === "boolean")
  );
}

export function parseCancelBoardCardInput(value: unknown): CancelBoardCardInput {
  if (!isCancelBoardCardInput(value)) throw new Error("Invalid board cancel input.");
  return value;
}

export function isStopBoardCardInput(value: unknown): value is StopBoardCardInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.cardId, INPUT_LIMITS.identifier) &&
    value.cardId.length > 0 &&
    (value.taskId === undefined || (isBoundedString(value.taskId, INPUT_LIMITS.identifier) && value.taskId.length > 0))
  );
}

export function parseStopBoardCardInput(value: unknown): StopBoardCardInput {
  if (!isStopBoardCardInput(value)) throw new Error("Invalid board stop input.");
  return value;
}

export function isRetryBoardCardInput(value: unknown): value is RetryBoardCardInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.cardId, INPUT_LIMITS.identifier) &&
    value.cardId.length > 0 &&
    (value.taskId === undefined || (isBoundedString(value.taskId, INPUT_LIMITS.identifier) && value.taskId.length > 0))
  );
}

export function parseRetryBoardCardInput(value: unknown): RetryBoardCardInput {
  if (!isRetryBoardCardInput(value)) throw new Error("Invalid board retry input.");
  return value;
}

export function isBoardChangedEvent(value: unknown): value is BoardChangedEvent {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.serverId, INPUT_LIMITS.identifier) &&
    value.serverId.length > 0 &&
    isFiniteNumber(value.revision)
  );
}

export function decodeBoardChangedEvent(value: unknown): BoardChangedEvent {
  if (!isBoardChangedEvent(value)) throw new Error("Invalid board changed event.");
  return value;
}

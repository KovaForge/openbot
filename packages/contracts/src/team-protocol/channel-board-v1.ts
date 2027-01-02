import {
  type BoardActiveSubtask,
  type BoardCard,
  type BoardCardDetails,
  type BoardCardPart,
  type BoardCardSource,
  type BoardDonePage,
  type BoardEvidenceLink,
  type BoardOutsideStartSettings,
  type BoardSafetyCheck,
  type BoardSnapshot,
  type CancelBoardCardInput,
  type CancelBoardCardResult,
  type CreateBoardCardInput,
  decodeBoardCard,
  decodeBoardCardDetails,
  decodeBoardDonePage,
  decodeBoardOutsideStartSettings,
  decodeBoardSnapshot,
  decodeCancelBoardCardResult,
  type GetBoardCardDetailsInput,
  type ListBoardDonePageInput,
  parseCancelBoardCardInput,
  parseCreateBoardCardInput,
  parseGetBoardCardDetailsInput,
  parseListBoardDonePageInput,
  parseReorderBoardCardsInput,
  parseRetryBoardCardInput,
  parseSetBoardCardMyDayInput,
  parseSetBoardOutsideStartInput,
  parseStopBoardCardInput,
  parseUpdateBoardCardInput,
  type ReorderBoardCardsInput,
  type RetryBoardCardInput,
  type SetBoardCardMyDayInput,
  type SetBoardOutsideStartInput,
  type StopBoardCardInput,
  type UpdateBoardCardInput,
} from "../ipc-channel-board";
import { isDynamicRecord } from "../runtime-values";
import { type AdminDecoder, adminRoute, empty, type OptionalRouteCodec } from "./admin-wire";
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const CHANNEL_BOARD_CAPABILITY = "channel-board-v1";
export const CHANNEL_BOARD_PAGES_CAPABILITY = "channel-board-pages-v1";
export const CHANNEL_BOARD_OUTSIDE_START_CAPABILITY = "channel-board-outside-start-v1";

export const CHANNEL_BOARD_ROUTES = {
  list: "/v1/board",
  listDone: "/v1/board/done",
  outsideStart: "/v1/board/outside-start",
  setOutsideStart: "/v1/board/outside-start/set",
  cardDetails: "/v1/board/cards/details",
  create: "/v1/board/cards/create",
  update: "/v1/board/cards/update",
  reorder: "/v1/board/cards/reorder",
  setMyDay: "/v1/board/cards/my-day",
  cancel: "/v1/board/cards/cancel",
  stop: "/v1/board/cards/stop",
  retry: "/v1/board/cards/retry",
} as const;

export type ChannelBoardEvent = { type: "board-changed"; revision: number };

export function channelBoardEvent(value: unknown): ChannelBoardEvent | null {
  if (!isDynamicRecord(value) || value.type !== "board-changed") return null;
  const revision = value.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return null;
  return { type: "board-changed", revision };
}

function evidenceJson(link: BoardEvidenceLink): TeamProtocolV2Json {
  return { label: link.label, url: link.url };
}

function sourceJson(source: BoardCardSource): TeamProtocolV2Json {
  return { url: source.url, repo: source.repo, number: source.number, action: source.action };
}

function partJson(part: BoardCardPart): TeamProtocolV2Json {
  return {
    taskId: part.taskId,
    agentId: part.agentId,
    state: part.state,
    error: part.error,
    needsYouKind: part.needsYouKind,
  };
}

function safetyCheckJson(check: BoardSafetyCheck): TeamProtocolV2Json {
  return {
    checkedByName: check.checkedByName,
    routineName: check.routineName,
    checkedAt: check.checkedAt,
    verdict: check.verdict,
    reason: check.reason,
    voidedAt: check.voidedAt,
    voidReason: check.voidReason,
    holdReason: check.holdReason,
  };
}

function outsideStartJson(settings: BoardOutsideStartSettings): TeamProtocolV2Json {
  return {
    enabled: settings.enabled,
    routineIds: [...settings.routineIds],
    routines: settings.routines.map(({ id, name, agentName, hash, changed }) => ({
      id,
      name,
      agentName,
      hash,
      changed,
    })),
  };
}

function setOutsideStartInputJson(input: SetBoardOutsideStartInput): TeamProtocolV2Json {
  return { enabled: input.enabled, routines: input.routines.map(({ id, hash }) => ({ id, hash })) };
}

function cardJson(card: BoardCard): TeamProtocolV2Json {
  return {
    id: card.id,
    parentId: card.parentId,
    title: card.title,
    description: card.description,
    channelId: card.channelId,
    channelTitle: card.channelTitle,
    channelAccessible: card.channelAccessible,
    startAt: card.startAt,
    dueAt: card.dueAt,
    effectiveStartAt: card.effectiveStartAt,
    tags: [...card.tags],
    rank: card.rank,
    released: card.released,
    cancelledAt: card.cancelledAt,
    completedAt: card.completedAt,
    requestMessageId: card.requestMessageId,
    submissionId: card.submissionId,
    createdByPersonId: card.createdByPersonId,
    createdByName: card.createdByName,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    status: card.status,
    overdue: card.overdue,
    atRisk: card.atRisk,
    waitingForQuota: card.waitingForQuota,
    quotaResetAt: card.quotaResetAt,
    quotaResetUnknown: card.quotaResetUnknown,
    needsYouKind: card.needsYouKind,
    needsYouReason: card.needsYouReason,
    assignedAgentIds: [...card.assignedAgentIds],
    lastUpdate: card.lastUpdate,
    evidenceLinks: card.evidenceLinks.map(evidenceJson),
    parts: card.parts.map(partJson),
    subtaskCount: card.subtaskCount,
    completedSubtaskCount: card.completedSubtaskCount,
    inMyDay: card.inMyDay,
    myDayAddedAt: card.myDayAddedAt,
    isRollup: card.isRollup,
    canEdit: card.canEdit,
    canStop: card.canStop,
    canRetry: card.canRetry,
    ...(card.source ? { source: sourceJson(card.source) } : {}),
    ...(card.external ? { external: true } : {}),
    ...(card.safetyCheck ? { safetyCheck: safetyCheckJson(card.safetyCheck) } : {}),
  };
}

function snapshotJson(snapshot: BoardSnapshot): TeamProtocolV2Json {
  return {
    revision: snapshot.revision,
    timeZone: snapshot.timeZone,
    overdueOutsideMyDayCount: snapshot.overdueOutsideMyDayCount,
    cards: snapshot.cards.map(cardJson),
    ...(snapshot.doneTotalCount !== undefined ? { doneTotalCount: snapshot.doneTotalCount } : {}),
    ...(snapshot.doneHasMore !== undefined ? { doneHasMore: snapshot.doneHasMore } : {}),
    ...(snapshot.doneNextCursor !== undefined ? { doneNextCursor: snapshot.doneNextCursor } : {}),
  };
}

function donePageJson(page: BoardDonePage): TeamProtocolV2Json {
  return {
    revision: page.revision,
    cards: page.cards.map(cardJson),
    totalCount: page.totalCount,
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
  };
}

function cardDetailsJson(details: BoardCardDetails): TeamProtocolV2Json {
  return {
    card: cardJson(details.card),
    subtasks: details.subtasks.map(cardJson),
  };
}

function listDoneInputJson(input: ListBoardDonePageInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = {};
  if (input.after !== undefined) json.after = input.after;
  if (input.limit !== undefined) json.limit = input.limit;
  return json;
}

function cardDetailsInputJson(input: GetBoardCardDetailsInput): TeamProtocolV2Json {
  return { cardId: input.cardId };
}

function activeSubtaskJson(item: BoardActiveSubtask): TeamProtocolV2Json {
  return { cardId: item.cardId, title: item.title, channelId: item.channelId };
}

function cancelResultJson(result: CancelBoardCardResult): TeamProtocolV2Json {
  return {
    cancelled: result.cancelled,
    requiresConfirmation: result.requiresConfirmation,
    activeSubtasks: result.activeSubtasks.map(activeSubtaskJson),
    snapshot: snapshotJson(result.snapshot),
  };
}

function createInputJson(input: CreateBoardCardInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = {
    title: input.title,
    description: input.description,
  };
  if (input.channelId !== undefined) json.channelId = input.channelId;
  if (input.startAt !== undefined) json.startAt = input.startAt;
  if (input.dueAt !== undefined) json.dueAt = input.dueAt;
  if (input.tags !== undefined) json.tags = [...input.tags];
  if (input.released !== undefined) json.released = input.released;
  if (input.parentId !== undefined) json.parentId = input.parentId;
  if (input.addToMyDay !== undefined) json.addToMyDay = input.addToMyDay;
  return json;
}

function updateInputJson(input: UpdateBoardCardInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = { cardId: input.cardId };
  if (input.title !== undefined) json.title = input.title;
  if (input.description !== undefined) json.description = input.description;
  if (input.channelId !== undefined) json.channelId = input.channelId;
  if (input.startAt !== undefined) json.startAt = input.startAt;
  if (input.dueAt !== undefined) json.dueAt = input.dueAt;
  if (input.tags !== undefined) json.tags = [...input.tags];
  if (input.released !== undefined) json.released = input.released;
  return json;
}

function reorderInputJson(input: ReorderBoardCardsInput): TeamProtocolV2Json {
  return { parentId: input.parentId, cardIds: [...input.cardIds] };
}

function setMyDayInputJson(input: SetBoardCardMyDayInput): TeamProtocolV2Json {
  return { cardId: input.cardId, inMyDay: input.inMyDay };
}

function cancelInputJson(input: CancelBoardCardInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = { cardId: input.cardId };
  if (input.confirmStopRunning !== undefined) json.confirmStopRunning = input.confirmStopRunning;
  return json;
}

function stopInputJson(input: StopBoardCardInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = { cardId: input.cardId };
  if (input.taskId !== undefined) json.taskId = input.taskId;
  return json;
}

function retryInputJson(input: RetryBoardCardInput): TeamProtocolV2Json {
  const json: { [key: string]: TeamProtocolV2Json } = { cardId: input.cardId };
  if (input.taskId !== undefined) json.taskId = input.taskId;
  return json;
}

const snapshotDecoder: AdminDecoder = (input) => snapshotJson(decodeBoardSnapshot(input));
const donePageDecoder: AdminDecoder = (input) => donePageJson(decodeBoardDonePage(input));
const cardDetailsDecoder: AdminDecoder = (input) => cardDetailsJson(decodeBoardCardDetails(input));
const outsideStartDecoder: AdminDecoder = (input) => outsideStartJson(decodeBoardOutsideStartSettings(input));
const cardDecoder: AdminDecoder = (input) => cardJson(decodeBoardCard(input));
const cancelResultDecoder: AdminDecoder = (input) => cancelResultJson(decodeCancelBoardCardResult(input));

export const CHANNEL_BOARD_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [CHANNEL_BOARD_ROUTES.list, adminRoute(empty, snapshotDecoder)],
  [CHANNEL_BOARD_ROUTES.outsideStart, adminRoute(empty, outsideStartDecoder)],
  [
    CHANNEL_BOARD_ROUTES.setOutsideStart,
    adminRoute((input) => setOutsideStartInputJson(parseSetBoardOutsideStartInput(input)), outsideStartDecoder),
  ],
  [
    CHANNEL_BOARD_ROUTES.listDone,
    adminRoute((input) => listDoneInputJson(parseListBoardDonePageInput(input)), donePageDecoder),
  ],
  [
    CHANNEL_BOARD_ROUTES.cardDetails,
    adminRoute((input) => cardDetailsInputJson(parseGetBoardCardDetailsInput(input)), cardDetailsDecoder),
  ],
  [CHANNEL_BOARD_ROUTES.create, adminRoute((input) => createInputJson(parseCreateBoardCardInput(input)), cardDecoder)],
  [CHANNEL_BOARD_ROUTES.update, adminRoute((input) => updateInputJson(parseUpdateBoardCardInput(input)), cardDecoder)],
  [
    CHANNEL_BOARD_ROUTES.reorder,
    adminRoute((input) => reorderInputJson(parseReorderBoardCardsInput(input)), snapshotDecoder),
  ],
  [
    CHANNEL_BOARD_ROUTES.setMyDay,
    adminRoute((input) => setMyDayInputJson(parseSetBoardCardMyDayInput(input)), cardDecoder),
  ],
  [
    CHANNEL_BOARD_ROUTES.cancel,
    adminRoute((input) => cancelInputJson(parseCancelBoardCardInput(input)), cancelResultDecoder),
  ],
  [CHANNEL_BOARD_ROUTES.stop, adminRoute((input) => stopInputJson(parseStopBoardCardInput(input)), cardDecoder)],
  [CHANNEL_BOARD_ROUTES.retry, adminRoute((input) => retryInputJson(parseRetryBoardCardInput(input)), cardDecoder)],
]);

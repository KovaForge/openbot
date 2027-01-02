import type { IncomingMessage, ServerResponse } from "node:http";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type BoardCardSource,
  type BoardCardStatus,
  isBoardCardSource,
  isCreateBoardCardInput,
  MAX_BOARD_DESCRIPTION,
  MAX_BOARD_TAG,
  MAX_BOARD_TAGS,
  MAX_BOARD_TITLE,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type {
  ChannelBoardService,
  ImportBoardCardInput,
  ImportBoardCardResult,
  ImportedBoardCard,
} from "../backend/channel-board-service";
import { BOARD_OPENAPI, BOARD_STATUSES, MAX_BULK_CARDS } from "./automation-board-openapi";
import { decodePathPart, readJson, send } from "./automation-http";
import { HttpError } from "./team-api/http-error";

const OPENAPI_PATH = "/v1/openapi.json";
const BOARD_PREFIX = "/v1/board/";
const CARD_PATH = /^\/v1\/board\/cards\/([^/]+)$/;
const BOARD_BODY_LIMIT_BYTES = 1024 * 1024;
const DEFAULT_PAGE = 100;
const MAX_PAGE = 200;
const DEDUPE_KEY = /^[\x21-\x7e]{1,256}$/;

export interface BoardChannel {
  id: string;
  title: string;
}

export type AutomationBoard = Pick<ChannelBoardService, "importCards" | "importedCards" | "activity" | "withDetails">;

interface BoardRequest {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
}

export function isBoardPath(path: string): boolean {
  return path === OPENAPI_PATH || path.startsWith(BOARD_PREFIX);
}

export async function routeAutomationBoard(
  { request, response, url }: BoardRequest,
  board: AutomationBoard,
  channels: readonly BoardChannel[],
): Promise<void> {
  const requireMethod = (method: string) => {
    if (request.method !== method) throw new HttpError(405, "method not allowed");
  };
  const visible = new Set(channels.map((channel) => channel.id));
  const add = (values: readonly unknown[]) => importCards(board, visible, values);

  switch (url.pathname) {
    case OPENAPI_PATH:
      requireMethod("GET");
      return sendDocument(response);
    case "/v1/board/channels":
      requireMethod("GET");
      return send(response, 200, { channels });
    case "/v1/board/activity": {
      requireMethod("GET");
      requireParameters(url.searchParams, ["after", "limit"]);
      const after = wholeNumber(url.searchParams, "after", 0, 0, Number.MAX_SAFE_INTEGER);
      const events = board.activity(after, pageSize(url.searchParams));
      return send(response, 200, {
        events: events
          .filter(({ card }) => visible.has(card.channelId))
          .map(({ card, ...event }) => ({ ...event, card: cardResponse(card) })),
        nextAfter: events.at(-1)?.sequence ?? after,
      });
    }
    case "/v1/board/cards/bulk": {
      requireMethod("POST");
      const { cards, ...rest } = await readJson(request, BOARD_BODY_LIMIT_BYTES);
      if (Object.keys(rest).length > 0 || !Array.isArray(cards) || cards.length === 0 || cards.length > MAX_BULK_CARDS)
        throw new HttpError(400, `cards must be a list of 1 to ${MAX_BULK_CARDS} cards.`);
      return send(response, 200, { results: add(cards) });
    }
    case "/v1/board/cards": {
      if (request.method === "GET") return send(response, 200, searchCards(board, visible, url.searchParams));
      requireMethod("POST");
      const [result] = add([await readJson(request, BOARD_BODY_LIMIT_BYTES)]);
      if (!result || result.result === "failed") throw new HttpError(400, result?.error ?? "The card is invalid.");
      return send(response, result.result === "created" ? 201 : 200, result);
    }
  }
  const match = CARD_PATH.exec(url.pathname);
  const cardId = match?.[1] ? decodePathPart(match[1]) : null;
  if (cardId === null) throw new HttpError(404, "not found");
  requireMethod("GET");
  const card = board.importedCards().find(({ id }) => id === cardId);
  if (!card || !visible.has(card.channelId)) throw new HttpError(404, "not found");
  send(response, 200, board.withDetails([card]).map(cardResponse)[0]);
}

function sendDocument(response: ServerResponse): void {
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(BOARD_OPENAPI));
}

function importCards(board: AutomationBoard, visible: ReadonlySet<string>, values: readonly unknown[]) {
  const parsed = values.map((value) => {
    try {
      const input = cardInput(value);
      if (!visible.has(input.channelId))
        throw new HttpError(
          400,
          "channelId is not a channel with an agent that allows Local scripts. Call GET /v1/board/channels to list valid channels.",
        );
      return { input };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { error: error.message };
    }
  });
  const imported = board.importCards(parsed.flatMap(({ input }) => (input ? [input] : []))).values();
  return parsed.map(({ input, error }, index) => {
    const result: ImportBoardCardResult = input
      ? (imported.next().value ?? { result: "failed", error: "The card was not saved." })
      : { result: "failed", error };
    const value = values[index];
    const dedupeKey = isDynamicRecord(value) && isDedupeKey(value.dedupeKey) ? value.dedupeKey : null;
    if (result.result === "failed") return { index, dedupeKey, ...result };
    const card = visible.has(result.card.channelId) ? cardResponse(result.card) : null;
    return { index, dedupeKey, result: result.result, cardId: result.card.id, card };
  });
}

const CARD_KEYS: ReadonlySet<string> = new Set([
  "dedupeKey",
  "title",
  "description",
  "channelId",
  "startAt",
  "dueAt",
  "tags",
  "source",
]);
const ALLOWED_CARD_FIELDS = [...CARD_KEYS].join(", ");

function isTimestamp(value: unknown): value is string {
  return isString(value) && value.length > 0 && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

function invalidCardFieldMessage(card: DynamicRecord): string {
  if (!isString(card.title) || card.title.trim().length === 0 || card.title.length > MAX_BOARD_TITLE)
    return `title must be a non-empty string of at most ${MAX_BOARD_TITLE} characters.`;
  if (!isString(card.description) || card.description.length > MAX_BOARD_DESCRIPTION)
    return `description must be a string of at most ${MAX_BOARD_DESCRIPTION} characters.`;
  if (card.startAt !== undefined && card.startAt !== null && !isTimestamp(card.startAt))
    return "startAt must be null or a valid ISO-8601 date-time string.";
  if (card.dueAt !== undefined && card.dueAt !== null && !isTimestamp(card.dueAt))
    return "dueAt must be null or a valid ISO-8601 date-time string.";
  if (
    card.tags !== undefined &&
    (!Array.isArray(card.tags) ||
      card.tags.length > MAX_BOARD_TAGS ||
      card.tags.some((tag) => !isString(tag) || tag.length === 0 || tag.length > MAX_BOARD_TAG))
  )
    return `tags must be at most ${MAX_BOARD_TAGS} non-empty strings of at most ${MAX_BOARD_TAG} characters each.`;
  return "title, description, startAt, dueAt or tags is not valid. See /v1/openapi.json.";
}

function cardInput(value: unknown): ImportBoardCardInput {
  if (!isDynamicRecord(value)) throw new HttpError(400, "A card must be an object.");
  const unknownKey = Object.keys(value).find((key) => !CARD_KEYS.has(key));
  if (unknownKey !== undefined)
    throw new HttpError(400, `${unknownKey} is not a card field. Allowed fields: ${ALLOWED_CARD_FIELDS}.`);
  const { dedupeKey, channelId, source } = value;
  if (!isDedupeKey(dedupeKey))
    throw new HttpError(400, "dedupeKey must be 1 to 256 printable ASCII characters with no spaces.");
  if (!isString(channelId) || !channelId || channelId.length > INPUT_LIMITS.identifier)
    throw new HttpError(400, "channelId is invalid. Call GET /v1/board/channels to list valid channels.");
  const card = { ...value, description: value.description ?? "" };
  if (!isCreateBoardCardInput(card)) throw new HttpError(400, invalidCardFieldMessage(card));
  return {
    dedupeKey,
    channelId,
    source: source === undefined || source === null ? null : cardSource(source),
    title: card.title,
    description: card.description,
    startAt: card.startAt,
    dueAt: card.dueAt,
    tags: card.tags,
  };
}

function isDedupeKey(value: unknown): value is string {
  return isString(value) && DEDUPE_KEY.test(value);
}

const SOURCE_KEYS: ReadonlySet<string> = new Set(["url", "repo", "number", "action"]);

function cardSource(value: unknown): BoardCardSource {
  const source: DynamicRecord = isDynamicRecord(value) ? { repo: null, number: null, action: null, ...value } : {};
  if (!isBoardCardSource(source) || Object.keys(source).some((key) => !SOURCE_KEYS.has(key)))
    throw new HttpError(400, "source is not valid. Send url, and optionally repo, number and action.");
  const { url, repo, number, action } = source;
  return { url: new URL(url).href, repo, number, action };
}

const SEARCH_PARAMETERS = [
  "tag",
  "url",
  "repo",
  "number",
  "action",
  "dedupeKey",
  "dedupeKeyPrefix",
  "status",
  "channelId",
  "after",
  "limit",
] as const;

function searchCards(board: AutomationBoard, visible: ReadonlySet<string>, parameters: URLSearchParams) {
  requireParameters(parameters, SEARCH_PARAMETERS);
  const get = (name: (typeof SEARCH_PARAMETERS)[number]) => parameters.get(name);
  const status = get("status");
  if (status !== null && !isStatus(status))
    throw new HttpError(400, `status must be one of ${BOARD_STATUSES.join(", ")}.`);
  const url = get("url");
  if (url !== null && !URL.canParse(url)) throw new HttpError(400, "url is invalid.");
  const number = get("number") === null ? null : wholeNumber(parameters, "number", 1, 1, Number.MAX_SAFE_INTEGER);
  const prefix = get("dedupeKeyPrefix");
  const matches = (wanted: string | number | null, actual: string | number | null | undefined) =>
    wanted === null || wanted === actual;
  const href = url === null ? null : new URL(url).href;

  const cards = board
    .importedCards()
    .filter((card) => visible.has(card.channelId))
    .sort((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id));
  const after = get("after");
  const start = after === null ? 0 : cards.findIndex((card) => card.id === after) + 1;
  if (after !== null && start === 0) throw new HttpError(400, "after is not a card that this API shows.");
  const found = cards
    .slice(start)
    .filter(
      (card) =>
        (get("tag") === null || card.tags.includes(get("tag") ?? "")) &&
        matches(href, card.source?.url) &&
        matches(get("repo")?.toLowerCase() ?? null, card.source?.repo?.toLowerCase()) &&
        matches(number, card.source?.number) &&
        matches(get("action"), card.source?.action) &&
        matches(get("dedupeKey"), card.dedupeKey) &&
        (prefix === null || (card.dedupeKey?.startsWith(prefix) ?? false)) &&
        matches(status, card.status) &&
        matches(get("channelId"), card.channelId),
    );
  const page = found.slice(0, pageSize(parameters));
  return {
    cards: board.withDetails(page).map(cardResponse),
    nextAfter: found.length > page.length ? (page.at(-1)?.id ?? null) : null,
  };
}

function cardResponse(card: ImportedBoardCard) {
  return {
    id: card.id,
    dedupeKey: card.dedupeKey,
    source: card.source ?? null,
    title: card.title,
    description: card.description,
    status: card.status,
    tags: card.tags,
    channelId: card.channelId,
    parentId: card.parentId,
    startAt: card.startAt,
    dueAt: card.dueAt,
    completedAt: card.completedAt,
    cancelledAt: card.cancelledAt,
    needsYouKind: card.needsYouKind,
    needsYouReason: card.needsYouReason,
    lastUpdate: card.lastUpdate,
    evidenceLinks: card.evidenceLinks,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isStatus(value: string): value is BoardCardStatus {
  return BOARD_STATUSES.some((status) => status === value);
}

function requireParameters(parameters: URLSearchParams, allowed: readonly string[]): void {
  for (const name of parameters.keys())
    if (!allowed.includes(name))
      throw new HttpError(400, `${name} is not a parameter of this route. Allowed parameters: ${allowed.join(", ")}.`);
}

function pageSize(parameters: URLSearchParams): number {
  return wholeNumber(parameters, "limit", DEFAULT_PAGE, 1, MAX_PAGE);
}

function wholeNumber(parameters: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = parameters.get(name);
  if (raw === null) return fallback;
  const value = /^\d{1,16}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new HttpError(400, `${name} is invalid.`);
  return value;
}

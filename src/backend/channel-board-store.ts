import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type BoardCardSource, type BoardNeedsYouKind, isBoardCardSource } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { withTransaction } from "./database/sqlite-transaction";
import type { OpenBotDatabase } from "./openbot-database";

export interface BoardCardRow {
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  channelId: string;
  startAt: string | null;
  dueAt: string | null;
  tags: string[];
  rank: number;
  released: boolean;
  cancelledAt: string | null;
  completedAt: string | null;
  requestMessageId: string | null;
  submissionId: string | null;
  dispatchError: string | null;
  dispatchErrorKind: BoardNeedsYouKind | null;
  external: boolean;
  createdByPersonId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBoardCardRowInput {
  parentId: string | null;
  title: string;
  description: string;
  channelId: string;
  startAt: string | null;
  dueAt: string | null;
  tags: string[];
  released: boolean;
  requestMessageId?: string | null;
  createdByPersonId: string;
  createdByName: string;
  nowIso: string;
  addToMyDay?: boolean;
  origin?: BoardCardOrigin;
  external?: boolean;
}

export interface BoardCardOrigin {
  dedupeKey: string;
  source: BoardCardSource | null;
}

export interface BoardActivityRow {
  sequence: number;
  cardId: string;
  previousStatus: string | null;
  status: string;
  observedAt: string;
}

export interface UpdateBoardCardRowPatch {
  title?: string;
  description?: string;
  channelId?: string;
  startAt?: string | null;
  dueAt?: string | null;
  tags?: string[];
  released?: boolean;
  completedAt?: string | null;
  dispatchError?: string | null;
  dispatchErrorKind?: BoardNeedsYouKind | null;
  nowIso: string;
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function parseNeedsYouKind(raw: string | null): BoardNeedsYouKind | null {
  switch (raw) {
    case "approval":
    case "question":
    case "failure":
    case "channel_unavailable":
    case "stopped":
      return raw;
    default:
      return null;
  }
}

function readString(value: unknown, field: string): string {
  if (isString(value)) return value;
  throw new Error(`Invalid board row string field: ${field}`);
}

function readNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (isString(value)) return value;
  throw new Error(`Invalid board row nullable string field: ${field}`);
}

function readNullableTimestamp(value: unknown, field: string): string | null {
  const raw = readString(value, field).trim();
  return raw.length > 0 ? raw : null;
}

function readNumber(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new Error(`Invalid board row number field: ${field}`);
}

function decodeSource(raw: string | null): BoardCardSource | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return isBoardCardSource(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodeActivityRow(row: unknown): BoardActivityRow {
  if (!isDynamicRecord(row)) throw new Error("Invalid board activity row.");
  return {
    sequence: readNumber(row.sequence, "sequence"),
    cardId: readString(row.card_id, "card_id"),
    previousStatus: readNullableString(row.previous_status, "previous_status"),
    status: readString(row.status, "status"),
    observedAt: readString(row.observed_at, "observed_at"),
  };
}

function decodeBoardCardRow(row: unknown): BoardCardRow {
  if (!isDynamicRecord(row)) throw new Error("Invalid board card row.");
  return {
    id: readString(row.id, "id"),
    parentId: readNullableString(row.parent_id, "parent_id"),
    title: readString(row.title, "title"),
    description: readString(row.description, "description"),
    channelId: readString(row.channel_id, "channel_id"),
    startAt: readNullableTimestamp(row.start_at, "start_at"),
    dueAt: readNullableString(row.due_at, "due_at"),
    tags: parseTags(readString(row.tags_json, "tags_json")),
    rank: readNumber(row.rank, "rank"),
    released: readNumber(row.released, "released") === 1,
    cancelledAt: readNullableString(row.cancelled_at, "cancelled_at"),
    completedAt: readNullableString(row.completed_at, "completed_at"),
    requestMessageId: readNullableString(row.request_message_id, "request_message_id"),
    submissionId: readNullableString(row.submission_id, "submission_id"),
    dispatchError: readNullableString(row.dispatch_error, "dispatch_error"),
    dispatchErrorKind: parseNeedsYouKind(readNullableString(row.dispatch_error_kind, "dispatch_error_kind")),
    external: readNumber(row.external, "external") === 1,
    createdByPersonId: readString(row.created_by_person_id, "created_by_person_id"),
    createdByName: readString(row.created_by_name, "created_by_name"),
    createdAt: readString(row.created_at, "created_at"),
    updatedAt: readString(row.updated_at, "updated_at"),
  };
}

const BOARD_CARD_COLUMNS = `id, parent_id, title, description, channel_id, start_at, due_at, tags_json, rank,
                released, cancelled_at, completed_at, request_message_id, submission_id,
                dispatch_error, dispatch_error_kind, external, created_by_person_id, created_by_name,
                created_at, updated_at`;

export interface DoneCardCursor {
  completedAt: string;
  updatedAt: string;
  id: string;
}

export class ChannelBoardStore {
  constructor(private readonly database: OpenBotDatabase) {}

  private get db(): DatabaseSync {
    return this.database.connection;
  }

  listCards(): BoardCardRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, rank ASC, created_at ASC`,
      )
      .all();
    return rows.map(decodeBoardCardRow);
  }

  listActiveCards(): BoardCardRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE (completed_at IS NULL AND cancelled_at IS NULL)
            OR parent_id IN (
              SELECT id FROM board_cards WHERE parent_id IS NULL AND completed_at IS NULL AND cancelled_at IS NULL
            )
         ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, rank ASC, created_at ASC`,
      )
      .all();
    return rows.map(decodeBoardCardRow);
  }

  listCardsByIds(ids: readonly string[]): BoardCardRow[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE id IN (SELECT value FROM json_each(?))
         ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, rank ASC, created_at ASC`,
      )
      .all(JSON.stringify(ids));
    return rows.map(decodeBoardCardRow);
  }

  listSubtasksOfParents(parentIds: readonly string[]): BoardCardRow[] {
    if (parentIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE parent_id IN (SELECT value FROM json_each(?))
         ORDER BY rank ASC, created_at ASC`,
      )
      .all(JSON.stringify(parentIds));
    return rows.map(decodeBoardCardRow);
  }

  countDoneTopLevelByChannel(): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT channel_id, COUNT(*) AS count
         FROM board_cards
         WHERE parent_id IS NULL AND cancelled_at IS NULL AND completed_at IS NOT NULL
         GROUP BY channel_id`,
      )
      .all();
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (isDynamicRecord(row)) {
        counts.set(readString(row.channel_id, "channel_id"), readNumber(row.count, "count"));
      }
    }
    return counts;
  }

  listDoneTopLevelPage(after: DoneCardCursor | null, limit: number): BoardCardRow[] {
    if (limit <= 0) return [];
    const rows =
      after === null
        ? this.db
            .prepare(
              `SELECT ${BOARD_CARD_COLUMNS}
               FROM board_cards
               WHERE parent_id IS NULL AND cancelled_at IS NULL AND completed_at IS NOT NULL
               ORDER BY completed_at DESC, updated_at DESC, id DESC
               LIMIT ?`,
            )
            .all(limit)
        : this.db
            .prepare(
              `SELECT ${BOARD_CARD_COLUMNS}
               FROM board_cards
               WHERE parent_id IS NULL
                 AND cancelled_at IS NULL
                 AND completed_at IS NOT NULL
                 AND (
                   completed_at < ?1
                   OR (completed_at = ?1 AND updated_at < ?2)
                   OR (completed_at = ?1 AND updated_at = ?2 AND id < ?3)
                 )
               ORDER BY completed_at DESC, updated_at DESC, id DESC
               LIMIT ?4`,
            )
            .all(after.completedAt, after.updatedAt, after.id, limit);
    return rows.map(decodeBoardCardRow);
  }

  listRecentCancelledTopLevel(limit: number): BoardCardRow[] {
    if (limit <= 0) return [];
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE parent_id IS NULL AND cancelled_at IS NOT NULL
         ORDER BY cancelled_at DESC, updated_at DESC, id DESC
         LIMIT ?`,
      )
      .all(limit);
    return rows.map(decodeBoardCardRow);
  }

  getCard(id: string): BoardCardRow | null {
    const row = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE id = ?`,
      )
      .get(id);
    return row ? decodeBoardCardRow(row) : null;
  }

  listSubtasks(parentId: string): BoardCardRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${BOARD_CARD_COLUMNS}
         FROM board_cards
         WHERE parent_id = ?
         ORDER BY rank ASC, created_at ASC`,
      )
      .all(parentId);
    return rows.map(decodeBoardCardRow);
  }

  cardByRequestMessageId(requestMessageId: string): BoardCardRow | null {
    const row = this.db
      .prepare(
        `SELECT id, parent_id, title, description, channel_id, start_at, due_at, tags_json, rank,
                released, cancelled_at, completed_at, request_message_id, submission_id,
                dispatch_error, dispatch_error_kind, external, created_by_person_id, created_by_name,
                created_at, updated_at
         FROM board_cards
         WHERE request_message_id = ?`,
      )
      .get(requestMessageId);
    return row ? decodeBoardCardRow(row) : null;
  }

  createCard(input: CreateBoardCardRowInput): BoardCardRow {
    return withTransaction(this.db, () => {
      const id = randomUUID();
      const maxRow =
        input.parentId === null
          ? this.db.prepare("SELECT COALESCE(MAX(rank), -1) AS max_rank FROM board_cards WHERE parent_id IS NULL").get()
          : this.db
              .prepare("SELECT COALESCE(MAX(rank), -1) AS max_rank FROM board_cards WHERE parent_id = ?")
              .get(input.parentId);
      const maxRank = isDynamicRecord(maxRow) && typeof maxRow.max_rank === "number" ? maxRow.max_rank : -1;
      const rank = maxRank + 1;
      const tagsJson = JSON.stringify(input.tags);
      this.db
        .prepare(
          `INSERT INTO board_cards (
            id, parent_id, title, description, channel_id, start_at, due_at, tags_json, rank,
            released, cancelled_at, completed_at, request_message_id, submission_id,
            dispatch_error, dispatch_error_kind, external, created_by_person_id, created_by_name,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.parentId,
          input.title,
          input.description,
          input.channelId,
          input.startAt ?? "",
          input.dueAt,
          tagsJson,
          rank,
          input.released ? 1 : 0,
          input.requestMessageId ?? null,
          input.external ? 1 : 0,
          input.createdByPersonId,
          input.createdByName,
          input.nowIso,
          input.nowIso,
        );
      if (input.addToMyDay) {
        this.db
          .prepare("INSERT OR REPLACE INTO board_my_day (person_id, card_id, added_at) VALUES (?, ?, ?)")
          .run(input.createdByPersonId, id, input.nowIso);
      }
      if (input.origin) {
        const { dedupeKey, source } = input.origin;
        this.db
          .prepare("INSERT INTO board_card_sources (card_id, dedupe_key, source_json) VALUES (?, ?, ?)")
          .run(id, dedupeKey, source ? JSON.stringify(source) : null);
      }
      const created = this.getCard(id);
      if (!created) throw new Error("Failed to read created board card.");
      return created;
    });
  }

  cardCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM board_cards").get();
    return isDynamicRecord(row) ? readNumber(row.count, "count") : 0;
  }

  cardIdByDedupeKey(dedupeKey: string): string | null {
    const row = this.db.prepare("SELECT card_id FROM board_card_sources WHERE dedupe_key = ?").get(dedupeKey);
    return isDynamicRecord(row) ? readString(row.card_id, "card_id") : null;
  }

  origins(): Map<string, BoardCardOrigin> {
    const origins = new Map<string, BoardCardOrigin>();
    for (const row of this.db.prepare("SELECT card_id, dedupe_key, source_json FROM board_card_sources").all()) {
      if (!isDynamicRecord(row)) continue;
      origins.set(readString(row.card_id, "card_id"), {
        dedupeKey: readString(row.dedupe_key, "dedupe_key"),
        source: decodeSource(readNullableString(row.source_json, "source_json")),
      });
    }
    return origins;
  }

  originsForCards(cardIds: readonly string[]): Map<string, BoardCardOrigin> {
    const origins = new Map<string, BoardCardOrigin>();
    if (cardIds.length === 0) return origins;
    for (const row of this.db
      .prepare(
        "SELECT card_id, dedupe_key, source_json FROM board_card_sources WHERE card_id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(cardIds))) {
      if (!isDynamicRecord(row)) continue;
      origins.set(readString(row.card_id, "card_id"), {
        dedupeKey: readString(row.dedupe_key, "dedupe_key"),
        source: decodeSource(readNullableString(row.source_json, "source_json")),
      });
    }
    return origins;
  }

  cardSource(cardId: string): BoardCardSource | null {
    const row = this.db.prepare("SELECT source_json FROM board_card_sources WHERE card_id = ?").get(cardId);
    return isDynamicRecord(row) ? decodeSource(readNullableString(row.source_json, "source_json")) : null;
  }

  recordActivity(statuses: ReadonlyMap<string, string>, observedAt: string): void {
    const latest = new Map<string, string>();
    for (const row of this.db
      .prepare(
        `SELECT card_id, status FROM board_activity
         WHERE sequence IN (SELECT MAX(sequence) FROM board_activity GROUP BY card_id)`,
      )
      .all()) {
      if (isDynamicRecord(row)) latest.set(readString(row.card_id, "card_id"), readString(row.status, "status"));
    }
    const changed = [...statuses].filter(([cardId, status]) => latest.get(cardId) !== status);
    if (changed.length === 0) return;
    withTransaction(this.db, () => {
      const insert = this.db.prepare(
        "INSERT INTO board_activity (card_id, previous_status, status, observed_at) VALUES (?, ?, ?, ?)",
      );
      for (const [cardId, status] of changed) insert.run(cardId, latest.get(cardId) ?? null, status, observedAt);
    });
  }

  listActivity(after: number, limit: number): BoardActivityRow[] {
    return this.db
      .prepare(
        `SELECT sequence, card_id, previous_status, status, observed_at
         FROM board_activity WHERE sequence > ? ORDER BY sequence ASC LIMIT ?`,
      )
      .all(after, limit)
      .map(decodeActivityRow);
  }

  updateCard(id: string, patch: UpdateBoardCardRowPatch): BoardCardRow {
    return withTransaction(this.db, () => {
      const existing = this.getCard(id);
      if (!existing) throw new Error("Board card not found.");
      const nextTitle = patch.title ?? existing.title;
      const nextDescription = patch.description ?? existing.description;
      const nextChannelId = patch.channelId ?? existing.channelId;
      const nextStartAt = patch.startAt !== undefined ? patch.startAt : existing.startAt;
      const nextDueAt = patch.dueAt !== undefined ? patch.dueAt : existing.dueAt;
      const nextTags = patch.tags ?? existing.tags;
      const nextReleased = patch.released ?? existing.released;
      const nextCompletedAt = patch.completedAt !== undefined ? patch.completedAt : existing.completedAt;
      const nextDispatchError = patch.dispatchError !== undefined ? patch.dispatchError : existing.dispatchError;
      const nextDispatchErrorKind =
        patch.dispatchErrorKind !== undefined ? patch.dispatchErrorKind : existing.dispatchErrorKind;
      this.db
        .prepare(
          `UPDATE board_cards
           SET title = ?, description = ?, channel_id = ?, start_at = ?, due_at = ?,
               tags_json = ?, released = ?, completed_at = ?, dispatch_error = ?, dispatch_error_kind = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextTitle,
          nextDescription,
          nextChannelId,
          nextStartAt ?? "",
          nextDueAt,
          JSON.stringify(nextTags),
          nextReleased ? 1 : 0,
          nextCompletedAt,
          nextDispatchError,
          nextDispatchErrorKind,
          patch.nowIso,
          id,
        );
      const updated = this.getCard(id);
      if (!updated) throw new Error("Board card not found after update.");
      return updated;
    });
  }

  reorderCards(parentId: string | null, cardIds: readonly string[], nowIso: string): void {
    withTransaction(this.db, () => {
      const rawSiblings =
        parentId === null
          ? this.db
              .prepare("SELECT id FROM board_cards WHERE parent_id IS NULL ORDER BY rank ASC, created_at ASC")
              .all()
          : this.db
              .prepare("SELECT id FROM board_cards WHERE parent_id = ? ORDER BY rank ASC, created_at ASC")
              .all(parentId);
      const siblingIds = rawSiblings
        .filter((row): row is { id: string } => isDynamicRecord(row) && isString(row.id))
        .map((row) => row.id);
      const siblingSet = new Set(siblingIds);
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const id of cardIds) {
        if (!siblingSet.has(id) || seen.has(id)) continue;
        seen.add(id);
        ordered.push(id);
      }
      for (const id of siblingIds) {
        if (!seen.has(id)) ordered.push(id);
      }
      const stmt = this.db.prepare("UPDATE board_cards SET rank = ?, updated_at = ? WHERE id = ?");
      for (let index = 0; index < ordered.length; index += 1) {
        const id = ordered[index];
        if (id) stmt.run(index, nowIso, id);
      }
    });
  }

  setMyDay(personId: string, cardId: string, inMyDay: boolean, nowIso: string): string | null {
    return withTransaction(this.db, () => {
      if (inMyDay) {
        const existing = this.db
          .prepare("SELECT added_at FROM board_my_day WHERE person_id = ? AND card_id = ?")
          .get(personId, cardId);
        if (isDynamicRecord(existing) && isString(existing.added_at)) return existing.added_at;
        this.db
          .prepare("INSERT INTO board_my_day (person_id, card_id, added_at) VALUES (?, ?, ?)")
          .run(personId, cardId, nowIso);
        return nowIso;
      }
      this.db.prepare("DELETE FROM board_my_day WHERE person_id = ? AND card_id = ?").run(personId, cardId);
      return null;
    });
  }

  listMyDay(personId: string): Map<string, string> {
    const rows = this.db.prepare("SELECT card_id, added_at FROM board_my_day WHERE person_id = ?").all(personId);
    const result = new Map<string, string>();
    for (const row of rows) {
      if (isDynamicRecord(row) && isString(row.card_id) && isString(row.added_at)) {
        result.set(row.card_id, row.added_at);
      }
    }
    return result;
  }

  reserveDispatch(cardId: string, nowIso: string): BoardCardRow | null {
    return withTransaction(this.db, () => {
      const card = this.getCard(cardId);
      if (!card || card.cancelledAt !== null || card.completedAt !== null || !card.released) return null;
      if (card.requestMessageId !== null && card.submissionId !== null) return card;
      const requestMessageId = card.requestMessageId ?? randomUUID();
      const submissionId = card.submissionId ?? `board-card:${card.id}`;
      this.db
        .prepare(
          `UPDATE board_cards
           SET request_message_id = ?, submission_id = ?, dispatch_error = NULL,
               dispatch_error_kind = NULL, updated_at = ?
           WHERE id = ? AND cancelled_at IS NULL AND completed_at IS NULL AND released = 1`,
        )
        .run(requestMessageId, submissionId, nowIso, cardId);
      return this.getCard(cardId);
    });
  }

  clearUncommittedDispatch(cardId: string, kind: BoardNeedsYouKind | null, error: string | null, nowIso: string): void {
    withTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE board_cards
           SET request_message_id = NULL, dispatch_error_kind = ?, dispatch_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(kind, error, nowIso, cardId);
    });
  }

  setDispatchError(cardId: string, kind: BoardNeedsYouKind | null, error: string | null, nowIso: string): void {
    withTransaction(this.db, () => {
      this.db
        .prepare("UPDATE board_cards SET dispatch_error_kind = ?, dispatch_error = ?, updated_at = ? WHERE id = ?")
        .run(kind, error, nowIso, cardId);
    });
  }

  markCompleted(cardId: string, completedAt: string | null, nowIso: string): void {
    withTransaction(this.db, () => {
      this.db
        .prepare("UPDATE board_cards SET completed_at = ?, updated_at = ? WHERE id = ?")
        .run(completedAt, nowIso, cardId);
    });
  }

  markCancelled(cardIds: readonly string[], cancelledAt: string): void {
    withTransaction(this.db, () => {
      const stmt = this.db.prepare(
        "UPDATE board_cards SET cancelled_at = COALESCE(cancelled_at, ?), updated_at = ? WHERE id = ?",
      );
      for (const id of cardIds) stmt.run(cancelledAt, cancelledAt, id);
    });
  }

  rankByRequestMessageId(): Map<string, number> {
    const cards = this.listCards();
    const byId = new Map(cards.map((card) => [card.id, card]));
    const ranks = new Map<string, number>();
    for (const card of cards) {
      if (!card.requestMessageId) continue;
      if (card.parentId === null) {
        ranks.set(card.requestMessageId, card.rank * 1_000_000);
      } else {
        const parent = byId.get(card.parentId);
        const parentRank = parent ? parent.rank : 1_000_000;
        ranks.set(card.requestMessageId, parentRank * 1_000_000 + card.rank + 1);
      }
    }
    return ranks;
  }
}

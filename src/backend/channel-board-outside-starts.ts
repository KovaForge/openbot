import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type BoardCardSource,
  type BoardSafetyCheck,
  type BoardSafetyCheckVoidReason,
  isBoardCardSource,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { BoardCardRow } from "./channel-board-store";
import type { OpenBotDatabase } from "./openbot-database";

export const OUTSIDE_START_GAP_MS = 30 * 60_000;
export const OUTSIDE_START_DAILY_CAP = 6;
export const OUTSIDE_START_WINDOW_MS = 24 * 60 * 60_000;
export const OUTSIDE_START_OVERLOAD_RETRY_MS = 10 * 60_000;
export const OUTSIDE_START_QUOTA_RETRY_MS = 30 * 60_000;
/** A provider account with this little left counts as low quota. */
export const OUTSIDE_START_LOW_QUOTA_PERCENT = 10;

/** The earliest next start: 30 minutes after the last one, and never a seventh within 24 hours. */
export function nextOutsideStartMs(nowMs: number, takenMs: readonly number[]): number {
  const sorted = [...takenMs].sort((a, b) => a - b);
  let next = nowMs;
  const last = sorted.at(-1);
  if (last !== undefined) next = Math.max(next, last + OUTSIDE_START_GAP_MS);
  const capped = sorted.at(-OUTSIDE_START_DAILY_CAP);
  if (capped !== undefined) next = Math.max(next, capped + OUTSIDE_START_WINDOW_MS);
  return next;
}

/** Everything that decides what the started work reads. A different value voids the check. */
export function outsideCardFingerprint(
  card: BoardCardRow,
  source: BoardCardSource | null,
  hasSubtasks: boolean,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        card.title,
        card.description,
        card.channelId,
        card.tags,
        card.parentId,
        hasSubtasks,
        sourceFields(source),
      ]),
    )
    .digest("hex");
}

function sourceFields(source: BoardCardSource | null) {
  return source ? [source.url, source.repo, source.number, source.action] : null;
}

/** The outside text as it was before a routine replaced it. */
export interface OutsideOriginal {
  title: string;
  description: string;
  source: BoardCardSource | null;
}

export function sameOutsideOriginal(a: OutsideOriginal, b: OutsideOriginal): boolean {
  return (
    a.title === b.title &&
    a.description === b.description &&
    JSON.stringify(sourceFields(a.source)) === JSON.stringify(sourceFields(b.source))
  );
}

export interface OutsideCheckRecord {
  cardId: string;
  routineId: string;
  routineName: string;
  runId: string;
  agentId: string;
  agentName: string;
  checkedAt: string;
  reason: string;
  original: OutsideOriginal;
  fingerprint: string;
  voidedAt: string | null;
  voidReason: BoardSafetyCheckVoidReason | null;
  startedAt: string | null;
}

export interface OutsideStartSetting {
  enabled: boolean;
  routineIds: string[];
}

export function safetyCheckView(record: OutsideCheckRecord): BoardSafetyCheck {
  return {
    checkedByName: record.agentName,
    routineName: record.routineName,
    checkedAt: record.checkedAt,
    verdict: "pass",
    reason: record.reason,
    voidedAt: record.voidedAt,
    voidReason: record.voidReason,
  };
}

function text(value: unknown): string {
  if (isString(value)) return value;
  throw new Error("Invalid outside Board check row.");
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function voidReason(value: unknown): BoardSafetyCheckVoidReason | null {
  return value === "changed" || value === "source_changed" || value === "not_allowed" ? value : null;
}

function decodeOriginal(json: string): OutsideOriginal {
  const value = JSON.parse(json);
  if (!isDynamicRecord(value)) throw new Error("Invalid outside Board check row.");
  return {
    title: text(value.title),
    description: text(value.description),
    source: isBoardCardSource(value.source) ? value.source : null,
  };
}

function decodeRecord(row: unknown): OutsideCheckRecord {
  if (!isDynamicRecord(row)) throw new Error("Invalid outside Board check row.");
  return {
    cardId: text(row.card_id),
    routineId: text(row.routine_id),
    routineName: text(row.routine_name),
    runId: text(row.run_id),
    agentId: text(row.agent_id),
    agentName: text(row.agent_name),
    checkedAt: text(row.checked_at),
    reason: text(row.reason),
    original: decodeOriginal(text(row.original_json)),
    fingerprint: text(row.fingerprint),
    voidedAt: nullableText(row.voided_at),
    voidReason: voidReason(row.void_reason),
    startedAt: nullableText(row.started_at),
  };
}

export class BoardOutsideStartStore {
  constructor(private readonly database: OpenBotDatabase) {}

  private get db(): DatabaseSync {
    return this.database.connection;
  }

  setting(): OutsideStartSetting {
    const row = this.db.prepare("SELECT enabled, routine_ids_json FROM board_outside_start_setting WHERE id = 1").get();
    if (!isDynamicRecord(row)) return { enabled: false, routineIds: [] };
    const ids = JSON.parse(text(row.routine_ids_json));
    return { enabled: row.enabled === 1, routineIds: Array.isArray(ids) ? ids.filter(isString) : [] };
  }

  saveSetting(setting: OutsideStartSetting, personId: string, nowIso: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO board_outside_start_setting
           (id, enabled, routine_ids_json, updated_at, updated_by_person_id) VALUES (1, ?, ?, ?, ?)`,
      )
      .run(setting.enabled ? 1 : 0, JSON.stringify(setting.routineIds), nowIso, personId);
  }

  allows(routineId: string): boolean {
    const setting = this.setting();
    return setting.enabled && setting.routineIds.includes(routineId);
  }

  record(cardId: string): OutsideCheckRecord | null {
    const row = this.db.prepare("SELECT * FROM board_outside_checks WHERE card_id = ?").get(cardId);
    return row ? decodeRecord(row) : null;
  }

  records(cardIds: readonly string[]): Map<string, OutsideCheckRecord> {
    if (cardIds.length === 0) return new Map();
    const rows = this.db
      .prepare("SELECT * FROM board_outside_checks WHERE card_id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(cardIds));
    return new Map(rows.map(decodeRecord).map((record) => [record.cardId, record]));
  }

  save(record: OutsideCheckRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO board_outside_checks (
           card_id, routine_id, routine_name, run_id, agent_id, agent_name, checked_at, reason,
           original_json, fingerprint, voided_at, void_reason, started_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.cardId,
        record.routineId,
        record.routineName,
        record.runId,
        record.agentId,
        record.agentName,
        record.checkedAt,
        record.reason,
        JSON.stringify(record.original),
        record.fingerprint,
        record.voidedAt,
        record.voidReason,
        record.startedAt,
      );
  }

  /** Checks that still wait to start a card that can still start. */
  waiting(): OutsideCheckRecord[] {
    return this.db
      .prepare(
        `SELECT k.* FROM board_outside_checks k JOIN board_cards c ON c.id = k.card_id
         WHERE k.voided_at IS NULL AND k.started_at IS NULL AND c.released = 1
           AND c.cancelled_at IS NULL AND c.completed_at IS NULL`,
      )
      .all()
      .map(decodeRecord);
  }

  setStarted(cardId: string, startedAt: string | null): void {
    this.db.prepare("UPDATE board_outside_checks SET started_at = ? WHERE card_id = ?").run(startedAt, cardId);
  }

  startedMs(): number[] {
    return this.db
      .prepare("SELECT started_at FROM board_outside_checks WHERE started_at IS NOT NULL")
      .all()
      .flatMap((row) => (isDynamicRecord(row) && isString(row.started_at) ? [Date.parse(row.started_at)] : []));
  }

  /** Past starts and the slots already promised to waiting cards. */
  plannedMs(): number[] {
    const promised = this.db
      .prepare(
        `SELECT c.start_at AS start_at FROM board_outside_checks k JOIN board_cards c ON c.id = k.card_id
         WHERE k.voided_at IS NULL AND k.started_at IS NULL AND c.released = 1
           AND c.cancelled_at IS NULL AND c.completed_at IS NULL AND c.start_at <> ''`,
      )
      .all()
      .flatMap((row) => (isDynamicRecord(row) && isString(row.start_at) ? [Date.parse(row.start_at)] : []));
    return [...this.startedMs(), ...promised];
  }
}

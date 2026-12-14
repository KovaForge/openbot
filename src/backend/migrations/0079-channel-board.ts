import type { DatabaseSync } from "node:sqlite";
import { V78_THREAD_FILE_HISTORY_SQL } from "./0078-thread-file-history";
import type { OpenBotMigration } from "./migration";

export const V79_CHANNEL_BOARD_SQL = `
  CREATE TABLE IF NOT EXISTS board_cards (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES board_cards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    start_at TEXT NOT NULL,
    due_at TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    rank INTEGER NOT NULL,
    released INTEGER NOT NULL DEFAULT 0,
    cancelled_at TEXT,
    completed_at TEXT,
    request_message_id TEXT,
    submission_id TEXT,
    dispatch_error TEXT,
    dispatch_error_kind TEXT,
    created_by_person_id TEXT NOT NULL,
    created_by_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS board_cards_parent_rank ON board_cards(parent_id, rank);
  CREATE INDEX IF NOT EXISTS board_cards_channel ON board_cards(channel_id);
  CREATE UNIQUE INDEX IF NOT EXISTS board_cards_request_message ON board_cards(request_message_id)
    WHERE request_message_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS board_cards_submission ON board_cards(submission_id)
    WHERE submission_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS board_my_day (
    person_id TEXT NOT NULL,
    card_id TEXT NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL,
    PRIMARY KEY (person_id, card_id)
  );
`;

function createChannelBoard(db: DatabaseSync): void {
  db.exec(V78_THREAD_FILE_HISTORY_SQL);
  db.exec(V79_CHANNEL_BOARD_SQL);
}

export const migration: OpenBotMigration = {
  version: 79,
  name: "channel-board",
  up: createChannelBoard,
};

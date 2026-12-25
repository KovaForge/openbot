import type { DatabaseSync } from "node:sqlite";
import { V79_CHANNEL_BOARD_SQL } from "./0079-channel-board";
import type { OpenBotMigration } from "./migration";

export const V90_BOARD_CARD_SOURCES_SQL = `
  CREATE TABLE IF NOT EXISTS board_card_sources (
    card_id TEXT PRIMARY KEY REFERENCES board_cards(id) ON DELETE CASCADE,
    dedupe_key TEXT NOT NULL,
    source_json TEXT
  );

  CREATE UNIQUE INDEX IF NOT EXISTS board_card_sources_dedupe ON board_card_sources(dedupe_key);

  CREATE TABLE IF NOT EXISTS board_activity (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
    previous_status TEXT,
    status TEXT NOT NULL,
    observed_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS board_activity_card ON board_activity(card_id, sequence);
`;

function createBoardCardSources(db: DatabaseSync): void {
  db.exec(V79_CHANNEL_BOARD_SQL);
  db.exec(V90_BOARD_CARD_SOURCES_SQL);
}

export const migration: OpenBotMigration = {
  version: 90,
  name: "board-card-sources",
  up: createBoardCardSources,
};

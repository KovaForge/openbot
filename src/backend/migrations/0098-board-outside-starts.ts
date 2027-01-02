import type { OpenBotMigration } from "./migration";

export const V102_BOARD_OUTSIDE_STARTS_SQL = `
  CREATE TABLE IF NOT EXISTS board_outside_start_setting (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    routines_json TEXT NOT NULL CHECK (json_valid(routines_json)),
    updated_at TEXT NOT NULL,
    updated_by_person_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS board_outside_checks (
    card_id TEXT PRIMARY KEY REFERENCES board_cards(id) ON DELETE CASCADE,
    routine_id TEXT NOT NULL,
    routine_name TEXT NOT NULL,
    run_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    original_json TEXT NOT NULL CHECK (json_valid(original_json)),
    fingerprint TEXT NOT NULL,
    voided_at TEXT,
    void_reason TEXT,
    started_at TEXT,
    hold_reason TEXT
  );
`;

export const migration: OpenBotMigration = {
  version: 102,
  name: "board-outside-starts",
  up: (db) => db.exec(V102_BOARD_OUTSIDE_STARTS_SQL),
};

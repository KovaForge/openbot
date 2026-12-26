import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { V90_BOARD_CARD_SOURCES_SQL } from "./migrations/0090-board-card-sources";
import { migrateOpenBotDatabase } from "./openbot-database-schema";

describe("board card sources migration", () => {
  it("keeps the cards of a version 89 database and can run its SQL again", () => {
    const db = new DatabaseSync(":memory:");
    migrateOpenBotDatabase(db, { throughVersion: 89 });
    db.exec(`INSERT INTO board_cards
      (id, title, description, channel_id, start_at, rank, created_by_person_id, created_by_name, created_at, updated_at)
      VALUES ('card-1', 'Keep me', 'Text', 'channel-1', '2026-12-01', 1, 'p', 'P', '2026-12-01', '2026-12-01')`);
    const cards = () => db.prepare("SELECT * FROM board_cards").all();
    const before = cards();

    migrateOpenBotDatabase(db, { throughVersion: 90 });
    expect(cards()).toEqual(before);

    db.exec("INSERT INTO board_card_sources (card_id, dedupe_key) VALUES ('card-1', 'key-1')");
    db.exec(V90_BOARD_CARD_SOURCES_SQL);
    expect(db.prepare("SELECT card_id, dedupe_key, source_json FROM board_card_sources").all()).toEqual([
      { card_id: "card-1", dedupe_key: "key-1", source_json: null },
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.close();
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "./openbot-database-schema";

const boardTables = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'board\\_%' ESCAPE '\\' ORDER BY name")
    .all()
    .map((row) => row.name);

describe("channel board repair migration", () => {
  it("creates the board tables of a profile from an upstream build", () => {
    const db = new DatabaseSync(":memory:");
    migrateOpenBotDatabase(db, { throughVersion: 88 });
    db.exec("DROP TABLE board_my_day; DROP TABLE board_cards");

    migrateOpenBotDatabase(db, { throughVersion: 89 });

    expect(boardTables(db)).toEqual(["board_cards", "board_my_day"]);
    db.close();
  });
});

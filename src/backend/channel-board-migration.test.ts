// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase } from "./openbot-database-schema";

it("upgrades and reopens a schema 77 file without losing existing messages", () => {
  const root = mkdtempSync(join(tmpdir(), "openbot-board-upgrade-"));
  const path = join(root, "openbot.sqlite");
  const stamp = "2026-12-13T00:00:00.000Z";
  const message = JSON.stringify({ id: "release-note", text: "Preserve this message" });
  const readMessage = (db: DatabaseSync) =>
    db.prepare("SELECT message_json FROM projection_thread_messages WHERE message_id = 'release-note'").get();
  const open = (run: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path);
    try {
      run(db);
    } finally {
      db.close();
    }
  };

  try {
    open((db) => {
      migrateOpenBotDatabase(db, { throughVersion: 77, appliedAt: stamp });
      expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 77 });
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('board_cards', 'board_my_day')").all()).toEqual(
        [],
      );
      db.prepare(
        `INSERT INTO projection_threads (thread_id, agent_id, title, created_at, updated_at, last_event_sequence)
         VALUES ('existing-thread', 'test-agent', 'Existing thread', ?, ?, 1)`,
      ).run(stamp, stamp);
      db.prepare(
        `INSERT INTO projection_thread_messages
           (thread_id, message_id, author, status, created_at, ordinal, message_json, last_event_sequence)
         VALUES ('existing-thread', 'release-note', 'user', 'completed', ?, 0, ?, 1)`,
      ).run(stamp, message);
      expect(readMessage(db)).toEqual({ message_json: message });
    });

    open((db) => {
      migrateOpenBotDatabase(db, { appliedAt: stamp });
      expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
        version: LATEST_SCHEMA_VERSION,
      });
      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 78").all()).toEqual([{ version: 78 }]);
      expect(readMessage(db)).toEqual({ message_json: message });
      db.prepare(
        `INSERT INTO board_cards
           (id, title, description, channel_id, start_at, rank, created_by_person_id, created_by_name, created_at, updated_at)
         VALUES ('test-card', 'Fixture card', '', 'test-channel', ?, 1, 'test-person', 'Test person', ?, ?)`,
      ).run(stamp, stamp, stamp);
      db.prepare("INSERT INTO board_my_day (person_id, card_id, added_at) VALUES ('test-person', 'test-card', ?)").run(
        stamp,
      );
    });

    open((db) => {
      migrateOpenBotDatabase(db);
      expect(readMessage(db)).toEqual({ message_json: message });
      expect(db.prepare("SELECT title FROM board_cards WHERE id = 'test-card'").get()).toEqual({
        title: "Fixture card",
      });
      expect(db.prepare("SELECT card_id FROM board_my_day WHERE person_id = 'test-person'").all()).toEqual([
        { card_id: "test-card" },
      ]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

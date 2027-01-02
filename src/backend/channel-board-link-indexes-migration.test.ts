import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { CHANNEL_LINKED_AGENT_MESSAGES_SQL, CHANNEL_TASKS_OF_REQUESTS_SQL } from "./channel-store";
import {
  buildDatabaseAtVersion,
  healthProblems,
  latestAppliedVersion,
  openHarnessDatabase,
  query,
  readTableRows,
  schemaVersionsThatChange,
  seedEveryTable,
} from "./migration-harness";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase, NewerDatabaseError } from "./openbot-database-schema";

const VERSION = 101;
const SEEDABLE = 99;
const INDEXES = [{ name: "channel_messages_task" }, { name: "channel_tasks_request" }];
const SOURCES = schemaVersionsThatChange({
  tables: ["projection_channel_messages", "projection_channel_tasks"],
  from: 18,
  through: VERSION - 1,
});

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function open(version: number): DatabaseSync {
  const db = openHarnessDatabase();
  databases.push(db);
  buildDatabaseAtVersion(db, Math.min(version, SEEDABLE));
  seedEveryTable(db);
  migrateOpenBotDatabase(db, { throughVersion: version });
  migrateOpenBotDatabase(db, { throughVersion: VERSION - 1 });
  return db;
}

function indexes(db: DatabaseSync): readonly unknown[] {
  return query(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('channel_messages_task', 'channel_tasks_request') ORDER BY name",
  );
}

function expectHealthy(db: DatabaseSync): void {
  expect(latestAppliedVersion(db)).toBe(VERSION);
  expect(query(db, "PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  expect(healthProblems(db)).toEqual([]);
}

function plan(db: DatabaseSync, sql: string, ...parameters: string[]): string {
  return query(db, `EXPLAIN QUERY PLAN ${sql}`, ...parameters)
    .map((row) => String(row.detail))
    .join("\n");
}

describe("channel board link indexes migration", () => {
  it.each(SOURCES)("keeps all data from schema %i", (version) => {
    const db = open(version);
    const before = readTableRows(db);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    expect(indexes(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("serves the Board reads from the new indexes", () => {
    const db = open(VERSION - 1);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(plan(db, CHANNEL_TASKS_OF_REQUESTS_SQL, "[]")).toContain("USING INDEX channel_tasks_request");
    const details = plan(db, CHANNEL_LINKED_AGENT_MESSAGES_SQL, "[]", "[]");
    expect(details).toContain("USING INDEX channel_messages_task");
    expect(details).not.toContain("SCAN projection_channel_messages");
  });

  it("rolls back the indexes if the marker fails and permits a retry", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${VERSION}
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    expect(indexes(db)).toEqual([]);
    expect(readTableRows(db)).toEqual(before);
    db.exec("DROP TRIGGER fail_marker");
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    expect(indexes(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("rolls back when the index name is taken, then retries", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.exec(`CREATE TABLE channel_tasks_request (conflict TEXT)`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${VERSION} failed`);
    expect(latestAppliedVersion(db)).toBe(VERSION - 1);
    expect(indexes(db)).toEqual([]);
    db.exec(`DROP TABLE channel_tasks_request`);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    expect(indexes(db)).toEqual(INDEXES);
    expectHealthy(db);
  });

  it("refuses a downgrade and an incomplete history before it changes the database", () => {
    const db = open(VERSION - 1);
    const before = readTableRows(db);
    db.prepare("INSERT INTO schema_migrations VALUES (?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateOpenBotDatabase(db)).toThrow(NewerDatabaseError);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(LATEST_SCHEMA_VERSION + 1);
    db.exec("DELETE FROM schema_migrations WHERE version = 20");
    expect(() => migrateOpenBotDatabase(db)).toThrow("missing version 20");
    expect(readTableRows(db)).toEqual(before);
    expect(indexes(db)).toEqual([]);
  });

  it("keeps the data when it runs again", () => {
    const db = open(VERSION - 1);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    const before = readTableRows(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
    migrateOpenBotDatabase(db, { throughVersion: VERSION });
    expect(readTableRows(db)).toEqual(before);
    expect(indexes(db)).toEqual(INDEXES);
    expectHealthy(db);
  });
});

// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migration as concurrencyMigration } from "./migrations/0080-workflow-concurrency";
import { migration as upstreamChosenMigration } from "./migrations/0094-workflow-concurrency-chosen";
import type { OpenBotMigration } from "./migrations/migration";
import { MIGRATIONS } from "./migrations/registry";
import { LATEST_SCHEMA_VERSION, migrateOpenBotDatabase, NewerDatabaseError } from "./openbot-database-schema";

// The fork adds these migrations at later versions than upstream.
function registered(upstream: Pick<OpenBotMigration, "up">): number {
  const entry = MIGRATIONS.find((migration) => migration.up === upstream.up);
  if (!entry) throw new Error("The workflow concurrency migrations are not registered.");
  return entry.version;
}

const CONCURRENCY = registered(concurrencyMigration);
const CHOSEN = registered(upstreamChosenMigration);
const PREVIOUS = CHOSEN - 1;
const SOURCES = [46, CONCURRENCY - 1, CONCURRENCY, PREVIOUS];

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function migrateUpTo(db: DatabaseSync, version: number): void {
  if (version === LATEST_SCHEMA_VERSION) {
    migrateOpenBotDatabase(db);
    return;
  }
  db.exec(`CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
}

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  migrateUpTo(db, version);
  return db;
}

function seed(db: DatabaseSync, version: number): void {
  db.exec(`
    INSERT INTO workflows (workflow_id, title, graph_revision, created_at, updated_at)
      VALUES ('workflow-1', 'Order triage', 2, '2026-04-01', '2026-04-02'),
             ('workflow-2', 'Weekly report', 0, '2026-04-03', '2026-04-03'),
             ('workflow-3', 'Support', 0, '2026-04-04', '2026-04-04');
    INSERT INTO workflow_nodes (workflow_id, node_id, position, kind, x, y, fields_json)
      VALUES ('workflow-1', 'trigger', 0, 'trigger', 0, 0, '{"trigger":"email"}');
  `);
  if (version < CONCURRENCY) return;
  db.exec(`
    UPDATE workflows SET concurrency_mode='queue' WHERE workflow_id='workflow-2';
    UPDATE workflows SET concurrency_mode='parallel', concurrency_limit=5 WHERE workflow_id='workflow-3';
    INSERT INTO workflow_trigger_queue (queue_id, workflow_id, node_id, source, item, dedup_key, payload, received_at)
      VALUES ('q-1', 'workflow-2', 'trigger', 'email', 'Order #1', 'd-1', '{}', '2026-04-04T00:00:00.000Z');
  `);
}

type Contents = Record<string, Record<string, SQLOutputValue>[]>;

function contents(db: DatabaseSync): Contents {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
       AND name <> 'schema_migrations' AND name NOT LIKE 'agent_memory_search%' AND name NOT LIKE 'thread_message_search%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
    version: CHOSEN,
  });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("workflow concurrency chosen migration", () => {
  it.each(SOURCES)("keeps every row and rule from schema %i and marks no rule as chosen", (version) => {
    const db = databaseAt(version);
    seed(db, version);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateUpTo(db, CHOSEN);
    expect(contents(db)).toEqual({
      ...before,
      workflows: (before.workflows ?? []).map((row) => ({ ...row, concurrency_chosen: 0 })),
    });
    expectHealthy(db);
  });

  it("rolls back after a late failure and succeeds on retry", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version=${CHOSEN}
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateOpenBotDatabase(db)).toThrow(`migration to version ${CHOSEN} failed`);
    expect(contents(db)).toEqual(before);
    db.exec("DROP TRIGGER fail_marker");
    migrateUpTo(db, CHOSEN);
    expectHealthy(db);
  });

  it("keeps a column and a choice that a development build added before the marker", () => {
    const db = databaseAt(PREVIOUS);
    seed(db, PREVIOUS);
    db.exec(
      "ALTER TABLE workflows ADD COLUMN concurrency_chosen INTEGER NOT NULL DEFAULT 0 CHECK(concurrency_chosen IN (0, 1))",
    );
    db.exec("UPDATE workflows SET concurrency_chosen=1 WHERE workflow_id='workflow-1'");
    migrateUpTo(db, CHOSEN);
    expect(db.prepare("SELECT workflow_id FROM workflows WHERE concurrency_chosen=1").all()).toEqual([
      { workflow_id: "workflow-1" },
    ]);
    expectHealthy(db);
  });

  it("refuses a choice that is not 0 or 1, and a database of a newer version", () => {
    const db = databaseAt(CHOSEN);
    seed(db, CHOSEN);
    expect(() => db.exec("UPDATE workflows SET concurrency_chosen=2")).toThrow(/CHECK constraint failed/u);
    db.prepare("INSERT INTO schema_migrations VALUES(?, 'now')").run(LATEST_SCHEMA_VERSION + 1);
    expect(() => migrateOpenBotDatabase(db)).toThrow(NewerDatabaseError);
  });
});

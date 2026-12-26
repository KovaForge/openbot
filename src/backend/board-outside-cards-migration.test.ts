import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "./openbot-database-schema";

describe("board outside cards migration", () => {
  it("marks existing sourced cards conservatively while keeping internal cards and strict post-free-reset reviews", () => {
    const db = new DatabaseSync(":memory:");
    migrateOpenBotDatabase(db, { throughVersion: 93 });
    const insertCard = db.prepare(`INSERT INTO board_cards
      (id, parent_id, title, description, channel_id, start_at, tags_json, rank, released, created_by_person_id, created_by_name, created_at, updated_at)
      VALUES (?, ?, ?, 'Text', 'channel-1', '', ?, ?, ?, 'p', 'P', '2026-12-01', '2026-12-01')`);
    const insertSource = db.prepare(
      "INSERT INTO board_card_sources (card_id, dedupe_key, source_json) VALUES (?, ?, ?)",
    );

    insertCard.run("manual", null, "Manual", "[]", 0, 0);
    insertCard.run("imported", null, "Imported", '["github"]', 1, 0);
    insertSource.run("imported", "github:pr:12", '{"url":"https://example.com/12"}');
    insertCard.run("imported-sub", "imported", "Subtask", "[]", 0, 0);
    insertCard.run("sourced-no-url", null, "Sourced", "[]", 2, 0);
    insertSource.run("sourced-no-url", "agent:key:1", null);
    insertCard.run(
      "review-safe",
      null,
      "Cross-model review",
      '["awaiting-mixed-models","post-free-reset-review","free-reset-family:anthropic"]',
      3,
      0,
    );
    insertSource.run("review-safe", "post-free-reset-review:channel-1:task-1", null);
    insertCard.run(
      "review-forged-no-await",
      null,
      "Forged",
      '["post-free-reset-review","free-reset-family:google"]',
      4,
      0,
    );
    insertSource.run("review-forged-no-await", "post-free-reset-review:channel-1:task-2", null);
    insertCard.run(
      "review-released",
      null,
      "Released review",
      '["awaiting-mixed-models","post-free-reset-review","free-reset-family:google"]',
      5,
      1,
    );
    insertSource.run("review-released", "post-free-reset-review:channel-1:task-3", null);
    insertCard.run(
      "review-with-source",
      null,
      "Review with source",
      '["awaiting-mixed-models","post-free-reset-review","free-reset-family:google"]',
      6,
      0,
    );
    insertSource.run(
      "review-with-source",
      "post-free-reset-review:channel-1:task-4",
      '{"url":"https://example.com/4"}',
    );
    insertCard.run("bad-tags", null, "Bad tags", "{not json", 7, 0);
    insertSource.run("bad-tags", "post-free-reset-review:channel-1:task-5", null);
    insertCard.run(
      "review-wrong-case",
      null,
      "Wrong case",
      '["awaiting-mixed-models","post-free-reset-review","FREE-RESET-FAMILY:google"]',
      8,
      0,
    );
    insertSource.run("review-wrong-case", "POST-FREE-RESET-REVIEW:channel-1:task-6", null);

    migrateOpenBotDatabase(db);

    const rows = db.prepare("SELECT id, title, external FROM board_cards ORDER BY id").all();
    expect(rows).toEqual([
      { id: "bad-tags", title: "Bad tags", external: 1 },
      { id: "imported", title: "Imported", external: 1 },
      { id: "imported-sub", title: "Subtask", external: 1 },
      { id: "manual", title: "Manual", external: 0 },
      { id: "review-forged-no-await", title: "Forged", external: 1 },
      { id: "review-released", title: "Released review", external: 1 },
      { id: "review-safe", title: "Cross-model review", external: 0 },
      { id: "review-with-source", title: "Review with source", external: 1 },
      { id: "review-wrong-case", title: "Wrong case", external: 1 },
      { id: "sourced-no-url", title: "Sourced", external: 1 },
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.close();
  });
});

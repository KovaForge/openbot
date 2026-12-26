import type { DatabaseSync } from "node:sqlite";
import type { OpenBotMigration } from "./migration";

export const V94_BOARD_OUTSIDE_CARDS_SQL = `
  ALTER TABLE board_cards ADD COLUMN external INTEGER NOT NULL DEFAULT 0 CHECK (external IN (0, 1));

  UPDATE board_cards
  SET external = 1
  WHERE id IN (
    SELECT s.card_id
    FROM board_card_sources s
    JOIN board_cards c ON c.id = s.card_id
    WHERE NOT (
      c.parent_id IS NULL
      AND c.released = 0
      AND s.source_json IS NULL
      AND s.dedupe_key GLOB 'post-free-reset-review:*'
      AND json_valid(c.tags_json)
      AND json_type(c.tags_json) = 'array'
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value = 'awaiting-mixed-models')
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value = 'post-free-reset-review')
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value GLOB 'free-reset-family:*')
    )
  )
  OR parent_id IN (
    SELECT s.card_id
    FROM board_card_sources s
    JOIN board_cards c ON c.id = s.card_id
    WHERE NOT (
      c.parent_id IS NULL
      AND c.released = 0
      AND s.source_json IS NULL
      AND s.dedupe_key GLOB 'post-free-reset-review:*'
      AND json_valid(c.tags_json)
      AND json_type(c.tags_json) = 'array'
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value = 'awaiting-mixed-models')
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value = 'post-free-reset-review')
      AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value GLOB 'free-reset-family:*')
    )
  );
`;

function markBoardOutsideCards(db: DatabaseSync): void {
  db.exec(V94_BOARD_OUTSIDE_CARDS_SQL);
}

export const migration: OpenBotMigration = {
  version: 94,
  name: "board-outside-cards",
  up: markBoardOutsideCards,
};

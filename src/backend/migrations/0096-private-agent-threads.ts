import type { DatabaseSync } from "node:sqlite";
import type { OpenBotMigration } from "./migration";
import { isDynamicRecord, isString } from "./runtime-values";

export const V96_PRIVATE_AGENT_THREADS_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS agent_threads_private ON projection_agent_threads(agent_id, private_member_id)
    WHERE private_member_id IS NOT NULL;
`;

function addPrivateMemberId(db: DatabaseSync): void {
  const existing = db
    .prepare("PRAGMA table_info(projection_agent_threads)")
    .all()
    .some((column) => isDynamicRecord(column) && isString(column.name) && column.name === "private_member_id");
  if (!existing) db.exec("ALTER TABLE projection_agent_threads ADD COLUMN private_member_id TEXT");
  db.exec(V96_PRIVATE_AGENT_THREADS_INDEX_SQL);
}

export const migration: OpenBotMigration = {
  version: 96,
  name: "private-agent-threads",
  up: addPrivateMemberId,
};

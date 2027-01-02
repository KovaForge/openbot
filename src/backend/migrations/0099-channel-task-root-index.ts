import type { OpenBotMigration } from "./migration";

export const V103_CHANNEL_TASK_ROOT_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS channel_tasks_root
    ON projection_channel_tasks(channel_id, json_extract(task_json, '$.rootTaskId'));
`;

export const migration: OpenBotMigration = {
  version: 103,
  name: "channel-task-root-index",
  up: (db) => db.exec(V103_CHANNEL_TASK_ROOT_INDEX_SQL),
};

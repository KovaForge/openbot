import type { OpenBotMigration } from "./migration";

export const V101_CHANNEL_BOARD_LINK_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS channel_messages_task
    ON projection_channel_messages(channel_id, json_extract(message_json, '$.taskId'), sequence)
    WHERE json_extract(message_json, '$.taskId') IS NOT NULL;
  CREATE INDEX IF NOT EXISTS channel_tasks_request
    ON projection_channel_tasks(channel_id, json_extract(task_json, '$.requestMessageId'));
`;

export const migration: OpenBotMigration = {
  version: 101,
  name: "channel-board-link-indexes",
  up: (db) => db.exec(V101_CHANNEL_BOARD_LINK_INDEXES_SQL),
};

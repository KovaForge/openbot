import type { DatabaseSync } from "node:sqlite";
import { V79_CHANNEL_BOARD_SQL } from "./0079-channel-board";
import type { OpenBotMigration } from "./migration";

/**
 * Upstream records version 79 for another migration, so a profile that an upstream build made never
 * runs the fork's channel-board migration. Each statement is `IF NOT EXISTS`.
 */
function createMissingChannelBoard(db: DatabaseSync): void {
  db.exec(V79_CHANNEL_BOARD_SQL);
}

export const migration: OpenBotMigration = {
  version: 89,
  name: "channel-board-repair",
  up: createMissingChannelBoard,
};

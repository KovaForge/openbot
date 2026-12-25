// Tests that migrate an older fixture through the current schema expect these tables to start empty.
export const EMPTY_BOARD_SOURCE_TABLES = { board_activity: [], board_card_sources: [] };
export const EMPTY_CHANNEL_BOARD_TABLES = { ...EMPTY_BOARD_SOURCE_TABLES, board_cards: [], board_my_day: [] };

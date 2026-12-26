import { isDynamicRecord, isString } from "../runtime-values";

export const BOARD_NOTICES_CAPABILITY = "board-notices-v1";

export type BoardNoticeOutcome = "started" | "done" | "stuck";

export type BoardNoticeReason = "failure" | "stopped" | "channel_unavailable";

export interface BoardNoticeEvent {
  type: "board-notice";
  cardId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  outcome: BoardNoticeOutcome;
  reason: BoardNoticeReason | null;
}

export function boardNoticeEvent(value: unknown): BoardNoticeEvent | null {
  if (!isDynamicRecord(value) || value.type !== "board-notice") return null;
  const { cardId, title, channelId, channelTitle, outcome, reason } = value;
  if (!isString(cardId) || !cardId || !isString(channelId) || !channelId) return null;
  if (!isString(title) || !isString(channelTitle)) return null;
  if (outcome !== "started" && outcome !== "done" && outcome !== "stuck") return null;
  if (reason !== null && reason !== "failure" && reason !== "stopped" && reason !== "channel_unavailable") return null;
  return { type: "board-notice", cardId, title, channelId, channelTitle, outcome, reason };
}

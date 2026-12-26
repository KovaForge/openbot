import type { NotificationRules, ServerNotificationLevel } from "@openbot/contracts/ipc";
import type { BoardNoticeEvent } from "@openbot/contracts/team-protocol/board-notices-v1";
import type { AppTranslate } from "@openbot/i18n";
import { notificationRulesAllow } from "./notification-rules";

const TITLE_LENGTH = 80;

const STUCK_BODY = {
  failure: "notification.boardFailed",
  stopped: "notification.boardStopped",
  channel_unavailable: "notification.boardChannelUnavailable",
} as const;

export function boardNotificationAllowed(
  event: BoardNoticeEvent,
  rules: NotificationRules | null,
  level: ServerNotificationLevel,
  device: "computer" | "phone",
  now: number,
): boolean {
  const kind = event.outcome === "stuck" ? "failed" : "channel";
  if (rules) return notificationRulesAllow(rules, { kind, agentId: null, channelId: event.channelId }, device, now);
  return kind === "failed" ? level !== "nothing" : level === "all";
}

export function boardNotification(
  event: BoardNoticeEvent,
  translate: AppTranslate,
  redact: (text: string) => string,
  preview: boolean,
): { title: string; body: string } {
  const line = redact(preview ? event.title : event.channelTitle)
    .replace(/\s+/g, " ")
    .trim();
  const title = line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
  const key =
    event.outcome === "started"
      ? "notification.boardStarted"
      : event.outcome === "done"
        ? "notification.boardDone"
        : STUCK_BODY[event.reason ?? "failure"];
  return { title, body: translate(key, { channel: redact(event.channelTitle) }) };
}

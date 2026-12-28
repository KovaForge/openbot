import type { ConfigSyncError, NotificationRules, ServerNotificationLevel } from "@openbot/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@openbot/i18n";
import { notificationRulesAllowMutableKind } from "@openbot/team-client/notification-rules";
import type { ConfigSyncNotice } from "./config-sync-service";

export interface ConfigSyncNoticeSource {
  on(event: "notice", listener: (notice: ConfigSyncNotice) => void): unknown;
  off(event: "notice", listener: (notice: ConfigSyncNotice) => void): unknown;
}

const CONFIG_SYNC_ERROR_KEYS = {
  "invalid-target": "server.configSync.error.invalidTarget",
  "not-connected": "server.configSync.error.notConnected",
  "no-access": "server.configSync.error.noAccess",
  "not-private": "server.configSync.error.notPrivate",
  "repository-changed": "server.configSync.error.repositoryChanged",
  conflict: "server.configSync.error.conflict",
  "blocked-secret": "server.configSync.error.blockedSecret",
  unreachable: "server.configSync.error.unreachable",
  failed: "server.configSync.error.failed",
} as const satisfies Record<ConfigSyncError, AppTextKey>;

export function configSyncErrorKey(error: ConfigSyncError): AppTextKey {
  return CONFIG_SYNC_ERROR_KEYS[error];
}

export function configSyncNoticeContent(
  notice: ConfigSyncNotice,
  translate: AppTranslate,
): { title: string; body: string } {
  if (notice.kind === "recovered") {
    return {
      title: translate("notification.configSync.recoveredTitle"),
      body: translate("notification.configSync.recoveredBody"),
    };
  }
  return {
    title: translate("notification.configSync.failedTitle"),
    body: translate("notification.configSync.failedBody", {
      reason: translate(configSyncErrorKey(notice.error)),
    }),
  };
}

export function configSyncNoticeAllowed(
  level: ServerNotificationLevel | null | undefined,
  muted: boolean,
  rules: NotificationRules | null,
  surface: "computer" | "phone",
  now: number,
): boolean {
  if (muted) return false;
  if (rules) return notificationRulesAllowMutableKind(rules, null, surface, now);
  return level !== "nothing";
}

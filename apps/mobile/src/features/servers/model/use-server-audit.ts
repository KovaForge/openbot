import type { AgentAccessLevel, ServerAuditEntry, ServerAuditName } from "@openbot/contracts/ipc";
import type { MobileTextKey } from "@openbot/i18n/mobile";
import { useQuery } from "@tanstack/react-query";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { AGENT_ACCESS_LEVEL_KEYS, SERVER_ROLE_LABEL_KEYS } from "@/features/servers/model/server-role";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import type { MobileText } from "@/shared/lib/text";

export const AUDIT_FILTERS = ["all", "members", "roles", "agents", "settings"] as const;
export type AuditFilter = (typeof AUDIT_FILTERS)[number];

export const AUDIT_FILTER_KEYS = {
  all: "mobile.server.audit.filterAll",
  members: "mobile.server.audit.filterMembers",
  roles: "mobile.server.audit.filterRoles",
  agents: "mobile.server.audit.filterAgents",
  settings: "mobile.server.audit.filterSettings",
} as const satisfies Record<AuditFilter, MobileTextKey>;

type Piece =
  | { kind: "text"; text: string }
  | { kind: "key"; text: string; level?: AgentAccessLevel }
  | { kind: "to"; text: string };

export type AuditPart = Piece & { id: number };

type Key = Extract<Piece, { kind: "key" }>;

const MARK = "\u0000";

export function auditLine(entry: ServerAuditEntry, t: MobileText["t"]): AuditPart[] {
  const values: Piece[][] = [];
  const show = (...parts: Piece[]) => `${MARK}${values.push(parts) - 1}${MARK}`;
  const key = (text: string, level?: AgentAccessLevel): Key =>
    level ? { kind: "key", text, level } : { kind: "key", text };
  const name = (value: ServerAuditName) => key(value.name);
  const step = (from: Key, to: Key) => show(from, { kind: "to", text: t("mobile.server.audit.to") }, to);
  const memberRole = (role: "admin" | "member") => key(t(SERVER_ROLE_LABEL_KEYS[role]));
  const level = (value: AgentAccessLevel) => key(t(AGENT_ACCESS_LEVEL_KEYS[value]), value);
  const change = entry.change;
  const line = (() => {
    switch (change.kind) {
      case "member-joined":
        return t("mobile.server.audit.memberJoined", {
          member: show(name(change.member)),
          role: show(memberRole(change.role)),
        });
      case "member-removed":
        return entry.actor?.id === change.member.id
          ? t("mobile.server.audit.memberLeft", { member: show(name(change.member)) })
          : t("mobile.server.audit.memberRemoved", { member: show(name(change.member)) });
      case "member-role":
        return t("mobile.server.audit.memberRole", {
          member: show(name(change.member)),
          change: step(memberRole(change.from), memberRole(change.to)),
        });
      case "member-renamed": {
        const member = show(name(change.member));
        if (!change.from) return t("mobile.server.audit.memberNameSet", { member, to: show(key(change.to)) });
        if (!change.to) return t("mobile.server.audit.memberNameCleared", { member, from: show(key(change.from)) });
        return t("mobile.server.audit.memberNameChanged", { member, change: step(key(change.from), key(change.to)) });
      }
      case "role-created":
        return t("mobile.server.audit.roleCreated", { role: show(name(change.role)) });
      case "role-renamed":
        return t("mobile.server.audit.roleRenamed", { change: step(key(change.from), key(change.to)) });
      case "role-deleted":
        return t("mobile.server.audit.roleDeleted", { role: show(name(change.role)) });
      case "role-member": {
        const parts = { member: show(name(change.member)), role: show(name(change.role)) };
        return change.added
          ? t("mobile.server.audit.roleMemberAdded", parts)
          : t("mobile.server.audit.roleMemberRemoved", parts);
      }
      case "agent-level":
        return t("mobile.server.audit.agentLevel", {
          agent: show(name(change.agent)),
          role: show(change.role ? name(change.role) : key(t("mobile.server.roles.everyone"))),
          change: step(level(change.from), level(change.to)),
        });
      case "cli-setting":
        return t(CLI_SETTING_KEYS[change.outcome], {
          setting: show(key(change.setting)),
          change: step(key(change.from), key(change.to)),
        });
    }
  })();
  return line
    .split(MARK)
    .flatMap((piece, index): Piece[] => {
      if (index % 2 === 0) return piece ? [{ kind: "text", text: piece }] : [];
      return values[Number(piece)] ?? [];
    })
    .map((piece, id) => ({ ...piece, id }));
}

const CLI_SETTING_KEYS = {
  requested: "mobile.server.audit.cliSettingRequested",
  applied: "mobile.server.audit.cliSetting",
  failed: "mobile.server.audit.cliSettingFailed",
} as const;

export function auditLineText(parts: readonly AuditPart[]): string {
  return parts.map((part) => (part.kind === "to" ? ` ${part.text} ` : part.text)).join("");
}

export function auditActor(entry: ServerAuditEntry, t: MobileText["t"]): string {
  const unnamed = entry.change.kind === "member-joined" || entry.change.kind === "cli-setting";
  return entry.actor?.name ?? (unnamed ? "" : t("mobile.server.audit.unknownActor"));
}

export function useServerAudit(serverId: string) {
  const available = useMobileWorkspaceSelector((workspace) => workspace.canReadServerAudit(serverId));
  const { loadServerAuditLog } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const log = useQuery({
    queryKey: queryKeys.serverAudit(queryScope, serverId),
    enabled: available,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => loadServerAuditLog(serverId),
  });
  return { available, log };
}

import { INPUT_LIMITS } from "../input-limits";
import { isDynamicRecord, isString } from "../runtime-values";
import {
  adminRoute,
  boolean,
  fields,
  identifier,
  nullable,
  type OptionalRouteCodec,
  oneOf,
  string,
} from "./admin-wire";
import type { TeamProtocolV8BaseJsonValue } from "./v8-base";

export const MEMBER_DISPLAY_NAME_CAPABILITY = "member-display-name-v1";

export const MEMBER_DISPLAY_NAME_ROUTES = {
  set: "/v1/admin/team/members/set-name",
} as const;

const member = fields(
  {
    id: identifier,
    username: string(INPUT_LIMITS.email),
    email: nullable(string(INPUT_LIMITS.email)),
    name: nullable(string(INPUT_LIMITS.accountName)),
    role: oneOf("owner", "admin", "member"),
    createdAt: string(64),
    disabled: boolean,
  },
  {
    serverDisplayName: nullable(string(INPUT_LIMITS.accountName)),
    avatarUrl: nullable(string(INPUT_LIMITS.avatarUrl)),
    chatColor: string(32),
  },
);

export const MEMBER_DISPLAY_NAME_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    MEMBER_DISPLAY_NAME_ROUTES.set,
    adminRoute(fields({ memberId: identifier, serverDisplayName: nullable(string(INPUT_LIMITS.accountName)) }), member),
  ],
]);

export function withPresenceServerDisplayNames(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || !Array.isArray(projected.members)) return projected;
  if (!isDynamicRecord(source) || !Array.isArray(source.members)) return projected;
  const names = new Map<unknown, string | null>();
  const members: unknown[] = source.members;
  for (const member of members) {
    if (!isDynamicRecord(member) || member.serverDisplayName === undefined) continue;
    const name = member.serverDisplayName;
    if (name !== null && (!isString(name) || name.length > INPUT_LIMITS.accountName))
      throw new Error("Invalid server member name.");
    names.set(member.id, name);
  }
  if (names.size === 0) return projected;
  return {
    ...projected,
    members: projected.members.map((member) => {
      if (!isDynamicRecord(member)) return member;
      const name = names.get(member.id);
      return name === undefined ? member : { ...member, serverDisplayName: name };
    }),
  };
}

export function withEventServerDisplayNames(
  projected: TeamProtocolV8BaseJsonValue,
  source: unknown,
): TeamProtocolV8BaseJsonValue {
  if (!isDynamicRecord(projected) || projected.type !== "team-presence" || projected.snapshot === undefined)
    return projected;
  if (!isDynamicRecord(source)) return projected;
  return { ...projected, snapshot: withPresenceServerDisplayNames(projected.snapshot, source.snapshot) };
}

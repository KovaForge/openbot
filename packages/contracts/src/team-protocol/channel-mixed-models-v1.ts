import { CHANNEL_MODEL_FAMILIES_LIMIT } from "../ipc-chat-channels";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, boolean, fields, identifier, list, nullable, type OptionalRouteCodec, string } from "./admin-wire";
import { CHANNEL_ROUTES } from "./channels-v1";
import { teamRoutePathname } from "./route-pathname";
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const CHANNEL_MIXED_MODELS_CAPABILITY = "channel-mixed-models-v1";
export const CHANNEL_MODEL_FAMILIES_STATUS_CAPABILITY = "channel-model-families-status-v1";
export const CHANNEL_MODEL_FAMILIES_ROUTE = "/v1/channels/model-families";

export const CHANNEL_MODEL_FAMILIES_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    CHANNEL_MODEL_FAMILIES_ROUTE,
    adminRoute(
      fields({ channelId: identifier }),
      fields({
        requireMixedModelFamilies: boolean,
        availableFamilies: list(string(64), CHANNEL_MODEL_FAMILIES_LIMIT),
        mixedAvailable: boolean,
        nextResetAt: nullable(string(80)),
      }),
    ),
  ],
]);

function mixedModels(value: unknown): { [key: string]: TeamProtocolV2Json } {
  if (!isDynamicRecord(value) || value.requireMixedModelFamilies === undefined) return {};
  if (typeof value.requireMixedModelFamilies !== "boolean")
    throw new Error("Invalid channel mixed model families setting.");
  return { requireMixedModelFamilies: value.requireMixedModelFamilies };
}

function withMixedModels(projected: TeamProtocolV2Json, source: unknown): TeamProtocolV2Json {
  if (!isDynamicRecord(projected)) return projected;
  return { ...projected, ...mixedModels(source) };
}

export function withChannelDraftMixedModels(
  path: string,
  projected: TeamProtocolV2Json,
  source: unknown,
): TeamProtocolV2Json {
  const pathname = teamRoutePathname(path);
  if (pathname !== CHANNEL_ROUTES.command || !isDynamicRecord(projected) || projected.type !== "save") return projected;
  if (!isDynamicRecord(source) || projected.draft === undefined) return projected;
  return { ...projected, draft: withMixedModels(projected.draft, source.draft) };
}

export function withChannelMixedModels(
  path: string,
  projected: TeamProtocolV2Json,
  source: unknown,
): TeamProtocolV2Json {
  const pathname = teamRoutePathname(path);
  if (pathname === CHANNEL_ROUTES.command) return withMixedModels(projected, source);
  if (pathname === CHANNEL_ROUTES.read) {
    if (!isDynamicRecord(projected) || !isDynamicRecord(source)) return projected;
    return { ...projected, channel: withMixedModels(projected.channel ?? null, source.channel) };
  }
  if (pathname !== CHANNEL_ROUTES.list || !Array.isArray(projected) || !Array.isArray(source)) return projected;
  return projected.map((summary, index) => withMixedModels(summary, source[index]));
}

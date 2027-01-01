import { isString } from "../runtime-values";
import { eachPromptResolution } from "./prompt-resolutions";
import { decodeTeamProtocolV2Json } from "./webrtc-framing";

export const TEAM_PROMPT_CLOSE_REASON_CAPABILITY = "prompt-close-reason-v1";

type CloseReason = { closedBy?: "message"; closedNote?: string };

function closeReasons(source: unknown): ReadonlyMap<string, CloseReason> {
  const reasons = new Map<string, CloseReason>();
  eachPromptResolution(source, "cancelled", (messageId, { closedBy, closedNote }) => {
    if (closedBy === "message") reasons.set(messageId, { closedBy });
    else if (isString(closedNote)) reasons.set(messageId, { closedNote });
  });
  return reasons;
}

function apply(target: unknown, reasons: ReadonlyMap<string, CloseReason>): void {
  eachPromptResolution(target, "cancelled", (messageId, resolution) => {
    Object.assign(resolution, reasons.get(messageId));
  });
}

export function addPromptCloseReasons(target: unknown, source: unknown): void {
  const reasons = closeReasons(source);
  if (reasons.size > 0) apply(target, reasons);
}

export function withPromptCloseReasons(encoded: string, source: unknown): string {
  const reasons = closeReasons(source);
  if (reasons.size === 0) return encoded;
  const value = decodeTeamProtocolV2Json(JSON.parse(encoded));
  apply(value, reasons);
  return JSON.stringify(value);
}

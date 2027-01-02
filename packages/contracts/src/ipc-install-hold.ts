import { isDynamicRecord } from "./runtime-values";

// New agent and routine turns wait while a staged build is installed. Messages from people still start.
export interface InstallHoldStatus {
  hold: { since: number; until: number; version: string | null } | null;
}

export function decodeInstallHoldStatus(value: unknown): InstallHoldStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid install hold.");
  const { hold } = value;
  if (hold === null) return { hold: null };
  if (
    !isDynamicRecord(hold) ||
    typeof hold.since !== "number" ||
    typeof hold.until !== "number" ||
    (hold.version !== null && typeof hold.version !== "string")
  )
    throw new Error("Invalid install hold.");
  return { hold: { since: hold.since, until: hold.until, version: hold.version } };
}

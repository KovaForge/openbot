import { isDynamicRecord, isString } from "./runtime-values";

export const ATOMIC_COMMIT_OWNERS_MAX = 20;

/** GitHub user and organisation names: letters, digits and single hyphens inside, at most 39. */
const GITHUB_OWNER_NAME = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/u;

/** GitHub owners whose repositories need atomic commits. An empty list turns the rule off. */
export interface AtomicCommitSettings {
  owners: string[];
}

export function isGitHubOwnerName(value: unknown): value is string {
  return isString(value) && value.length <= 39 && GITHUB_OWNER_NAME.test(value);
}

/** Trims, removes duplicates without regard to case, and refuses anything that is not an owner name. */
export function parseAtomicCommitOwners(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Invalid atomic commit owners.");
  const owners = new Map<string, string>();
  for (const item of value) {
    const name = isString(item) ? item.trim() : item;
    if (!isGitHubOwnerName(name)) throw new Error("Invalid atomic commit owners.");
    if (!owners.has(name.toLowerCase())) owners.set(name.toLowerCase(), name);
    if (owners.size > ATOMIC_COMMIT_OWNERS_MAX) throw new Error("Invalid atomic commit owners.");
  }
  return [...owners.values()];
}

export function parseAtomicCommitSettings(value: unknown): AtomicCommitSettings {
  if (!isDynamicRecord(value)) throw new Error("Invalid atomic commit owners.");
  return { owners: parseAtomicCommitOwners(value.owners) };
}

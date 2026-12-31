import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BloodOutcome, BloodOutcomeState, BloodOutcomes } from "@openbot/contracts/blood-chat";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

const DELIVERED_SHOWN = 30;
const EVIDENCE_SHOWN = 4;
const TEXT_LIMIT = 400;
const FILE_LIMIT_BYTES = 256 * 1024;

/** The ledger root comes from the host alone. No path is ever taken from the page. */
export function outcomeLedgerRoot(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.CEO_PROMPTS_ROOT || join(homedir(), "Work", "KovaForge", "ceo-prompts");
}

function text(value: unknown): string {
  return isString(value) ? value.slice(0, TEXT_LIMIT) : "";
}

function records(value: unknown): DynamicRecord[] {
  return Array.isArray(value) ? value.filter(isDynamicRecord) : [];
}

function outcomeState(status: unknown): BloodOutcomeState | null {
  if (status === "open" || status === "in_progress") return "open";
  return status === "blocked" || status === "delivered" ? status : null;
}

interface CheckResult {
  label: string;
  passed: boolean;
}

/** Reads the last check results the ledger tool saved. It never runs a check. */
async function readCheckState(root: string): Promise<Map<string, CheckResult[]>> {
  const results = new Map<string, CheckResult[]>();
  try {
    const parsed = JSON.parse(await readFile(join(root, ".local-state.json"), "utf8"));
    if (!isDynamicRecord(parsed)) return results;
    for (const item of records(parsed.items)) {
      results.set(
        text(item.id),
        records(item.checks).map((check) => ({ label: text(check.summary), passed: check.status === "pass" })),
      );
    }
  } catch {
    // Without saved results every check reads as not passed.
  }
  return results;
}

export function parseOutcome(value: unknown, checked: ReadonlyMap<string, CheckResult[]>): BloodOutcome | null {
  if (!isDynamicRecord(value)) return null;
  const state = outcomeState(value.status);
  const id = text(value.id);
  if (!state || !id) return null;
  const saved = checked.get(id);
  const specs = records(value.verify);
  const checks = specs.map((spec, index) => {
    const result = saved?.length === specs.length ? saved[index] : undefined;
    return {
      label: text(spec.description) || result?.label || text(spec.kind),
      // The ledger is the authority on delivery, whatever the saved check results say.
      passed: state === "delivered" || result?.passed === true,
    };
  });
  return {
    id,
    title: text(value.title),
    owner: text(value.owner),
    channel: text(value.channel),
    state,
    blocker: text(value.blocker) || null,
    updatedAt: text(value.updated_at),
    deliveredAt: text(value.delivered_at) || null,
    checks,
    evidence: records(value.evidence)
      .slice(-EVIDENCE_SHOWN)
      .map((entry) => ({ at: text(entry.at), actor: text(entry.actor), summary: text(entry.summary) })),
  };
}

export function createOutcomeReader(root: string): () => Promise<BloodOutcomes> {
  // Unchanged files are not read again, so a refresh costs one stat per item.
  const cache = new Map<string, { mtimeMs: number; value: DynamicRecord | null }>();

  async function readItem(path: string): Promise<DynamicRecord | null> {
    const info = await stat(path);
    if (!info.isFile() || info.size > FILE_LIMIT_BYTES) return null;
    const known = cache.get(path);
    if (known?.mtimeMs === info.mtimeMs) return known.value;
    const parsed = JSON.parse(await readFile(path, "utf8"));
    const value = isDynamicRecord(parsed) ? parsed : null;
    cache.set(path, { mtimeMs: info.mtimeMs, value });
    return value;
  }

  return async () => {
    let names: string[];
    try {
      names = await readdir(join(root, "items"), { recursive: true });
    } catch {
      return { available: false, items: [], deliveredTotal: 0 };
    }
    const checked = await readCheckState(root);
    const parsed = await Promise.all(
      names
        .filter((name) => name.endsWith(".json"))
        .map((name) =>
          readItem(join(root, "items", name)).then(
            (value) => parseOutcome(value, checked),
            () => null,
          ),
        ),
    );
    const items = parsed
      .filter((item): item is BloodOutcome => item !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const delivered = items.filter((item) => item.state === "delivered");
    return {
      available: true,
      items: [...items.filter((item) => item.state !== "delivered"), ...delivered.slice(0, DELIVERED_SHOWN)],
      deliveredTotal: delivered.length,
    };
  };
}

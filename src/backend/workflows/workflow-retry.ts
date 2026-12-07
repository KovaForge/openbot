import { matchingSourceKeys } from "@openbot/i18n/source";
import type { StoredWorkflowStep } from "./workflow-run-store";

export const AUTO_RETRY_REQUEST_PREFIX = "auto-retry:";
export const AUTO_RETRY_DELAYS_MS = [5 * 60_000, 20 * 60_000, 80 * 60_000] as const;

const PASSING_MODEL_FAILURES = new Set([
  "error.workflow.providerBusy",
  "error.workflow.modelBusy",
  "error.workflow.providerOffline",
  "error.workflow.modelTimedOut",
  "error.workflow.modelFailed",
  "error.workflow.interrupted",
  "error.provider.usageLimitReached",
]);
const PASSING_AGENT_FAILURES = new Set(["error.workflow.handoffFailed"]);

function passingFailures(kind: StoredWorkflowStep["kind"]): ReadonlySet<string> | null {
  switch (kind) {
    case "llm":
    case "condition":
      return PASSING_MODEL_FAILURES;
    case "agent":
      return PASSING_AGENT_FAILURES;
    default:
      return null;
  }
}

export function failedForPassingReason(
  step: Pick<StoredWorkflowStep, "kind" | "status" | "error" | "deliveryId">,
): boolean {
  if (step.status !== "failed" || !step.error) return false;
  if (step.kind === "agent" && step.deliveryId !== null) return false;
  const passing = passingFailures(step.kind);
  return passing !== null && matchingSourceKeys(step.error).some((key) => passing.has(key));
}

export function isAutoRetry(step: Pick<StoredWorkflowStep, "requestId">): boolean {
  return step.requestId.startsWith(AUTO_RETRY_REQUEST_PREFIX);
}

export function autoRetryRequestId(failed: Pick<StoredWorkflowStep, "id">): string {
  return `${AUTO_RETRY_REQUEST_PREFIX}${failed.id}`;
}

export function autoRetryDueAt(
  failed: StoredWorkflowStep,
  earlierAttempts: readonly StoredWorkflowStep[],
  delays: readonly number[] = AUTO_RETRY_DELAYS_MS,
): Date | null {
  if (failed.runId === null || !failed.endedAt || !failedForPassingReason(failed)) return null;
  let made = 0;
  for (const step of [failed, ...earlierAttempts]) {
    if (!isAutoRetry(step)) break;
    made += 1;
  }
  const delay = delays[made];
  if (delay === undefined) return null;
  const endedAt = Date.parse(failed.endedAt);
  return Number.isFinite(endedAt) ? new Date(endedAt + delay) : null;
}

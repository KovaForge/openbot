import { describe, expect, it } from "vitest";
import { createOutcomeReader, parseOutcome } from "./blood-outcomes";

const item = {
  id: "cp-1",
  title: "Ship it",
  status: "in_progress",
  verify: [{ kind: "gh_pr_merged" }, { kind: "manual", description: "Checked on Windows" }],
};

describe("Blood outcomes", () => {
  it("fills checks from saved results and keeps delivery with the ledger", () => {
    const saved = new Map([
      [
        "cp-1",
        [
          { label: "PR merged", passed: true },
          { label: "manual", passed: false },
        ],
      ],
    ]);
    expect(parseOutcome(item, saved)?.checks).toEqual([
      { label: "PR merged", passed: true },
      { label: "Checked on Windows", passed: false },
    ]);
    expect(parseOutcome({ ...item, status: "delivered" }, new Map())?.checks.every((check) => check.passed)).toBe(true);
    expect(parseOutcome({ ...item, status: "cancelled" }, saved)).toBeNull();
  });

  it("reports an unreadable ledger instead of an empty one", async () => {
    await expect(createOutcomeReader("/nonexistent-ledger")()).resolves.toMatchObject({ available: false });
  });
});

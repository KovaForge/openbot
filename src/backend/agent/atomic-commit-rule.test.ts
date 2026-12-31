import { describe, expect, it } from "vitest";
import {
  atomicCommitRule,
  commitRuleUpdate,
  isTurnContextBlock,
  savedLoginsUpdate,
  withoutTurnContext,
} from "./developer-instructions";
import { TurnContext } from "./turn-context";

const thread = "thread-1";
const rule = atomicCommitRule(["example-org", "example-user"]);

describe("atomic commit rule", () => {
  it("is empty for an empty list and names the owners otherwise", () => {
    expect(atomicCommitRule([])).toBe("");
    expect(rule).toContain("owned by example-org, example-user, keep every commit atomic");
  });

  it("adds nothing to a new session while the list is empty", () => {
    const context = new TurnContext();
    context.set(thread, {}, false);
    expect(context.take(thread, {})).toEqual([]);
    context.set(thread, { commitRule: "" }, false);
    expect(context.take(thread, {})).toEqual([]);
  });

  it("reaches a new session once, and again after compaction", () => {
    const context = new TurnContext();
    context.set(thread, { commitRule: rule }, false);
    const [block] = context.take(thread, {});
    expect(block).toContain(rule);
    expect(context.take(thread, {})).toEqual([]);
    context.noteCompaction(thread);
    expect(context.take(thread, {}).join("\n")).toContain(rule);
    expect(context.restoreAfterCompaction(thread, undefined)).toContain(rule);
  });

  it("reaches a running session on its next turn, and takes the rule back", () => {
    const context = new TurnContext();
    context.set(thread, { commitRule: "" }, false);
    context.take(thread, {});
    context.set(thread, { commitRule: rule }, true);
    expect(context.take(thread, {}).join("\n")).toContain(rule);
    context.set(thread, { commitRule: "" }, true);
    expect(context.take(thread, {}).join("\n")).toContain("no longer applies");
    expect(context.take(thread, {})).toEqual([]);
  });

  it("is a turn context block of its own and stays out of the saved-login block", () => {
    expect(savedLoginsUpdate(undefined, true)).not.toContain("openbot_commit_rules");
    expect(isTurnContextBlock(commitRuleUpdate(undefined, rule) ?? "")).toBe(true);
  });

  it("is removed from text that repeats an earlier turn", () => {
    const context = new TurnContext();
    context.set(thread, { commitRule: rule }, false);
    const [block] = context.take(thread, {});
    expect(withoutTurnContext(`${block}\n\nHello`)).toBe("Hello");
  });
});

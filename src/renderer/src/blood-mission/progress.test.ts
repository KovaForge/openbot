import { expect, test } from "vitest";
import { createProgress } from "./progress";

const step = {
  type: "turn-progress" as const,
  agentId: "a",
  threadId: "direct",
  turnId: "t1",
  detail: "Reading notes",
};

test("the newest step of the open thread is shown until its turn ends", () => {
  const progress = createProgress();
  expect(progress.onEvent(step, "direct")).toBe(true);
  expect(progress.onEvent({ ...step, detail: "Running checks\nmore" }, "direct")).toBe(true);
  expect(progress.text()).toBe("Running checks");
  progress.onEvent(
    { type: "turn-completed", agentId: "a", threadId: "direct", turnId: "t1", status: "completed" },
    "direct",
  );
  expect(progress.text()).toBe("");
});

test("work of the same agent on another thread is not shown", () => {
  const progress = createProgress();
  expect(progress.onEvent({ ...step, threadId: "channel" }, "direct")).toBe(false);
  expect(progress.onEvent(step, null)).toBe(false);
  expect(progress.text()).toBe("");
});

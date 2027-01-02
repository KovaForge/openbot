import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHeat, HEAT_COOL_MS, HEAT_STEP_MS, HEAT_TYPING_MS, heatFor } from "./heat";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function start(working = 0, reduced = false) {
  const levels: number[] = [];
  const heat = createHeat(
    (level) => levels.push(level),
    () => reduced,
  );
  heat.update(working, true);
  return { heat, levels, level: () => levels.at(-1) };
}

test("two working assignments are calm and six are full", () => {
  expect([0, 2, 3, 4, 5, 6, 9].map(heatFor)).toEqual([0, 0, 1, 2, 3, 4, 4]);
});

test("the first complete snapshot is taken without steps", () => {
  const { heat, levels } = start(0);
  heat.lost();
  heat.update(0, false);
  heat.update(6, true);
  expect(levels).toEqual([0, 4]);
});

test("it rises one level at a time, and the first step is immediate", () => {
  const { heat, level } = start();
  heat.update(6, true);
  expect(level()).toBe(1);
  heat.update(6, true);
  expect(level()).toBe(1);
  vi.advanceTimersByTime(HEAT_STEP_MS);
  expect(level()).toBe(2);
  vi.advanceTimersByTime(2 * HEAT_STEP_MS);
  expect(level()).toBe(4);
});

test("it calms only after a quiet minute, which new work starts again", () => {
  const { heat, level } = start(4);
  heat.update(0, true);
  vi.advanceTimersByTime(HEAT_COOL_MS - 1);
  expect(level()).toBe(2);
  heat.update(4, true);
  heat.update(0, true);
  vi.advanceTimersByTime(HEAT_COOL_MS - 1);
  expect(level()).toBe(2);
  vi.advanceTimersByTime(1);
  expect(level()).toBe(1);
  vi.advanceTimersByTime(HEAT_STEP_MS);
  expect(level()).toBe(0);
});

test("it holds while the person types", () => {
  const { heat, level } = start();
  heat.typed();
  heat.update(3, true);
  expect(level()).toBe(0);
  vi.advanceTimersByTime(HEAT_TYPING_MS);
  expect(level()).toBe(1);
});

test("reduced motion goes to the target in one change", () => {
  const { heat, level } = start(0, true);
  heat.update(6, true);
  expect(level()).toBe(4);
});

test("a disconnected window keeps its level", () => {
  const { heat, level } = start(3);
  heat.update(0, true);
  heat.lost();
  vi.advanceTimersByTime(HEAT_COOL_MS * 2);
  expect(level()).toBe(1);
});

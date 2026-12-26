// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  type BoardScheduleCandidate,
  computeAutoScheduleStartAt,
  OTHER_CHANNEL_GAP_MS,
  QUOTA_BUFFER_MS,
  SAME_CHANNEL_GAP_MS,
} from "./channel-board-scheduler";

const NOW = new Date("2026-12-26T10:00:00.000Z");

function candidate(
  overrides: Partial<BoardScheduleCandidate> & { id: string; channelId: string },
): BoardScheduleCandidate {
  return {
    startAt: null,
    released: true,
    active: false,
    waitingForQuota: false,
    quotaResetAt: null,
    ...overrides,
  };
}

describe("computeAutoScheduleStartAt", () => {
  it("starts immediately at now when the board and channel quota are clear", () => {
    const startAt = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: null,
      quotaHold: { waiting: false, resetsAt: null },
      existing: [],
    });
    expect(startAt).toBe(NOW.toISOString());
  });

  it("enforces a 90-minute gap from active or scheduled cards in the same channel", () => {
    const activeSame = candidate({ id: "c1", channelId: "ch-a", active: true });
    const startAt = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: null,
      quotaHold: { waiting: false, resetsAt: null },
      existing: [activeSame],
    });
    expect(Date.parse(startAt)).toBe(NOW.getTime() + SAME_CHANNEL_GAP_MS);
    expect(startAt).toBe("2026-12-26T11:30:00.000Z");
  });

  it("enforces a 30-minute gap from active or scheduled cards in other channels", () => {
    const activeOther = candidate({ id: "c1", channelId: "ch-b", active: true });
    const startAt = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: null,
      quotaHold: { waiting: false, resetsAt: null },
      existing: [activeOther],
    });
    expect(Date.parse(startAt)).toBe(NOW.getTime() + OTHER_CHANNEL_GAP_MS);
    expect(startAt).toBe("2026-12-26T10:30:00.000Z");
  });

  it("pushes start past quotaResetAt plus 5 minutes and snaps up to 5-minute boundaries", () => {
    const resetAt = "2026-12-26T10:42:00.000Z";
    const startAt = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: null,
      quotaHold: { waiting: true, resetsAt: resetAt },
      existing: [],
    });
    expect(startAt).toBe("2026-12-26T10:50:00.000Z");
    expect(Date.parse(startAt)).toBeGreaterThanOrEqual(Date.parse(resetAt) + QUOTA_BUFFER_MS);

    const cardHold = candidate({
      id: "c1",
      channelId: "ch-a",
      active: true,
      waitingForQuota: true,
      quotaResetAt: "2026-12-26T12:00:00.000Z",
    });
    const afterCardHold = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: null,
      quotaHold: { waiting: false, resetsAt: null },
      existing: [cardHold],
    });
    expect(afterCardHold).toBe("2026-12-26T12:05:00.000Z");
  });

  it("pulls back inside dueAt minus 30 minutes and clamps to dueAt when needed", () => {
    const activeSame = candidate({ id: "c1", channelId: "ch-a", active: true });
    const relaxedSlot = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: "2026-12-26T11:45:00.000Z",
      quotaHold: { waiting: false, resetsAt: null },
      existing: [activeSame],
    });
    expect(relaxedSlot).toBe("2026-12-26T10:30:00.000Z");

    const tightDue = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: "2026-12-26T10:45:00.000Z",
      quotaHold: { waiting: false, resetsAt: null },
      existing: [activeSame],
    });
    expect(tightDue).toBe(NOW.toISOString());

    const clampedDue = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: "2026-12-26T10:20:00.000Z",
      quotaHold: { waiting: true, resetsAt: "2026-12-26T10:50:00.000Z" },
      existing: [],
    });
    expect(clampedDue).toBe("2026-12-26T10:20:00.000Z");

    const pastDue = computeAutoScheduleStartAt({
      now: NOW,
      channelId: "ch-a",
      dueAt: "2026-12-26T09:00:00.000Z",
      quotaHold: { waiting: false, resetsAt: null },
      existing: [activeSame],
    });
    expect(pastDue).toBe("2026-12-26T09:00:00.000Z");
  });

  it("staggers a multi-card batch cleanly when feeding each scheduled slot back in", () => {
    const existing: BoardScheduleCandidate[] = [];
    const slots: string[] = [];
    for (const [id, channelId] of [
      ["1", "ch-a"],
      ["2", "ch-b"],
      ["3", "ch-a"],
    ] as const) {
      const startAt = computeAutoScheduleStartAt({
        now: NOW,
        channelId,
        dueAt: null,
        quotaHold: { waiting: false, resetsAt: null },
        existing,
      });
      slots.push(startAt);
      existing.push(
        candidate({
          id,
          channelId,
          startAt,
          released: true,
          active: Date.parse(startAt) <= NOW.getTime(),
        }),
      );
    }
    expect(slots).toEqual(["2026-12-26T10:00:00.000Z", "2026-12-26T10:30:00.000Z", "2026-12-26T11:30:00.000Z"]);
  });
});

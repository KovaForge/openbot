// @vitest-environment node

import type { BoardCard } from "@openbot/contracts/ipc";
import { type BoardNoticeEvent, boardNoticeEvent } from "@openbot/contracts/team-protocol/board-notices-v1";
import { describe, expect, it, vi } from "vitest";
import { BoardNotices } from "./channel-board-notices";

const START = new Date("2026-12-26T12:00:00.000Z");
const OLD = "2026-12-25T00:00:00.000Z";
const NEW = "2026-12-26T12:05:00.000Z";

function card(id: string, patch: Partial<BoardCard> = {}): BoardCard {
  return {
    id,
    parentId: null,
    title: `Card ${id}`,
    description: "",
    channelId: "channel-1",
    channelTitle: "Leech",
    channelAccessible: true,
    startAt: null,
    dueAt: null,
    effectiveStartAt: null,
    tags: [],
    rank: 0,
    released: true,
    cancelledAt: null,
    completedAt: null,
    requestMessageId: null,
    submissionId: null,
    createdByPersonId: "local-owner",
    createdByName: "Owner",
    createdAt: OLD,
    updatedAt: OLD,
    status: "scheduled",
    overdue: false,
    atRisk: false,
    waitingForQuota: false,
    quotaResetAt: null,
    quotaResetUnknown: false,
    needsYouKind: null,
    needsYouReason: null,
    assignedAgentIds: [],
    lastUpdate: null,
    evidenceLinks: [],
    parts: [],
    subtaskCount: 0,
    completedSubtaskCount: 0,
    inMyDay: false,
    myDayAddedAt: null,
    isRollup: false,
    canEdit: true,
    canStop: false,
    canRetry: false,
    ...patch,
  };
}

function harness(initial: BoardCard[] = []) {
  let cards = initial;
  const events: BoardNoticeEvent[] = [];
  const notices = new BoardNotices({
    cards: () => cards,
    notify: (event) => events.push(event),
    emitError: (error) => {
      throw error;
    },
    now: () => START,
  });
  const set = (next: BoardCard[]) => {
    cards = next;
    notices.check();
  };
  return { notices, events, set, outcomes: () => events.map((event) => event.outcome) };
}

describe("BoardNotices", () => {
  it("tells start, finish and each way of being stuck once", () => {
    const h = harness([card("a")]);
    h.notices.start();
    h.set([card("a", { status: "in_progress" })]);
    h.set([card("a", { status: "in_progress" })]);
    h.set([card("a", { status: "done" })]);
    h.set([card("a", { status: "done" })]);
    expect(h.outcomes()).toEqual(["started", "done"]);
    expect(boardNoticeEvent(h.events[0])).toEqual({
      type: "board-notice",
      cardId: "a",
      title: "Card a",
      channelId: "channel-1",
      channelTitle: "Leech",
      outcome: "started",
      reason: null,
    });

    for (const reason of ["failure", "stopped", "channel_unavailable"] as const) {
      h.set([card("a", { status: "in_progress" })]);
      h.set([card("a", { status: "needs_you", needsYouKind: reason })]);
      h.set([card("a", { status: "needs_you", needsYouKind: reason })]);
      expect(h.events.at(-1)).toMatchObject({ outcome: "stuck", reason });
    }
    expect(h.outcomes().filter((outcome) => outcome === "stuck")).toHaveLength(3);
  });

  it("does not repeat a start after an approval wait or a gap between subtasks", () => {
    const h = harness([card("a", { isRollup: true })]);
    h.notices.start();
    h.set([card("a", { status: "in_progress", isRollup: true })]);
    h.set([card("a", { status: "needs_you", needsYouKind: "approval" })]);
    h.set([card("a", { status: "in_progress", isRollup: true })]);
    h.set([card("a", { status: "ready", isRollup: true })]);
    h.set([card("a", { status: "scheduled", isRollup: true })]);
    h.set([card("a", { status: "in_progress", isRollup: true })]);
    expect(h.outcomes()).toEqual(["started"]);
  });

  it("stays silent for backlog edits, subtasks and cancelled cards", () => {
    const h = harness();
    h.notices.start();
    h.set([card("a", { status: "backlog", createdAt: NEW })]);
    h.set([card("a", { status: "backlog", createdAt: NEW, title: "Edited" })]);
    h.set([card("a", { status: "cancelled", createdAt: NEW })]);
    h.set([card("s", { status: "in_progress", parentId: "a", createdAt: NEW })]);
    expect(h.events).toEqual([]);
  });

  it("does not replay old cards at a restart or when an old card comes back into view", () => {
    const old = [
      card("run", { status: "in_progress" }),
      card("done", { status: "done" }),
      card("stuck", { status: "needs_you", needsYouKind: "failure" }),
    ];
    const h = harness(old);
    h.notices.start();
    h.set(old);
    h.set([...old, card("unarchived", { status: "done" })]);
    expect(h.events).toEqual([]);

    h.set([...old, card("fresh", { status: "needs_you", needsYouKind: "stopped", createdAt: NEW })]);
    expect(h.events).toMatchObject([{ cardId: "fresh", outcome: "stuck" }]);
  });

  it("reports a quick start and finish as separate changes", () => {
    const h = harness([card("a")]);
    h.set([card("a", { status: "in_progress" })]);
    expect(h.outcomes()).toEqual([]);

    h.set([card("a")]);
    h.notices.start();
    h.set([card("a", { status: "in_progress" })]);
    h.set([card("a", { status: "done" })]);
    expect(h.outcomes()).toEqual(["started", "done"]);
  });

  it("continues checking other cards when one notice fails", () => {
    let cards = [card("a"), card("b")];
    const emitError = vi.fn();
    const notify = vi.fn((event: BoardNoticeEvent) => {
      if (event.cardId === "a") throw new Error("Notification failed");
    });
    const notices = new BoardNotices({ cards: () => cards, notify, emitError, now: () => START });
    notices.start();
    cards = [card("a", { status: "in_progress" }), card("b", { status: "in_progress" })];
    notices.check();
    notices.check();
    expect(emitError).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.map(([event]) => event.cardId)).toEqual(["a", "b"]);
  });
});

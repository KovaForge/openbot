import type { BoardCard, BoardDonePage, BoardSnapshot } from "@openbot/contracts/ipc";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { BoardView } from "./BoardView";
import type { BoardPort } from "./board-port";

function doneCard(id: string): BoardCard {
  return {
    id,
    parentId: null,
    title: `Finished ${id}`,
    description: "",
    channelId: "channel-1",
    channelTitle: "Release Ops",
    channelAccessible: true,
    startAt: null,
    dueAt: null,
    effectiveStartAt: null,
    tags: [],
    rank: 1,
    released: true,
    cancelledAt: null,
    completedAt: "2027-01-02T10:00:00.000Z",
    requestMessageId: null,
    submissionId: null,
    createdByPersonId: "user-1",
    createdByName: "Alice",
    createdAt: "2027-01-02T09:00:00.000Z",
    updatedAt: "2027-01-02T10:00:00.000Z",
    status: "done",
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
    canEdit: false,
    canStop: false,
    canRetry: false,
  };
}

describe("BoardView", () => {
  it("keeps the loaded Done pages when the Board changes", async () => {
    let changed = () => {};
    const snapshot: BoardSnapshot = {
      revision: 1,
      timeZone: "UTC",
      overdueOutsideMyDayCount: 0,
      cards: [doneCard("one")],
      doneTotalCount: 2,
      doneHasMore: true,
      doneNextCursor: "one",
    };
    const page: BoardDonePage = {
      revision: 1,
      cards: [doneCard("two")],
      totalCount: 2,
      hasMore: false,
      nextCursor: null,
    };
    const list = vi.fn(async () => snapshot);
    const listDone = vi.fn(async () => page);
    const unused = () => Promise.reject(new Error("Not used in this test."));
    const port: BoardPort = {
      cardDetails: unused,
      create: unused,
      update: unused,
      reorder: unused,
      setMyDay: unused,
      cancel: unused,
      stop: unused,
      retry: unused,
      outsideStart: unused,
      setOutsideStart: unused,
      list,
      listDone,
      onChanged: (_serverId, listener) => {
        changed = listener;
        return () => {};
      },
    };

    render(() => <BoardView serverId="local" port={port} channels={[]} agents={[]} onOpenChannel={() => {}} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /completed/i }));
    fireEvent.click(await screen.findByRole("button", { name: /show more|load more/i }));
    await screen.findByText("Finished two");

    changed();
    await waitFor(() => expect(listDone).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Finished two")).toBeTruthy();
  });
});

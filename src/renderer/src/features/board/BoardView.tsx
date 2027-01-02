import {
  type BoardCard,
  type BoardCardDetails,
  type BoardOutsideStartSettings,
  type BoardSnapshot,
  type CancelBoardCardInput,
  type CreateBoardCardInput,
  DEFAULT_BOARD_DONE_PAGE_LIMIT,
  MAX_BOARD_DONE_PAGE_LIMIT,
  type ReorderBoardCardsInput,
  type RetryBoardCardInput,
  type SetBoardCardMyDayInput,
  type SetBoardOutsideStartInput,
  type StopBoardCardInput,
  type UpdateBoardCardInput,
} from "@openbot/contracts/ipc";
import { type BoardAgentOption, type BoardChannelOption, BoardPage } from "@openbot/ui/features/board/BoardPage";
import { createEffect, createMemo, createStore } from "solid-js";
import type { BoardPort } from "./board-port";

export interface BoardViewProps {
  serverId: string;
  port: BoardPort;
  channels: readonly BoardChannelOption[];
  agents: readonly BoardAgentOption[];
  onOpenChannel: (channelId: string) => void;
}

interface BoardViewState {
  outsideStart: BoardOutsideStartSettings | null;
  snapshot: BoardSnapshot | null;
  extraDoneCards: BoardCard[];
  doneTotalCount: number | null;
  doneHasMore: boolean;
  doneNextCursor: string | null;
  loadingMoreDone: boolean;
  loading: boolean;
  error: string | null;
}

function topLevelCount(cards: readonly BoardCard[]): number {
  return cards.filter((card) => card.parentId === null).length;
}

export function BoardView(props: BoardViewProps) {
  const [state, setState] = createStore<BoardViewState>({
    outsideStart: null,
    snapshot: null,
    extraDoneCards: [],
    doneTotalCount: null,
    doneHasMore: false,
    doneNextCursor: null,
    loadingMoreDone: false,
    loading: true,
    error: null,
  });

  let generation = 0;

  async function reload(serverId = props.serverId) {
    const current = ++generation;
    setState((draft) => {
      draft.error = null;
    });
    try {
      const snapshot = await props.port.list(serverId);
      if (current !== generation) return;
      // Fetch the extra Done pages again before the view changes, so a change does not drop them.
      const extra: BoardCard[] = [];
      let total = snapshot.doneTotalCount ?? null;
      let hasMore = snapshot.doneHasMore ?? false;
      let cursor = snapshot.doneNextCursor ?? null;
      while (hasMore && cursor) {
        const missing = topLevelCount(state.extraDoneCards) - topLevelCount(extra);
        if (missing <= 0) break;
        const page = await props.port.listDone(
          { after: cursor, limit: Math.min(missing, MAX_BOARD_DONE_PAGE_LIMIT) },
          serverId,
        );
        if (current !== generation) return;
        extra.push(...page.cards);
        total = page.totalCount;
        hasMore = page.hasMore;
        cursor = page.nextCursor;
      }
      setState((draft) => {
        draft.snapshot = snapshot;
        draft.extraDoneCards = extra;
        draft.doneTotalCount = total;
        draft.doneHasMore = hasMore;
        draft.doneNextCursor = cursor;
        draft.loadingMoreDone = false;
        draft.loading = false;
        draft.error = null;
      });
    } catch (error) {
      if (current !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      setState((draft) => {
        draft.loading = false;
        draft.loadingMoreDone = false;
        draft.error = message;
      });
    }
  }

  async function loadMoreDone() {
    if (state.loadingMoreDone || !state.doneHasMore || !state.doneNextCursor) return;
    const current = generation;
    const serverId = props.serverId;
    const cursor = state.doneNextCursor;
    setState((draft) => {
      draft.loadingMoreDone = true;
      draft.error = null;
    });
    try {
      const page = await props.port.listDone({ after: cursor, limit: DEFAULT_BOARD_DONE_PAGE_LIMIT }, serverId);
      if (current !== generation) return;
      setState((draft) => {
        draft.extraDoneCards = [...draft.extraDoneCards, ...page.cards];
        draft.doneTotalCount = page.totalCount;
        draft.doneHasMore = page.hasMore;
        draft.doneNextCursor = page.nextCursor;
        draft.loadingMoreDone = false;
      });
    } catch (error) {
      if (current !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      setState((draft) => {
        draft.loadingMoreDone = false;
        draft.error = message;
      });
    }
  }

  async function loadOutsideStart(serverId: string) {
    const settings = await props.port.outsideStart(serverId).catch(() => null);
    if (serverId !== props.serverId) return;
    setState((draft) => {
      draft.outsideStart = settings;
    });
  }

  async function refreshOutsideStart() {
    const serverId = props.serverId;
    const settings = await props.port.outsideStart(serverId);
    if (serverId !== props.serverId) return null;
    setState((draft) => {
      draft.outsideStart = settings;
    });
    return settings;
  }

  async function saveOutsideStart(input: SetBoardOutsideStartInput) {
    const serverId = props.serverId;
    const settings = await props.port.setOutsideStart(input, serverId);
    if (serverId !== props.serverId) return;
    setState((draft) => {
      draft.outsideStart = settings;
    });
  }

  function loadCardDetails(cardId: string): Promise<BoardCardDetails | null> {
    return props.port.cardDetails({ cardId }, props.serverId);
  }

  const mergedSnapshot = createMemo<BoardSnapshot | null>(() => {
    const base = state.snapshot;
    if (!base) return null;
    if (state.extraDoneCards.length === 0) return base;
    const seen = new Set<string>();
    const cards: BoardCard[] = [];
    for (const card of base.cards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
    for (const card of state.extraDoneCards) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
    return { ...base, cards };
  });

  createEffect(
    () => props.serverId,
    (serverId) => {
      setState((draft) => {
        draft.outsideStart = null;
        draft.snapshot = null;
        draft.extraDoneCards = [];
        draft.doneTotalCount = null;
        draft.doneHasMore = false;
        draft.doneNextCursor = null;
        draft.loadingMoreDone = false;
        draft.loading = true;
        draft.error = null;
      });
      void reload(serverId);
      void loadOutsideStart(serverId);
      return props.port.onChanged(serverId, () => void reload(serverId));
    },
  );

  async function runAction<T>(work: () => Promise<T>): Promise<T> {
    setState((draft) => {
      draft.error = null;
    });
    try {
      const result = await work();
      await reload();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setState((draft) => {
        draft.error = message;
      });
      throw error;
    }
  }

  return (
    <BoardPage
      snapshot={mergedSnapshot()}
      loading={state.loading}
      error={state.error}
      channels={props.channels}
      agents={props.agents}
      doneTotalCount={state.doneTotalCount}
      doneHasMore={state.doneHasMore}
      loadingMoreDone={state.loadingMoreDone}
      onLoadMoreDone={() => void loadMoreDone()}
      onLoadCardDetails={loadCardDetails}
      onCreate={(input: CreateBoardCardInput) =>
        runAction(() => props.port.create(input, props.serverId)).then(() => {})
      }
      onUpdate={(input: UpdateBoardCardInput) =>
        runAction(() => props.port.update(input, props.serverId)).then(() => {})
      }
      onReorder={(input: ReorderBoardCardsInput) =>
        runAction(() => props.port.reorder(input, props.serverId)).then(() => {})
      }
      onSetMyDay={(input: SetBoardCardMyDayInput) =>
        runAction(() => props.port.setMyDay(input, props.serverId)).then(() => {})
      }
      onCancel={(input: CancelBoardCardInput) => runAction(() => props.port.cancel(input, props.serverId))}
      onStop={(input: StopBoardCardInput) => runAction(() => props.port.stop(input, props.serverId)).then(() => {})}
      onRetry={(input: RetryBoardCardInput) => runAction(() => props.port.retry(input, props.serverId)).then(() => {})}
      onOpenChannel={props.onOpenChannel}
      outsideStart={state.outsideStart ? { onOpen: refreshOutsideStart, onSave: saveOutsideStart } : undefined}
    />
  );
}

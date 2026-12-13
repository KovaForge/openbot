import type {
  BoardSnapshot,
  CancelBoardCardInput,
  CreateBoardCardInput,
  ReorderBoardCardsInput,
  RetryBoardCardInput,
  SetBoardCardMyDayInput,
  StopBoardCardInput,
  UpdateBoardCardInput,
} from "@openbot/contracts/ipc";
import { type BoardAgentOption, type BoardChannelOption, BoardPage } from "@openbot/ui/features/board/BoardPage";
import { createEffect, createStore } from "solid-js";
import type { BoardPort } from "./board-port";

export interface BoardViewProps {
  serverId: string;
  port: BoardPort;
  channels: readonly BoardChannelOption[];
  agents: readonly BoardAgentOption[];
  onOpenChannel: (channelId: string) => void;
}

interface BoardViewState {
  snapshot: BoardSnapshot | null;
  loading: boolean;
  error: string | null;
}

export function BoardView(props: BoardViewProps) {
  const [state, setState] = createStore<BoardViewState>({
    snapshot: null,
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
      setState((draft) => {
        draft.snapshot = snapshot;
        draft.loading = false;
        draft.error = null;
      });
    } catch (error) {
      if (current !== generation) return;
      const message = error instanceof Error ? error.message : String(error);
      setState((draft) => {
        draft.loading = false;
        draft.error = message;
      });
    }
  }

  createEffect(
    () => props.serverId,
    (serverId) => {
      setState((draft) => {
        draft.snapshot = null;
        draft.loading = true;
        draft.error = null;
      });
      void reload(serverId);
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
      snapshot={state.snapshot}
      loading={state.loading}
      error={state.error}
      channels={props.channels}
      agents={props.agents}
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
    />
  );
}

import type {
  BoardCard,
  BoardCardDetails,
  BoardDonePage,
  BoardOutsideStartSettings,
  BoardSnapshot,
  CancelBoardCardInput,
  CancelBoardCardResult,
  CreateBoardCardInput,
  GetBoardCardDetailsInput,
  ListBoardDonePageInput,
  ReorderBoardCardsInput,
  RetryBoardCardInput,
  SetBoardCardMyDayInput,
  SetBoardOutsideStartInput,
  StopBoardCardInput,
  UpdateBoardCardInput,
} from "@openbot/contracts/ipc";

export interface BoardPort {
  list(serverId: string): Promise<BoardSnapshot>;
  listDone(input: ListBoardDonePageInput, serverId: string): Promise<BoardDonePage>;
  cardDetails(input: GetBoardCardDetailsInput, serverId: string): Promise<BoardCardDetails | null>;
  create(input: CreateBoardCardInput, serverId: string): Promise<BoardCard>;
  update(input: UpdateBoardCardInput, serverId: string): Promise<BoardCard>;
  reorder(input: ReorderBoardCardsInput, serverId: string): Promise<BoardSnapshot>;
  setMyDay(input: SetBoardCardMyDayInput, serverId: string): Promise<BoardCard>;
  cancel(input: CancelBoardCardInput, serverId: string): Promise<CancelBoardCardResult>;
  stop(input: StopBoardCardInput, serverId: string): Promise<BoardCard>;
  retry(input: RetryBoardCardInput, serverId: string): Promise<BoardCard>;
  outsideStart(serverId: string): Promise<BoardOutsideStartSettings | null>;
  setOutsideStart(input: SetBoardOutsideStartInput, serverId: string): Promise<BoardOutsideStartSettings>;
  onChanged(serverId: string, reload: () => void): () => void;
}

export function desktopBoardPort(): BoardPort {
  return {
    list: (serverId) => window.openbot.board.list(serverId),
    listDone: (input, serverId) => window.openbot.board.listDone(input, serverId),
    cardDetails: (input, serverId) => window.openbot.board.cardDetails(input, serverId),
    create: (input, serverId) => window.openbot.board.create(input, serverId),
    update: (input, serverId) => window.openbot.board.update(input, serverId),
    reorder: (input, serverId) => window.openbot.board.reorder(input, serverId),
    setMyDay: (input, serverId) => window.openbot.board.setMyDay(input, serverId),
    cancel: (input, serverId) => window.openbot.board.cancel(input, serverId),
    stop: (input, serverId) => window.openbot.board.stop(input, serverId),
    retry: (input, serverId) => window.openbot.board.retry(input, serverId),
    outsideStart: (serverId) => window.openbot.board.outsideStart(serverId),
    setOutsideStart: (input, serverId) => window.openbot.board.setOutsideStart(input, serverId),
    onChanged(serverId, reload) {
      const stopBoard = window.openbot.board.onChanged((event) => {
        if (event.serverId === serverId) reload();
      });
      const stopScoped = window.openbot.agent.onScopedEvent((event) => {
        if (event.serverId !== serverId) return;
        if (event.event.type === "channels-changed" || event.event.type === "runtime-snapshot") {
          reload();
        }
      });
      return () => {
        stopBoard();
        stopScoped();
      };
    },
  };
}

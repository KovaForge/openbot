import {
  CHANNEL_BOARD_OUTSIDE_START_CAPABILITY,
  CHANNEL_BOARD_PAGES_CAPABILITY,
} from "@openbot/contracts/team-protocol/channel-board-v1";
import { runTeamEffect } from "@openbot/team-client";
import {
  cancelBoardCard,
  createBoardCard,
  getBoardCardDetails,
  getBoardOutsideStart,
  listBoard,
  listBoardDonePage,
  reorderBoardCards,
  retryBoardCard,
  setBoardCardMyDay,
  setBoardOutsideStart,
  stopBoardCard,
  type TeamApiRequest,
  type TeamRequestError,
  updateBoardCard,
} from "@openbot/team-client/team-api-requests";
import { Effect } from "effect";
import type { BoardPort } from "../board/board-port";
import type { WebWorkspace } from "./web-client-context";

export function webBoardPort(
  workspace: Pick<WebWorkspace, "state" | "onHostEvent" | "onHostResync">,
  hostRequest: (serverId?: string) => TeamApiRequest,
): BoardPort {
  const run = <A>(effect: Effect.Effect<A, TeamRequestError>) =>
    runTeamEffect(effect.pipe(Effect.mapError((error) => error.cause)));
  const supportsPages = () => workspace.state.capabilities.includes(CHANNEL_BOARD_PAGES_CAPABILITY);

  return {
    list: (serverId) => run(listBoard(hostRequest(serverId))),
    listDone: (input, serverId) =>
      supportsPages()
        ? run(listBoardDonePage(hostRequest(serverId), input))
        : Promise.resolve({
            revision: 0,
            cards: [],
            totalCount: 0,
            hasMore: false,
            nextCursor: null,
          }),
    cardDetails: (input, serverId) =>
      supportsPages() ? run(getBoardCardDetails(hostRequest(serverId), input)) : Promise.resolve(null),
    create: (input, serverId) => run(createBoardCard(hostRequest(serverId), input)),
    update: (input, serverId) => run(updateBoardCard(hostRequest(serverId), input)),
    reorder: (input, serverId) => run(reorderBoardCards(hostRequest(serverId), input)),
    setMyDay: (input, serverId) => run(setBoardCardMyDay(hostRequest(serverId), input)),
    cancel: (input, serverId) => run(cancelBoardCard(hostRequest(serverId), input)),
    stop: (input, serverId) => run(stopBoardCard(hostRequest(serverId), input)),
    retry: (input, serverId) => run(retryBoardCard(hostRequest(serverId), input)),
    outsideStart: (serverId) =>
      workspace.state.capabilities.includes(CHANNEL_BOARD_OUTSIDE_START_CAPABILITY)
        ? run(getBoardOutsideStart(hostRequest(serverId)))
        : Promise.resolve(null),
    setOutsideStart: (input, serverId) => run(setBoardOutsideStart(hostRequest(serverId), input)),
    onChanged(serverId, reload) {
      const stopEvents = workspace.onHostEvent((event) => {
        if (workspace.state.host?.hostId !== serverId) return;
        if (event.type === "board-changed" || event.type === "channels-changed" || event.type === "runtime-snapshot") {
          reload();
        }
      });
      const stopResync = workspace.onHostResync(() => {
        if (workspace.state.host?.hostId === serverId) reload();
      });
      return () => {
        stopEvents();
        stopResync();
      };
    },
  };
}

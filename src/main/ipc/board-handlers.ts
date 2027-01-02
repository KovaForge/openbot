import {
  decodeBoardCard,
  decodeBoardCardDetails,
  decodeBoardDonePage,
  decodeBoardOutsideStartSettings,
  decodeBoardSnapshot,
  decodeCancelBoardCardResult,
  isCancelBoardCardInput,
  isCreateBoardCardInput,
  isGetBoardCardDetailsInput,
  isListBoardDonePageInput,
  isReorderBoardCardsInput,
  isRetryBoardCardInput,
  isSetBoardCardMyDayInput,
  isSetBoardOutsideStartInput,
  isStopBoardCardInput,
  isUpdateBoardCardInput,
} from "@openbot/contracts/ipc";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import {
  CHANNEL_BOARD_CAPABILITY,
  CHANNEL_BOARD_OUTSIDE_START_CAPABILITY,
  CHANNEL_BOARD_PAGES_CAPABILITY,
  CHANNEL_BOARD_ROUTES,
} from "@openbot/contracts/team-protocol/channel-board-v1";
import type { TeamCurrentCapability } from "@openbot/contracts/team-protocol/current";
import { sourceText } from "@openbot/i18n/source";
import type { Effect } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ResponseDecoder } from "../remote-host-decoding";
import type { RemoteRequestInit } from "../remote-server-client";
import type { RemoteWorkflowError } from "../remote-service-effects";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

const parseListDone = guardedDecoder(isListBoardDonePageInput, "board done page input");
const parseCardDetails = guardedDecoder(isGetBoardCardDetailsInput, "board card details input");
const parseOutsideStart = guardedDecoder(isSetBoardOutsideStartInput, "board outside card setting input");
const parseCreate = guardedDecoder(isCreateBoardCardInput, "board card create input");
const parseUpdate = guardedDecoder(isUpdateBoardCardInput, "board card update input");
const parseReorder = guardedDecoder(isReorderBoardCardsInput, "board reorder input");
const parseSetMyDay = guardedDecoder(isSetBoardCardMyDayInput, "board My Day input");
const parseCancel = guardedDecoder(isCancelBoardCardInput, "board cancel input");
const parseStop = guardedDecoder(isStopBoardCardInput, "board stop input");
const parseRetry = guardedDecoder(isRetryBoardCardInput, "board retry input");

interface BoardRemoteServers {
  supportsCapability(serverId: string, capability: TeamCurrentCapability): boolean;
  request<T>(
    serverId: string,
    path: string,
    decoder: ResponseDecoder<T>,
    init?: RemoteRequestInit,
  ): Effect.Effect<T, RemoteWorkflowError>;
}

interface BoardIpcDependencies {
  service: AgentService;
  hostActor: () => { id: string; name: string };
  remoteServers: BoardRemoteServers;
}

function requireRemoteBoard(remoteServers: BoardRemoteServers, serverId: string): void {
  if (!remoteServers.supportsCapability(serverId, CHANNEL_BOARD_CAPABILITY)) {
    throw new Error(sourceText("error.team.boardUnsupported"));
  }
}

export function boardIpcHandlers({
  service,
  hostActor,
  remoteServers,
}: BoardIpcDependencies): Pick<IpcGroupHandlers, "board"> {
  const localActor = () => {
    const actor = hostActor();
    return { personId: actor.id, name: actor.name };
  };
  return {
    board: {
      list: scopedQueryHandler({
        local: () => service.board.snapshot(localActor(), { includeCancelled: false }),
        remote: (serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.list, decodeBoardSnapshot, {
              method: "POST",
              body: {},
            }),
          );
        },
      }),
      listDone: scopedHandler(parseListDone, {
        local: (input) => service.board.donePage(localActor(), input),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          if (!remoteServers.supportsCapability(serverId, CHANNEL_BOARD_PAGES_CAPABILITY)) {
            return Promise.resolve({
              revision: 0,
              cards: [],
              totalCount: 0,
              hasMore: false,
              nextCursor: null,
            });
          }
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.listDone, decodeBoardDonePage, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      cardDetails: scopedHandler(parseCardDetails, {
        local: (input) => service.board.cardDetails(input.cardId, localActor()),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          if (!remoteServers.supportsCapability(serverId, CHANNEL_BOARD_PAGES_CAPABILITY)) {
            return Promise.resolve(null);
          }
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.cardDetails, decodeBoardCardDetails, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      outsideStart: scopedQueryHandler({
        local: () => service.board.outsideStartSettings(),
        remote: (serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          if (!remoteServers.supportsCapability(serverId, CHANNEL_BOARD_OUTSIDE_START_CAPABILITY)) {
            return Promise.resolve(null);
          }
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.outsideStart, decodeBoardOutsideStartSettings, {
              method: "POST",
              body: {},
            }),
          );
        },
      }),
      setOutsideStart: scopedHandler(parseOutsideStart, {
        local: (input) => service.board.setOutsideStartSettings(input, localActor()),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.setOutsideStart, decodeBoardOutsideStartSettings, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      create: scopedHandler(parseCreate, {
        local: (input) => runCauseEffect(service.board.create(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.create, decodeBoardCard, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      update: scopedHandler(parseUpdate, {
        local: (input) => runCauseEffect(service.board.update(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.update, decodeBoardCard, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      reorder: scopedHandler(parseReorder, {
        local: (input) => runCauseEffect(service.board.reorder(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.reorder, decodeBoardSnapshot, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      setMyDay: scopedHandler(parseSetMyDay, {
        local: (input) => runCauseEffect(service.board.setMyDay(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.setMyDay, decodeBoardCard, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      cancel: scopedHandler(parseCancel, {
        local: (input) => runCauseEffect(service.board.cancel(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.cancel, decodeCancelBoardCardResult, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      stop: scopedHandler(parseStop, {
        local: (input) => runCauseEffect(service.board.stop(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.stop, decodeBoardCard, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
      retry: scopedHandler(parseRetry, {
        local: (input) => runCauseEffect(service.board.retry(input, localActor())),
        remote: (input, serverId) => {
          requireRemoteBoard(remoteServers, serverId);
          return runCauseEffect(
            remoteServers.request(serverId, CHANNEL_BOARD_ROUTES.retry, decodeBoardCard, {
              method: "POST",
              body: input,
            }),
          );
        },
      }),
    },
  };
}

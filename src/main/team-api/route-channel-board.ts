import {
  type BoardSnapshot,
  canAdministerServer,
  memberDisplayName,
  parseCancelBoardCardInput,
  parseCreateBoardCardInput,
  parseGetBoardCardDetailsInput,
  parseListBoardDonePageInput,
  parseReorderBoardCardsInput,
  parseRetryBoardCardInput,
  parseSetBoardCardMyDayInput,
  parseSetBoardOutsideStartInput,
  parseStopBoardCardInput,
  parseUpdateBoardCardInput,
} from "@openbot/contracts/ipc";
import {
  CHANNEL_BOARD_CAPABILITY,
  CHANNEL_BOARD_OUTSIDE_START_CAPABILITY,
  CHANNEL_BOARD_PAGES_CAPABILITY,
  CHANNEL_BOARD_ROUTES,
} from "@openbot/contracts/team-protocol/channel-board-v1";
import { sourceText } from "@openbot/i18n/source";
import type { ChannelBoardService } from "../../backend/channel-board-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiOptions } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export function memberSeesBoardChannel(
  channels: TeamApiOptions["channels"],
  channelId: string,
  role: TeamApiRequestContext["member"]["role"],
  hiddenAgentIds: ReadonlySet<string>,
): boolean {
  if (canAdministerServer(role)) return true;
  if (!channels?.store.exists(channelId)) return false;
  const channel = channels.store.get(channelId);
  return channel.members.length === 0 || channel.members.some((member) => !hiddenAgentIds.has(member.agentId));
}

function channelVisibilityFilter(
  channels: TeamApiOptions["channels"],
  role: TeamApiRequestContext["member"]["role"],
  hiddenAgentIds: ReadonlySet<string>,
): ((channelId: string) => boolean) | undefined {
  if (!channels || canAdministerServer(role) || hiddenAgentIds.size === 0) return undefined;
  return (channelId: string) => {
    if (!channels.store.exists(channelId)) return true;
    const channel = channels.store.get(channelId);
    return channel.members.length === 0 || channel.members.some((member) => !hiddenAgentIds.has(member.agentId));
  };
}

function filterSnapshotForMember(
  snapshot: BoardSnapshot,
  channels: TeamApiOptions["channels"],
  role: TeamApiRequestContext["member"]["role"],
  hiddenAgentIds: ReadonlySet<string>,
): BoardSnapshot {
  const visibleChannel = channelVisibilityFilter(channels, role, hiddenAgentIds);
  if (!visibleChannel) return snapshot;
  const visible = snapshot.cards.filter((card) => visibleChannel(card.channelId));
  const overdueOutsideMyDayCount = visible.filter(
    (card) => card.overdue && !card.inMyDay && card.status !== "done" && card.status !== "cancelled",
  ).length;
  return { ...snapshot, cards: visible, overdueOutsideMyDayCount };
}

export async function routeChannelBoard(
  context: TeamApiRequestContext,
  board: ChannelBoardService | undefined,
  channels: TeamApiOptions["channels"],
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || !Object.values(CHANNEL_BOARD_ROUTES).some((path) => path === url.pathname)) {
    return "unmatched";
  }
  if (!board || !capabilities.has(CHANNEL_BOARD_CAPABILITY)) {
    throw new HttpError(400, sourceText("error.team.boardUnsupported"));
  }
  const body = await readJson(request);
  const actor = {
    personId: member.id,
    name: memberDisplayName(member),
  };
  const channelVisible = channelVisibilityFilter(channels, member.role, hiddenAgentIds);
  try {
    switch (url.pathname) {
      case CHANNEL_BOARD_ROUTES.list:
        return json(200, board.snapshot(actor, { includeCancelled: false, channelVisible }));
      case CHANNEL_BOARD_ROUTES.listDone:
        if (!capabilities.has(CHANNEL_BOARD_PAGES_CAPABILITY)) {
          throw new HttpError(400, sourceText("error.team.boardUnsupported"));
        }
        return json(200, board.donePage(actor, parseListBoardDonePageInput(body), { channelVisible }));
      case CHANNEL_BOARD_ROUTES.cardDetails:
        if (!capabilities.has(CHANNEL_BOARD_PAGES_CAPABILITY)) {
          throw new HttpError(400, sourceText("error.team.boardUnsupported"));
        }
        return json(200, board.cardDetails(parseGetBoardCardDetailsInput(body).cardId, actor, { channelVisible }));
      case CHANNEL_BOARD_ROUTES.outsideStart:
      case CHANNEL_BOARD_ROUTES.setOutsideStart:
        if (!capabilities.has(CHANNEL_BOARD_OUTSIDE_START_CAPABILITY)) {
          throw new HttpError(400, sourceText("error.team.boardUnsupported"));
        }
        requireAdmin(member);
        return json(
          200,
          url.pathname === CHANNEL_BOARD_ROUTES.outsideStart
            ? board.outsideStartSettings()
            : board.setOutsideStartSettings(parseSetBoardOutsideStartInput(body), actor),
        );
      case CHANNEL_BOARD_ROUTES.create:
        return json(200, await runCauseEffect(board.create(parseCreateBoardCardInput(body), actor)));
      case CHANNEL_BOARD_ROUTES.update:
        return json(200, await runCauseEffect(board.update(parseUpdateBoardCardInput(body), actor)));
      case CHANNEL_BOARD_ROUTES.reorder: {
        const snapshot = await runCauseEffect(board.reorder(parseReorderBoardCardsInput(body), actor));
        return json(200, filterSnapshotForMember(snapshot, channels, member.role, hiddenAgentIds));
      }
      case CHANNEL_BOARD_ROUTES.setMyDay:
        return json(200, await runCauseEffect(board.setMyDay(parseSetBoardCardMyDayInput(body), actor)));
      case CHANNEL_BOARD_ROUTES.cancel: {
        const result = await runCauseEffect(board.cancel(parseCancelBoardCardInput(body), actor));
        return json(200, {
          ...result,
          snapshot: filterSnapshotForMember(result.snapshot, channels, member.role, hiddenAgentIds),
        });
      }
      case CHANNEL_BOARD_ROUTES.stop:
        return json(200, await runCauseEffect(board.stop(parseStopBoardCardInput(body), actor)));
      case CHANNEL_BOARD_ROUTES.retry:
        return json(200, await runCauseEffect(board.retry(parseRetryBoardCardInput(body), actor)));
      default:
        return "unmatched";
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
}

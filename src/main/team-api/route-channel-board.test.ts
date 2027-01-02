// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeBoardCard,
  decodeBoardCardDetails,
  decodeBoardDonePage,
  decodeBoardSnapshot,
  decodeCancelBoardCardResult,
} from "@openbot/contracts/ipc";
import {
  CHANNEL_BOARD_CAPABILITY,
  CHANNEL_BOARD_PAGES_CAPABILITY,
  CHANNEL_BOARD_ROUTES,
} from "@openbot/contracts/team-protocol/channel-board-v1";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelBoardService } from "../../backend/channel-board-service";
import { ChannelImages } from "../../backend/channel-images";
import { ChannelService } from "../../backend/channel-service";
import { MailboxStore } from "../../backend/mailbox-store";
import { OpenBotDatabase } from "../../backend/openbot-database";
import { HttpError } from "./http-error";
import type { TeamApiRequestContext } from "./request-context";
import { memberSeesBoardChannel, routeChannelBoard } from "./route-channel-board";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];
const services: ChannelService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) await Effect.runPromise(service.stop());
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function callBoardRoute(
  board: ChannelBoardService,
  channels: ChannelService,
  pathname: string,
  body: unknown,
  capabilities: ReadonlySet<string>,
): Promise<{ status: number; payload: unknown }> {
  const server = createServer(async (request: IncomingMessage, response) => {
    let result: { status: number; payload: unknown } = { status: 404, payload: null };
    const context: TeamApiRequestContext = {
      method: request.method ?? "POST",
      url: new URL(`http://127.0.0.1${request.url ?? "/"}`),
      capabilities: new Set(capabilities),
      protocol: 10,
      member: {
        id: "member-1",
        username: "member",
        name: "Member",
        email: "member@example.com",
        role: "member",
        avatarUrl: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        disabled: false,
      },
      token: "test-token",
      sessionId: "session-1",
      sessionExpiresAt: "2026-12-20T00:00:00.000Z",
      fromChrome: null,
      sentMessage: () => {},
      agentLevel: () => "manage",
      request,
      response,
      json: (status, payload) => {
        result = { status, payload };
        return "handled";
      },
      empty: (status) => {
        result = { status, payload: null };
        return "handled";
      },
    };
    try {
      await routeChannelBoard(context, board, channels, new Set());
    } catch (error) {
      if (error instanceof HttpError) {
        result = { status: error.status, payload: { error: error.message } };
      } else {
        result = { status: 500, payload: { error: String(error) } };
      }
    }
    response.statusCode = result.status;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(result.payload));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server failed to bind.");
    const reply = await fetch(`http://127.0.0.1:${address.port}${pathname}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openbot-team-protocol": "10",
        "x-openbot-team-capabilities": [...capabilities].join(","),
      },
      body: JSON.stringify(body),
    });
    return { status: reply.status, payload: await reply.json() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("routeChannelBoard", () => {
  it("rejects missing capability and serves create, list, my-day, reorder, and cancel", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-board-route-test-"));
    roots.push(root);
    const database = new OpenBotDatabase(root);
    await Effect.runPromise(database.initialize());
    databases.push(database);
    const mailbox = new MailboxStore(root, root, database);
    const images = new ChannelImages(root);
    const channels = new ChannelService(database, mailbox, images, {
      agents: () => [],
      generate: () => Effect.succeed(JSON.stringify({ idle: true })),
      schedule: () => {},
      interrupt: () => Effect.void,
      busy: () => false,
      changed: () => {},
      error: () => {},
    });
    services.push(channels);

    const ch = await Effect.runPromise(
      channels.command(
        {
          type: "save",
          operationId: crypto.randomUUID(),
          channelId: crypto.randomUUID(),
          draft: {
            name: "general",
            title: "General",
            instructions: "",
            leadAgentId: null,
            members: [],
          },
        },
        { id: "member-1", name: "Member" },
      ),
    );

    const board = new ChannelBoardService({
      channels,
      hooks: {
        changed: () => {},
        emitError: () => {},
        timeZone: () => "UTC",
        canAccessChannel: (_personId, channelId) => channels.store.exists(channelId),
        quotaHold: () => ({ waiting: false, resetsAt: null }),
      },
    });

    const hidden = new Set(["secret"]);
    expect(memberSeesBoardChannel(channels, ch.id, "member", hidden)).toBe(true);
    channels.store.update({ ...channels.store.get(ch.id), members: [{ agentId: "secret" }] }, {});
    expect(memberSeesBoardChannel(channels, ch.id, "member", hidden)).toBe(false);
    expect(memberSeesBoardChannel(channels, ch.id, "owner", hidden)).toBe(true);
    expect(memberSeesBoardChannel(channels, "gone", "member", new Set())).toBe(false);
    channels.store.update({ ...channels.store.get(ch.id), members: [] }, {});

    const unsupported = await callBoardRoute(board, channels, CHANNEL_BOARD_ROUTES.list, {}, new Set());
    expect(unsupported.status).toBe(400);

    const caps = new Set([CHANNEL_BOARD_CAPABILITY]);
    const createCall = await callBoardRoute(
      board,
      channels,
      CHANNEL_BOARD_ROUTES.create,
      {
        title: "Remote card",
        description: "Created via Team API",
        channelId: ch.id,
        startAt: "2026-12-20T10:00:00.000Z",
        dueAt: "2026-12-21T10:00:00.000Z",
        released: false,
      },
      caps,
    );
    expect(createCall.status).toBe(200);
    const created = decodeBoardCard(createCall.payload);
    expect(created.title).toBe("Remote card");

    const myDayCall = await callBoardRoute(
      board,
      channels,
      CHANNEL_BOARD_ROUTES.setMyDay,
      { cardId: created.id, inMyDay: true },
      caps,
    );
    expect(myDayCall.status).toBe(200);
    expect(decodeBoardCard(myDayCall.payload).inMyDay).toBe(true);

    const listCall = await callBoardRoute(board, channels, CHANNEL_BOARD_ROUTES.list, {}, caps);
    expect(listCall.status).toBe(200);
    const snapshot = decodeBoardSnapshot(listCall.payload);
    expect(snapshot.cards).toHaveLength(1);
    expect(snapshot.doneTotalCount).toBe(0);
    expect(snapshot.doneHasMore).toBe(false);

    const doneWithoutCap = await callBoardRoute(board, channels, CHANNEL_BOARD_ROUTES.listDone, {}, caps);
    expect(doneWithoutCap.status).toBe(400);
    const detailsWithoutCap = await callBoardRoute(
      board,
      channels,
      CHANNEL_BOARD_ROUTES.cardDetails,
      { cardId: created.id },
      caps,
    );
    expect(detailsWithoutCap.status).toBe(400);

    const pageCaps = new Set([CHANNEL_BOARD_CAPABILITY, CHANNEL_BOARD_PAGES_CAPABILITY]);
    const doneCall = await callBoardRoute(board, channels, CHANNEL_BOARD_ROUTES.listDone, { limit: 10 }, pageCaps);
    expect(doneCall.status).toBe(200);
    expect(decodeBoardDonePage(doneCall.payload)).toMatchObject({ cards: [], totalCount: 0, hasMore: false });

    const detailsCall = await callBoardRoute(
      board,
      channels,
      CHANNEL_BOARD_ROUTES.cardDetails,
      { cardId: created.id },
      pageCaps,
    );
    expect(detailsCall.status).toBe(200);
    expect(decodeBoardCardDetails(detailsCall.payload).card.id).toBe(created.id);

    const cancelCall = await callBoardRoute(board, channels, CHANNEL_BOARD_ROUTES.cancel, { cardId: created.id }, caps);
    expect(cancelCall.status).toBe(200);
    const cancelResult = decodeCancelBoardCardResult(cancelCall.payload);
    expect(cancelResult.cancelled).toBe(true);
  });
});
